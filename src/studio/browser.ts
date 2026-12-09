import { spawn, type ChildProcess } from "node:child_process";
import { constants as fsConstants } from "node:fs";
import { access, copyFile, mkdir, mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { RecapReport } from "../domain/types.js";
import { startStudioServer } from "./server.js";

export const BROWSER_ENV = "AGENTYEAR_BROWSER";

export const STUDIO_VIEWS = ["persona", "numbers", "api-cost"] as const;
export type StudioView = (typeof STUDIO_VIEWS)[number];
export const STUDIO_FORMATS = ["horizontal", "story"] as const;
export type StudioFormat = (typeof STUDIO_FORMATS)[number];

/**
 * The views each Studio theme draws, mirroring `THEMES` in template.html. The
 * export checks the canvas Studio drew, so a drift fails loudly instead of
 * saving another card.
 */
export const STUDIO_THEME_VIEWS = {
  poster: ["persona", "numbers", "api-cost"],
  receipt: ["persona"],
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

/** Finds a Chrome, Edge or Chromium executable: `AGENTYEAR_BROWSER` first, then the usual install paths. */
export async function findBrowser(
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform = process.platform,
  homeDir: string = os.homedir(),
): Promise<string | null> {
  const override = env[BROWSER_ENV]?.trim();
  if (override) {
    return override;
  }
  for (const candidate of browserCandidates(env, platform, homeDir)) {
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

/** A minimal Chrome DevTools Protocol client over the runtime's built-in WebSocket. */
class CdpConnection {
  private nextId = 1;
  private readonly pending = new Map<number, { resolve: (value: Record<string, unknown>) => void; reject: (error: Error) => void }>();
  private readonly listeners = new Set<(message: CdpMessage) => void>();
  private closedError: Error | null = null;

  private constructor(private readonly socket: WebSocket) {
    socket.addEventListener("message", (event) => {
      const message = JSON.parse(String(event.data)) as CdpMessage;
      if (message.id !== undefined) {
        const call = this.pending.get(message.id);
        this.pending.delete(message.id);
        if (message.error) call?.reject(new Error(message.error.message));
        else call?.resolve(message.result ?? {});
        return;
      }
      for (const listener of this.listeners) listener(message);
    });
    socket.addEventListener("close", () => {
      this.closedError = new Error("The browser closed the DevTools connection.");
      for (const call of this.pending.values()) call.reject(this.closedError);
      this.pending.clear();
    });
  }

  static open(url: string): Promise<CdpConnection> {
    if (typeof WebSocket !== "function") {
      return Promise.reject(new Error("This runtime has no built-in WebSocket; use Node 22 or later, or Bun."));
    }
    return new Promise((resolve, reject) => {
      const socket = new WebSocket(url);
      socket.addEventListener("open", () => resolve(new CdpConnection(socket)), { once: true });
      socket.addEventListener("error", () => reject(new Error("Could not connect to the browser's DevTools endpoint.")), { once: true });
    });
  }

  send(method: string, params: Record<string, unknown> = {}, sessionId?: string): Promise<Record<string, unknown>> {
    if (this.closedError) return Promise.reject(this.closedError);
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.socket.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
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
    this.socket.close();
  }
}

function waitForDevToolsUrl(child: ChildProcess, timeoutMs: number): Promise<string> {
  return new Promise((resolve, reject) => {
    let output = "";
    const finish = (error: Error | null, url?: string): void => {
      clearTimeout(timer);
      child.stderr?.off("data", onData);
      child.off("exit", onExit);
      child.off("error", onError);
      if (error) reject(error);
      else resolve(url!);
    };
    const onData = (chunk: Buffer): void => {
      output += chunk.toString("utf8");
      const match = /DevTools listening on (ws:\/\/\S+)/.exec(output);
      if (match) finish(null, match[1]);
    };
    const onExit = (code: number | null): void => {
      finish(new Error(`The browser exited before it was ready (code ${String(code)}).`));
    };
    const onError = (error: Error): void => {
      finish(new Error(`Could not start the browser: ${error.message}`));
    };
    const timer = setTimeout(() => finish(new Error("Timed out waiting for the browser to start.")), timeoutMs);
    child.stderr?.on("data", onData);
    child.once("exit", onExit);
    child.once("error", onError);
  });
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
  const downloadDir = path.join(profileDir, "downloads");
  await mkdir(downloadDir);
  const studio = await startStudioServer({ report: options.report, namesHidden: options.namesHidden });
  let child: ChildProcess | null = null;
  let cdp: CdpConnection | null = null;
  try {
    child = spawn(options.browserPath, [
      "--headless=new",
      "--remote-debugging-port=0",
      `--user-data-dir=${profileDir}`,
      "--no-first-run",
      "--no-default-browser-check",
      "--disable-background-networking",
      "--disable-component-update",
      "--disable-default-apps",
      "--disable-extensions",
      "--disable-sync",
      "--mute-audio",
      "about:blank",
    ], { stdio: ["ignore", "ignore", "pipe"], windowsHide: true });
    cdp = await CdpConnection.open(await waitForDevToolsUrl(child, timeoutMs));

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
    const target = typeof options.out === "string"
      ? path.resolve(options.out)
      : path.resolve(options.out.dir, path.basename(suggestedFilename));
    await mkdir(path.dirname(target), { recursive: true });
    await copyFile(path.join(downloadDir, guid), target);
    return target;
  } finally {
    if (cdp) {
      await cdp.send("Browser.close").catch(() => {});
      cdp.close();
    }
    if (child) await stopBrowser(child);
    await studio.close();
    await rm(profileDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }).catch(() => {});
  }
}

async function stopBrowser(child: ChildProcess): Promise<void> {
  if (child.pid === undefined || child.exitCode !== null || child.signalCode !== null) return;
  const exited = new Promise<void>((resolve) => child.once("exit", () => resolve()));
  const timer = setTimeout(() => child.kill(), 5_000);
  await exited;
  clearTimeout(timer);
}
