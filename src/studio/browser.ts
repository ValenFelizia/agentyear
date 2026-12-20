import { spawn, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { closeSync, constants as fsConstants, openSync, writeSync } from "node:fs";
import { access, copyFile, mkdir, mkdtemp, rm } from "node:fs/promises";
import { createServer, type Socket } from "node:net";
import os from "node:os";
import path from "node:path";
import type { Readable, Writable } from "node:stream";
import type { RecapReport } from "../domain/types.js";
import { startStudioServer, type StudioServerHandle } from "./server.js";

export const BROWSER_ENV = "AGENTYEAR_BROWSER";

export const STUDIO_VIEWS = ["persona", "numbers", "api-cost"] as const;
export type StudioView = (typeof STUDIO_VIEWS)[number];
export const STUDIO_FORMATS = ["horizontal", "story"] as const;
export type StudioFormat = (typeof STUDIO_FORMATS)[number];

/**
 * The views each Studio theme draws, mirroring `THEMES` in card-renderer.js. The
 * export checks the canvas Studio drew, so a drift fails loudly instead of
 * saving another card.
 */
export const STUDIO_THEME_VIEWS = {
  poster: ["persona", "numbers", "api-cost"],
  receipt: ["persona"],
  "trading-card": ["persona"],
  terminal: ["persona"],
  "boring-v0": ["persona"],
} as const satisfies Record<string, readonly StudioView[]>;
export type StudioTheme = keyof typeof STUDIO_THEME_VIEWS;
export const STUDIO_THEMES = Object.keys(STUDIO_THEME_VIEWS) as StudioTheme[];

export interface CardOptions {
  readonly view: StudioView;
  readonly format: StudioFormat;
  readonly theme: StudioTheme;
  readonly hideUsd: boolean;
}

/** Why Studio cannot draw this combination, or null when it can. */
export function cardOptionsProblem(options: CardOptions): string | null {
  if (!(STUDIO_THEME_VIEWS[options.theme] as readonly StudioView[]).includes(options.view)) {
    return `The ${options.theme} theme draws only the ${STUDIO_THEME_VIEWS[options.theme].join(", ")} view.`;
  }
  if (options.view === "api-cost" && options.hideUsd) {
    return "The api-cost view shows dollars, so it cannot be combined with --hide-usd.";
  }
  return null;
}

function browserCandidates(env: NodeJS.ProcessEnv, platform: NodeJS.Platform, homeDir: string): string[] {
  if (platform === "win32") {
    const roots = [env["PROGRAMFILES"], env["PROGRAMFILES(X86)"], env["LOCALAPPDATA"]]
      .filter((root): root is string => typeof root === "string" && root.length > 0);
    const apps = [
      ["Google", "Chrome", "Application", "chrome.exe"],
      ["Microsoft", "Edge", "Application", "msedge.exe"],
      ["Chromium", "Application", "chrome.exe"],
    ];
    return apps.flatMap((parts) => roots.map((root) => path.win32.join(root, ...parts)));
  }
  if (platform === "darwin") {
    const apps = [
      "Google Chrome.app/Contents/MacOS/Google Chrome",
      "Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
      "Chromium.app/Contents/MacOS/Chromium",
    ];
    return apps.flatMap((app) => [path.posix.join("/Applications", app), path.posix.join(homeDir, "Applications", app)]);
  }
  const names = [
    "google-chrome", "google-chrome-stable", "chromium", "chromium-browser", "microsoft-edge", "microsoft-edge-stable",
  ];
  const dirs = (env["PATH"] ?? "").split(path.delimiter).filter((dir) => dir.length > 0);
  return names.flatMap((name) => dirs.map((dir) => path.join(dir, name)));
}

/** Finds a Chrome, Edge or Chromium executable: `AGENTYEAR_BROWSER` alone when set, else the usual install paths. */
export async function findBrowser(
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform = process.platform,
  homeDir: string = os.homedir(),
): Promise<string | null> {
  const override = env[BROWSER_ENV]?.trim();
  for (const candidate of override ? [override] : browserCandidates(env, platform, homeDir)) {
    try {
      await access(candidate, platform === "win32" ? fsConstants.F_OK : fsConstants.X_OK);
      return candidate;
    } catch {
      // Try the next location.
    }
  }
  return null;
}

interface CdpMessage {
  readonly id?: number;
  readonly method?: string;
  readonly params?: Record<string, unknown>;
  readonly result?: Record<string, unknown>;
  readonly error?: { readonly message: string };
  readonly sessionId?: string;
}

/**
 * A minimal Chrome DevTools Protocol client over `--remote-debugging-pipe`:
 * NUL-terminated JSON on the child's fds 3 (to the browser) and 4 (from it).
 * No port is opened, so no other local process can drive the browser.
 */
class CdpConnection {
  private nextId = 1;
  private readonly pending = new Map<number, { resolve: (value: Record<string, unknown>) => void; reject: (error: Error) => void }>();
  private readonly listeners = new Set<(message: CdpMessage) => void>();
  private closedError: Error | null = null;

  constructor(private readonly toBrowser: Writable, fromBrowser: Readable) {
    let partial: Buffer[] = [];
    fromBrowser.on("data", (chunk: Buffer) => {
      let start = 0;
      for (let end = chunk.indexOf(0, start); end !== -1; end = chunk.indexOf(0, start)) {
        partial.push(chunk.subarray(start, end));
        const text = Buffer.concat(partial).toString("utf8");
        partial = [];
        start = end + 1;
        this.dispatch(text);
      }
      if (start < chunk.length) partial.push(chunk.subarray(start));
    });
    const closed = (): void => this.fail(new Error("The browser closed the DevTools connection."));
    fromBrowser.on("close", closed);
    fromBrowser.on("error", closed);
    toBrowser.on("error", closed);
    fromBrowser.resume();
  }

  private dispatch(text: string): void {
    let message: CdpMessage;
    try {
      message = JSON.parse(text) as CdpMessage;
    } catch {
      return;
    }
    if (message.id !== undefined) {
      const call = this.pending.get(message.id);
      this.pending.delete(message.id);
      if (message.error) call?.reject(new Error(message.error.message));
      else call?.resolve(message.result ?? {});
      return;
    }
    for (const listener of this.listeners) listener(message);
  }

  fail(error: Error): void {
    if (this.closedError) return;
    this.closedError = error;
    for (const call of this.pending.values()) call.reject(error);
    this.pending.clear();
  }

  send(method: string, params: Record<string, unknown> = {}, sessionId?: string): Promise<Record<string, unknown>> {
    if (this.closedError) return Promise.reject(this.closedError);
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.toBrowser.write(`${JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) })}\0`);
    });
  }

  /** Resolves with the first event `method` whose params pass `match`. */
  waitFor(method: string, match: (params: Record<string, unknown>) => boolean, timeoutMs: number, what: string): Promise<Record<string, unknown>> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.listeners.delete(listener);
        reject(new Error(`Timed out waiting for ${what}.`));
      }, timeoutMs);
      const listener = (message: CdpMessage): void => {
        if (message.method === method && match(message.params ?? {})) {
          clearTimeout(timer);
          this.listeners.delete(listener);
          resolve(message.params ?? {});
        }
      };
      this.listeners.add(listener);
    });
  }

  close(): void {
    this.fail(new Error("The DevTools connection was closed."));
    this.toBrowser.destroy();
  }
}

interface PipeEnd {
  /** The end the browser inherits. */
  readonly fd: number;
  /** Our end. */
  readonly socket: Socket;
}

/**
 * One duplex Windows named pipe: a random name, a nonce that proves the
 * connection is ours, and no listener left once it connects.
 */
async function namedPipeEnd(): Promise<PipeEnd> {
  const name = `\\\\.\\pipe\\agentyear-${randomBytes(16).toString("hex")}`;
  const nonce = randomBytes(16);
  const server = createServer();
  try {
    const ours = new Promise<Socket>((resolve) => {
      server.on("connection", (candidate) => {
        let seen = Buffer.alloc(0);
        const onData = (chunk: Buffer): void => {
          seen = Buffer.concat([seen, chunk]);
          if (seen.length < nonce.length) return;
          candidate.off("data", onData);
          candidate.pause();
          if (seen.subarray(0, nonce.length).equals(nonce)) resolve(candidate);
          else candidate.destroy();
        };
        candidate.on("data", onData);
      });
    });
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(name, resolve);
    });
    const fd = openSync(name, "r+");
    writeSync(fd, nonce);
    return { fd, socket: await ours };
  } finally {
    server.close();
  }
}

async function evaluate(cdp: CdpConnection, sessionId: string, expression: string): Promise<unknown> {
  const result = await cdp.send("Runtime.evaluate", {
    expression,
    awaitPromise: true,
    returnByValue: true,
    userGesture: true,
  }, sessionId);
  const exception = result["exceptionDetails"] as { exception?: { description?: string }; text?: string } | undefined;
  if (exception) {
    const description = exception.exception?.description ?? exception.text ?? "unknown error";
    throw new Error(description.split("\n")[0]);
  }
  return (result["result"] as { value?: unknown } | undefined)?.value;
}

// Runs in Studio. It sets the card the same way a person does, through Studio's own controls.
const WAIT_FOR_STUDIO = `new Promise((resolve, reject) => {
  const started = Date.now();
  (function tick() {
    const button = document.getElementById("btn-download-png");
    const status = document.getElementById("status");
    if (button && !button.disabled) return resolve(true);
    if (status && /Could not load/.test(status.textContent || "")) return reject(new Error(status.textContent));
    if (Date.now() - started > 30000) return reject(new Error("Studio did not finish loading."));
    setTimeout(tick, 25);
  })();
})`;

function applyCardScript(options: CardOptions): string {
  return `((o) => {
  const click = (id) => {
    const button = document.getElementById(id);
    if (!button || button.disabled) throw new Error("Studio control " + id + " is unavailable.");
    button.click();
  };
  click("btn-view-" + o.view);
  click("btn-" + o.format);
  const hideUsd = document.getElementById("btn-hide-usd");
  if ((hideUsd.getAttribute("aria-pressed") === "true") !== o.hideUsd) hideUsd.click();
  const picker = document.getElementById("theme-picker");
  if (picker.value !== o.theme) {
    if (!Array.from(picker.options).some((option) => option.value === o.theme)) {
      throw new Error("Studio has no " + o.theme + " theme for the " + o.view + " view.");
    }
    picker.value = o.theme;
    picker.dispatchEvent(new Event("change"));
  }
  const drawn = document.getElementById("card").dataset;
  if (drawn.view !== o.view || drawn.format !== o.format || drawn.theme !== o.theme) {
    throw new Error("Studio drew " + drawn.view + "/" + drawn.format + "/" + drawn.theme + " instead of the requested card.");
  }
  return true;
})(${JSON.stringify(options)})`;
}

export interface ExportStudioPngOptions extends CardOptions {
  readonly report: RecapReport;
  readonly namesHidden: boolean;
  readonly browserPath: string;
  /** Destination file, or a directory to save Studio's own file name in. */
  readonly out: string | { readonly dir: string };
  readonly timeoutMs?: number | undefined;
}

/**
 * Starts Studio with `report`, opens it in a headless Chromium-family browser
 * over the DevTools protocol, sets the card through Studio's controls and
 * clicks Download PNG, so the file is the one Studio itself saves.
 * Returns the absolute path written.
 */
export async function exportStudioPng(options: ExportStudioPngOptions): Promise<string> {
  const timeoutMs = options.timeoutMs ?? 60_000;
  const profileDir = await mkdtemp(path.join(os.tmpdir(), "agentyear-browser-"));
  const state: ExportState = { closed: false, timedOut: false, studio: null, child: null, cdp: null, pipes: [] };
  let timer: NodeJS.Timeout | undefined;
  try {
    // One deadline for the whole export: no browser step can hang render.
    const deadline = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        state.timedOut = true;
        reject(new Error(`Timed out after ${timeoutMs} ms drawing the PNG.`));
      }, timeoutMs);
    });
    return await Promise.race([drawPng(options, profileDir, timeoutMs, state), deadline]);
  } finally {
    clearTimeout(timer);
    await shutDown(state);
    await rm(profileDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }).catch(() => {});
  }
}

/** What an export has started, so its cleanup can stop it even when the deadline cut the export short. */
interface ExportState {
  closed: boolean;
  timedOut: boolean;
  studio: StudioServerHandle | null;
  child: ChildProcess | null;
  cdp: CdpConnection | null;
  pipes: readonly PipeEnd[];
}

function stillOpen(state: ExportState): void {
  if (state.closed) throw new Error("The export was stopped.");
}

async function drawPng(options: ExportStudioPngOptions, profileDir: string, timeoutMs: number, state: ExportState): Promise<string> {
  const downloadDir = path.join(profileDir, "downloads");
  await mkdir(downloadDir);
  const studio = await startStudioServer({ report: options.report, namesHidden: options.namesHidden });
  if (state.closed) {
    await studio.close();
    stillOpen(state);
  }
  state.studio = studio;
  // Bun on Windows never delivers writes to an extra stdio pipe, so it hands the browser named-pipe ends instead.
  if (process.versions["bun"] !== undefined && process.platform === "win32") {
    const pipes = [await namedPipeEnd(), await namedPipeEnd()];
    if (state.closed) {
      for (const end of pipes) {
        closeSync(end.fd);
        end.socket.destroy();
      }
    }
    state.pipes = pipes;
  }
  stillOpen(state);
  const [toBrowser, fromBrowser] = state.pipes;
  const child = spawn(options.browserPath, [
    "--headless=new",
    "--remote-debugging-pipe",
    `--user-data-dir=${profileDir}`,
    "--no-first-run",
    "--no-default-browser-check",
    "--disable-background-networking",
    "--disable-component-update",
    "--disable-default-apps",
    "--disable-extensions",
    "--disable-sync",
    "--mute-audio",
    // Without these, macOS paints the canvas through the display's color profile and asks the keychain for a fresh profile's key.
    "--force-color-profile=srgb",
    "--use-mock-keychain",
    "about:blank",
  ], {
    stdio: ["ignore", "ignore", "ignore", toBrowser?.fd ?? "pipe", fromBrowser?.fd ?? "pipe"],
    windowsHide: true,
  });
  state.child = child;
  for (const end of state.pipes) closeSync(end.fd);
  const cdp = toBrowser && fromBrowser
    ? new CdpConnection(toBrowser.socket, fromBrowser.socket)
    : new CdpConnection(child.stdio[3] as Writable, child.stdio[4] as Readable);
  state.cdp = cdp;
  child.once("error", (error) => cdp.fail(new Error(`Could not start the browser: ${error.message}`)));
  child.once("exit", (code) => cdp.fail(new Error(`The browser exited early (code ${String(code)}).`)));

  const { targetId } = await cdp.send("Target.createTarget", { url: "about:blank" });
  const { sessionId } = await cdp.send("Target.attachToTarget", { targetId, flatten: true }) as { sessionId: string };
  await cdp.send("Browser.setDownloadBehavior", { behavior: "allowAndName", downloadPath: downloadDir, eventsEnabled: true });
  await cdp.send("Page.enable", {}, sessionId);
  const loaded = cdp.waitFor("Page.loadEventFired", () => true, timeoutMs, "Studio to load");
  await cdp.send("Page.navigate", { url: studio.url }, sessionId);
  await loaded;
  await evaluate(cdp, sessionId, WAIT_FOR_STUDIO);
  await evaluate(cdp, sessionId, applyCardScript(options));

  const begun = cdp.waitFor("Browser.downloadWillBegin", () => true, timeoutMs, "Studio to start the PNG download");
  await evaluate(cdp, sessionId, `document.getElementById("btn-download-png").click(), true`);
  const { guid, suggestedFilename } = await begun as { guid: string; suggestedFilename: string };
  const done = await cdp.waitFor(
    "Browser.downloadProgress",
    (params) => params["guid"] === guid && params["state"] !== "inProgress",
    timeoutMs,
    "the PNG download to finish",
  );
  if (done["state"] !== "completed") {
    throw new Error("The browser canceled the PNG download.");
  }
  stillOpen(state);
  const target = typeof options.out === "string"
    ? path.resolve(options.out)
    : path.resolve(options.out.dir, path.basename(suggestedFilename));
  await mkdir(path.dirname(target), { recursive: true });
  await copyFile(path.join(downloadDir, guid), target);
  return target;
}

/** Whether `promise` settles within `ms`. */
function settlesWithin(promise: Promise<unknown>, ms: number): Promise<boolean> {
  let timer: NodeJS.Timeout | undefined;
  return Promise.race([
    promise.then(() => true, () => true),
    new Promise<boolean>((resolve) => { timer = setTimeout(() => resolve(false), ms); }),
  ]).finally(() => clearTimeout(timer));
}

/** Stops everything the export started, each step bounded so cleanup cannot hang either. */
async function shutDown(state: ExportState): Promise<void> {
  state.closed = true;
  if (state.cdp) {
    if (!state.timedOut) await settlesWithin(state.cdp.send("Browser.close"), 2_000);
    state.cdp.close();
  }
  if (state.child) await stopBrowser(state.child, state.timedOut);
  for (const end of state.pipes) end.socket.destroy();
  if (state.studio) await settlesWithin(state.studio.close(), 2_000);
}

async function stopBrowser(child: ChildProcess, now: boolean): Promise<void> {
  if (child.pid === undefined || child.exitCode !== null || child.signalCode !== null) return;
  const exited = new Promise<void>((resolve) => child.once("exit", () => resolve()));
  if (!now && await settlesWithin(exited, 3_000)) return;
  child.kill();
  if (await settlesWithin(exited, 2_000)) return;
  child.kill("SIGKILL");
  await settlesWithin(exited, 2_000);
}
