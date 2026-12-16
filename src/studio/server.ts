import { spawn } from "node:child_process";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { chmod, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { compareApiCost } from "../domain/apiCost.js";
import { formatActiveDuration } from "../domain/duration.js";
import { selectNote, withSubscriptionRoiNote } from "../domain/notes.js";
import { chargeablePlans, computeSubscriptionRoi, parsePlanEntries, planYear, PLAN_CATALOG } from "../domain/plans.js";
import { listPrivateModels } from "../domain/privateNames.js";
import { buildStudioQuiz, type QuizGuess } from "../domain/quiz.js";
import type { PlanEntry, ProviderId, RecapReport } from "../domain/types.js";
import { readConfirmedPlans, saveConfirmedPlans } from "../ledger/plans.js";
import providerPalette from "./provider-palette.json" with { type: "json" };
import {
  CARD_RENDERER_MARKER,
  DURATION_MARKER,
  REEL_MARKER,
  WRAPPED_MARKER,
  escapeInlineScript,
  inlineCardRenderer,
} from "./card-renderer-script.js";
import { embedStudioFonts } from "./fonts.js";

const PROVIDER_PALETTE = providerPalette satisfies Record<ProviderId, {
  label: string;
  color: string;
  edge?: string;
  split?: string;
}>;

const LOOPBACK_HOST = "127.0.0.1" as const;

const FALLBACK_STUDIO_HTML = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>agentyear Studio</title>
</head>
<body>
  <main id="app">
    <h1>agentyear Studio</h1>
    <pre id="recap">Loading recap...</pre>
  </main>
  <script>
    fetch("/api/recap.json")
      .then((res) => res.json())
      .then((data) => {
        document.getElementById("recap").textContent = JSON.stringify(data, null, 2);
      })
      .catch((err) => {
        document.getElementById("recap").textContent = String(err);
      });
  </script>
</body>
</html>
`;

export interface StudioServerOptions {
  readonly report: RecapReport;
  /** Whether `report` already went through `hidePrivateNames`. */
  readonly namesHidden?: boolean | undefined;
  readonly host?: "127.0.0.1" | undefined;
  readonly port?: number | undefined;
  readonly idleTimeoutMs?: number | undefined;
  readonly templateHtml?: string | undefined;
  readonly onClose?: (() => void) | undefined;
  /** Private directory for the launch file, so the browser opens Studio without the secret in its arguments. */
  readonly launchDir?: string | undefined;
  /** agentyear's plans config. Without it Studio shows no plan editor. */
  readonly plansFile?: string | undefined;
  /** Bets to reveal before the card, or null to ask the questions first. Without it there is no quiz. */
  readonly guess?: QuizGuess | null | undefined;
}

export interface StudioServerHandle {
  readonly url: string;
  readonly port: number;
  /** Null when no launchDir was given or the file could not be written. */
  readonly launchFile: string | null;
  close(): Promise<void>;
}

export interface DetachedStudioOptions {
  readonly report: RecapReport;
  readonly namesHidden?: boolean | undefined;
  readonly idleTimeoutMs: number;
  readonly templateHtml?: string | undefined;
  readonly startTimeoutMs?: number | undefined;
  readonly launchDir?: string | undefined;
  readonly plansFile?: string | undefined;
  readonly guess?: QuizGuess | null | undefined;
}

export interface DetachedStudioHandle {
  readonly url: string;
  readonly port: number;
  readonly pid: number;
  readonly launchFile: string | null;
}

export interface DetachedStudioRequest {
  readonly report: RecapReport;
  readonly namesHidden?: boolean | undefined;
  readonly idleTimeoutMs: number;
  readonly templateHtml?: string | undefined;
  readonly launchDir?: string | undefined;
  readonly plansFile?: string | undefined;
  readonly guess?: QuizGuess | null | undefined;
}

export type DetachedStudioResponse =
  | {
      readonly ok: true;
      readonly url: string;
      readonly port: number;
      readonly pid: number;
      readonly launchFile: string | null;
    }
  | {
      readonly ok: false;
      readonly error: string;
    };

function isEnoentError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code?: unknown }).code === "ENOENT"
  );
}

export async function loadStudioTemplate(): Promise<string> {
  const templateUrl = new URL("./template.html", import.meta.url);
  try {
    const template = await readFile(templateUrl, "utf8");
    return await fillStudioTemplate(template, templateUrl);
  } catch (error) {
    if (isEnoentError(error)) {
      return FALLBACK_STUDIO_HTML;
    }
    throw new Error(
      `Failed to load studio template: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

async function fillStudioTemplate(template: string, templateUrl: URL): Promise<string> {
  let html = await embedStudioFonts(template);
  if (html.includes(CARD_RENDERER_MARKER)) {
    let rendererSource: string;
    try {
      rendererSource = await readFile(new URL("./card-renderer.js", templateUrl), "utf8");
    } catch (error) {
      throw new Error(
        `Failed to read studio card renderer: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    const inlined = inlineCardRenderer(rendererSource, JSON.stringify(PROVIDER_PALETTE));
    html = html.replace(CARD_RENDERER_MARKER, () => inlined);
  }
  if (html.includes(WRAPPED_MARKER)) {
    let wrappedSource: string;
    try {
      wrappedSource = await readFile(new URL("./wrapped.js", templateUrl), "utf8");
    } catch (error) {
      throw new Error(
        `Failed to read studio wrapped script: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    const inlinedWrapped = escapeInlineScript(wrappedSource);
    html = html.replace(WRAPPED_MARKER, () => inlinedWrapped);
  }
  if (html.includes(REEL_MARKER)) {
    let reelSource: string;
    try {
      reelSource = await readFile(new URL("./reel-exporter.js", templateUrl), "utf8");
    } catch (error) {
      throw new Error(
        `Failed to read studio reel script: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    const inlinedReel = escapeInlineScript(reelSource);
    html = html.replace(REEL_MARKER, () => inlinedReel);
  }
  if (html.includes(DURATION_MARKER)) {
    html = html.replace(DURATION_MARKER, () => formatActiveDuration.toString());
  }
  return html;
}

const STUDIO_CSP =
  "default-src 'self'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'";

const STUDIO_URL_PATTERN = /^http:\/\/127\.0\.0\.1:(\d{1,5})\/\?token=([A-Za-z0-9_-]{43})$/;
const DEFAULT_DETACHED_START_TIMEOUT_MS = 10_000;

function parseDetachedResponse(raw: unknown): DetachedStudioResponse | null {
  if (typeof raw !== "object" || raw === null) {
    return null;
  }
  const candidate = raw as Record<string, unknown>;
  if (candidate["ok"] === false && typeof candidate["error"] === "string") {
    return { ok: false, error: candidate["error"] };
  }
  if (
    candidate["ok"] !== true ||
    typeof candidate["url"] !== "string" ||
    typeof candidate["port"] !== "number" ||
    typeof candidate["pid"] !== "number"
  ) {
    return null;
  }
  const match = STUDIO_URL_PATTERN.exec(candidate["url"]);
  const urlPort = match?.[1] !== undefined ? Number(match[1]) : NaN;
  const token = match?.[2];
  const port = candidate["port"];
  const pid = candidate["pid"];
  const launchFile = candidate["launchFile"];
  if (
    (launchFile !== null && typeof launchFile !== "string") ||
    !Number.isInteger(port) ||
    port < 1 ||
    port > 65535 ||
    port !== urlPort ||
    token === undefined ||
    !Number.isSafeInteger(pid) ||
    pid <= 0
  ) {
    return null;
  }
  return {
    ok: true,
    url: studioLaunchUrl(port, token),
    port,
    pid,
    launchFile,
  };
}

function studioLaunchUrl(port: number, token: string): string {
  return `http://${LOOPBACK_HOST}:${port}/?token=${token}`;
}

function launchPage(url: string): string {
  return `<!doctype html>
<meta charset="utf-8">
<meta name="referrer" content="no-referrer">
<meta http-equiv="refresh" content="0;url=${url}">
<title>agentyear Studio</title>
<script>location.replace(${JSON.stringify(url)});</script>
<a href="${url}">Open agentyear Studio</a>
`;
}

async function writeLaunchFile(launchDir: string, url: string): Promise<string | null> {
  try {
    await mkdir(launchDir, { recursive: true, mode: 0o700 });
    await chmod(launchDir, 0o700);
    const file = path.join(launchDir, `launch-${randomBytes(12).toString("hex")}.html`);
    await writeFile(file, launchPage(url), { flag: "wx", mode: 0o600 });
    return file;
  } catch {
    return null;
  }
}

function digest(value: string): Buffer {
  return createHash("sha256").update(value).digest();
}

function readCookie(header: string | undefined, name: string): string | undefined {
  for (const pair of header?.split(";") ?? []) {
    const separator = pair.indexOf("=");
    if (separator !== -1 && pair.slice(0, separator).trim() === name) {
      return pair.slice(separator + 1).trim();
    }
  }
  return undefined;
}

const MAX_PLANS_BODY_BYTES = 16 * 1024;

/** Resolves null once the body passes `limit`, without buffering the rest. */
function readBody(req: IncomingMessage, limit: number): Promise<Buffer | null> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > limit) {
        req.removeAllListeners("data");
        req.resume();
        resolve(null);
        return;
      }
      chunks.push(chunk);
    });
    req.once("end", () => resolve(Buffer.concat(chunks)));
    req.once("error", reject);
  });
}

/** `{ "plans": [...] }` with nothing else, every plan inside the recap year. */
function parsePlansPayload(body: Buffer, year: number): PlanEntry[] | null {
  let raw: unknown;
  try {
    raw = JSON.parse(body.toString("utf8"));
  } catch {
    return null;
  }
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
  const keys = Object.keys(raw);
  if (keys.length !== 1 || keys[0] !== "plans") return null;
  const plans = parsePlanEntries((raw as { plans: unknown }).plans);
  return plans !== null && plans.every((plan) => planYear(plan) === year) ? plans : null;
}

function writeJson(res: ServerResponse, body: unknown): void {
  res.writeHead(200, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
  });
  res.end(JSON.stringify(body));
}

function writeJsonError(
  res: ServerResponse,
  statusCode: number,
  message: string,
  extraHeaders?: Readonly<Record<string, string>>,
): void {
  res.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    ...extraHeaders,
  });
  res.end(JSON.stringify({ error: message }));
}

export async function startStudioServer(
  options: StudioServerOptions,
): Promise<StudioServerHandle> {
  const host = options.host ?? LOOPBACK_HOST;
  if (host !== LOOPBACK_HOST) {
    throw new Error(`Studio server must bind strictly to ${LOOPBACK_HOST}.`);
  }

  const requestedPort = options.port ?? 0;
  const idleTimeoutMs = options.idleTimeoutMs ?? 0;
  const html = options.templateHtml ?? (await loadStudioTemplate());
  const token = randomBytes(32).toString("base64url");
  // The launch token redeems once for a separate session value, so a leaked link stops working.
  let launchDigest: Buffer | null = digest(token);
  let sessionDigest: Buffer | null = null;
  // Hashing first gives timingSafeEqual equal-length inputs whatever the caller sent.
  const matches = (candidate: string | null | undefined, expected: Buffer | null): boolean =>
    expected !== null &&
    typeof candidate === "string" &&
    timingSafeEqual(digest(candidate), expected);

  let pendingLaunchFile: string | null = null;
  const removeLaunchFile = async (): Promise<void> => {
    const file = pendingLaunchFile;
    pendingLaunchFile = null;
    if (file !== null) {
      await rm(file, { force: true }).catch(() => {});
    }
  };
  const { report, plansFile } = options;
  const savedPlans = plansFile === undefined ? null : await readConfirmedPlans(plansFile).catch(() => null);
  let plansSaved = savedPlans !== null;
  let yearPlans = (savedPlans ?? []).filter((plan) => planYear(plan) === report.year);
  const studioPlans = () => {
    const subscriptionRoi = computeSubscriptionRoi(yearPlans, report.byMonth, report.costUsd);
    // The ROI note follows the plans just saved, not the ones the recap was built with.
    const notes = withSubscriptionRoiNote(report.notes, subscriptionRoi);
    return {
      subscriptionRoi,
      notes,
      selectedNote: selectNote(notes, report.persona.id),
      studioPlans: {
        editable: plansFile !== undefined,
        saved: plansSaved,
        confirmed: yearPlans,
        catalog: PLAN_CATALOG,
      },
    };
  };
  const staticJson = {
    ...report,
    studioNames: {
      hidden: options.namesHidden === true,
      privateModels: listPrivateModels(report),
    },
    studioApiCost: compareApiCost(report),
    ...(options.guess === undefined ? {} : { studioQuiz: buildStudioQuiz(report, options.guess) }),
  };
  let savingPlans = Promise.resolve();
  const handlePlansPost = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    if (plansFile === undefined) {
      writeJsonError(res, 404, "Not Found");
      return;
    }
    if (!/^application\/json(?:;|$)/i.test(req.headers["content-type"] ?? "")) {
      writeJsonError(res, 415, "Unsupported Media Type");
      return;
    }
    const body = await readBody(req, MAX_PLANS_BODY_BYTES);
    if (body === null) {
      writeJsonError(res, 413, "Payload Too Large", { Connection: "close" });
      return;
    }
    const parsed = parsePlansPayload(body, report.year);
    if (parsed === null) {
      writeJsonError(res, 400, "Invalid plans");
      return;
    }
    // Months without the agent's usage are never kept, so no later run charges them.
    const plans = chargeablePlans(parsed, report.byMonth);
    const saved = savingPlans.then(() => saveConfirmedPlans(plansFile, report.year, plans));
    savingPlans = saved.then(() => {}, () => {});
    try {
      await saved;
    } catch {
      writeJsonError(res, 500, "Could not save plans");
      return;
    }
    yearPlans = plans;
    plansSaved = true;
    writeJson(res, studioPlans());
  };

  let idleTimer: ReturnType<typeof setTimeout> | null = null;
  let closePromise: Promise<void> | null = null;

  const clearIdleTimer = (): void => {
    if (idleTimer !== null) {
      clearTimeout(idleTimer);
      idleTimer = null;
    }
  };

  let boundPort = 0;

  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    // DNS-rebinding guard: a page on an attacker domain resolving to 127.0.0.1
    // still sends its own Host header, so only the exact bound origin is served.
    if (req.headers.host !== `${LOOPBACK_HOST}:${boundPort}`) {
      writeJsonError(res, 403, "Forbidden");
      return;
    }

    let requestUrl: URL;
    try {
      requestUrl = new URL(req.url ?? "/", `http://${LOOPBACK_HOST}`);
    } catch {
      writeJsonError(res, 404, "Not Found");
      return;
    }
    const { pathname } = requestUrl;
    const allow = pathname === "/api/plans" ? "GET, POST" : "GET";
    if (req.method !== "GET" && !(req.method === "POST" && pathname === "/api/plans")) {
      writeJsonError(res, 405, "Method Not Allowed", { Allow: allow });
      return;
    }
    // Cookies ignore ports, so the name carries it to keep concurrent Studios apart.
    const cookieName = `agentyear_studio_${boundPort}`;

    if (
      req.method === "GET" &&
      pathname === "/" &&
      matches(requestUrl.searchParams.get("token"), launchDigest)
    ) {
      launchDigest = null;
      const session = randomBytes(32).toString("base64url");
      sessionDigest = digest(session);
      resetIdleTimer();
      void removeLaunchFile().then(() => {
        // Lax, not Strict: the link is often opened from another origin (a file, a chat UI),
        // and Strict would drop the cookie on that redirect. Studio is GET-only and unframeable.
        res.writeHead(303, {
          Location: "/",
          "Set-Cookie": `${cookieName}=${session}; HttpOnly; SameSite=Lax; Path=/`,
          "Cache-Control": "no-store",
        });
        res.end();
      });
      return;
    }

    if (!matches(readCookie(req.headers.cookie, cookieName), sessionDigest)) {
      writeJsonError(res, 404, "Not Found");
      return;
    }
    resetIdleTimer();

    if (req.method === "POST") {
      // The session cookie is SameSite=Lax, so a cross-site form never carries it;
      // the exact origin check also refuses a same-site page on another port.
      if (req.headers.origin !== `http://${LOOPBACK_HOST}:${boundPort}`) {
        writeJsonError(res, 403, "Forbidden");
        return;
      }
      handlePlansPost(req, res).catch(() => {
        if (res.headersSent) res.destroy();
        else writeJsonError(res, 400, "Bad Request");
      });
      return;
    }

    if (pathname === "/" || pathname === "/index.html") {
      res.writeHead(200, {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
        "Content-Security-Policy": STUDIO_CSP,
      });
      res.end(html);
      return;
    }

    if (pathname === "/api/recap.json") {
      writeJson(res, { ...staticJson, ...studioPlans() });
      return;
    }

    writeJsonError(res, 404, "Not Found");
  });

  let closedNotified = false;
  const notifyClosed = (): void => {
    if (!closedNotified) {
      closedNotified = true;
      options.onClose?.();
    }
  };

  server.once("close", notifyClosed);

  const close = (): Promise<void> => {
    clearIdleTimer();
    if (closePromise !== null) {
      return closePromise;
    }
    const serverClosed = new Promise<void>((resolve, reject) => {
      if (!server.listening) {
        notifyClosed();
        resolve();
        return;
      }
      server.close((error) => {
        notifyClosed();
        if (error) {
          reject(error);
          return;
        }
        resolve();
      });
      server.closeIdleConnections?.();
      server.closeAllConnections?.();
    });
    closePromise = Promise.all([serverClosed, removeLaunchFile()]).then(() => {});
    return closePromise;
  };

  const resetIdleTimer = (): void => {
    clearIdleTimer();
    if (idleTimeoutMs > 0 && Number.isFinite(idleTimeoutMs)) {
      idleTimer = setTimeout(() => {
        void close();
      }, idleTimeoutMs);
      idleTimer.unref?.();
    }
  };

  await new Promise<void>((resolve, reject) => {
    const onError = (error: Error): void => {
      server.off("listening", onListening);
      reject(error);
    };
    const onListening = (): void => {
      server.off("error", onError);
      resolve();
    };
    server.once("error", onError);
    server.once("listening", onListening);
    server.listen(requestedPort, host);
  });

  const address = server.address();
  if (address === null || typeof address === "string") {
    await close();
    throw new Error("Failed to determine bound studio server port.");
  }

  const { port } = address as AddressInfo;
  boundPort = port;
  const url = studioLaunchUrl(port, token);
  const launchFile =
    options.launchDir === undefined ? null : await writeLaunchFile(options.launchDir, url);
  pendingLaunchFile = launchFile;

  resetIdleTimer();

  return {
    url,
    port,
    launchFile,
    close,
  };
}

export async function startDetachedStudioServer(
  options: DetachedStudioOptions,
): Promise<DetachedStudioHandle> {
  if (!Number.isFinite(options.idleTimeoutMs) || options.idleTimeoutMs <= 0) {
    throw new Error("Detached studio server requires a positive idleTimeoutMs.");
  }

  const detachedEntry = fileURLToPath(new URL("./detached.js", import.meta.url));
  const startTimeoutMs = options.startTimeoutMs ?? DEFAULT_DETACHED_START_TIMEOUT_MS;
  const child = spawn(process.execPath, [detachedEntry], {
    detached: true,
    stdio: ["ignore", "ignore", "ignore", "ipc"],
    windowsHide: true,
  });

  return new Promise<DetachedStudioHandle>((resolve, reject) => {
    let settled = false;

    const cleanup = (): void => {
      clearTimeout(timer);
      child.off("message", onMessage);
      child.off("error", onError);
      child.off("exit", onExit);
      child.off("disconnect", onDisconnect);
    };

    const fail = (error: Error): void => {
      if (settled) {
        return;
      }
      settled = true;
      cleanup();
      child.on("error", () => {});
      if (child.connected) {
        child.disconnect();
      }
      try {
        child.kill();
      } catch {
        // Detached process may have already exited.
      }
      child.unref();
      reject(error);
    };

    const timer = setTimeout(() => {
      fail(new Error("Timed out waiting for background studio server to start."));
    }, startTimeoutMs);

    const onError = (error: Error): void => {
      fail(new Error(`Failed to start background studio server: ${error.message}`));
    };

    const onExit = (code: number | null, signal: NodeJS.Signals | null): void => {
      fail(
        new Error(
          `Background studio server exited before reporting a URL (code=${String(code)}, signal=${String(signal)}).`,
        ),
      );
    };

    const onDisconnect = (): void => {
      fail(new Error("Background studio server disconnected before reporting a URL."));
    };

    const onMessage = (raw: unknown): void => {
      if (settled) {
        return;
      }
      const response = parseDetachedResponse(raw);
      if (response === null) {
        fail(new Error("Background studio server sent an invalid startup message."));
        return;
      }
      if (!response.ok) {
        fail(new Error(`Background studio server failed to start: ${response.error}`));
        return;
      }
      settled = true;
      cleanup();
      child.on("error", () => {});
      if (child.connected) {
        child.disconnect();
      }
      child.unref();
      resolve({
        url: response.url,
        port: response.port,
        pid: response.pid,
        launchFile: response.launchFile,
      });
    };

    child.once("error", onError);
    child.once("exit", onExit);
    child.once("disconnect", onDisconnect);
    child.once("message", onMessage);

    const request: DetachedStudioRequest = {
      report: options.report,
      namesHidden: options.namesHidden,
      idleTimeoutMs: options.idleTimeoutMs,
      templateHtml: options.templateHtml,
      launchDir: options.launchDir,
      plansFile: options.plansFile,
      guess: options.guess,
    };
    try {
      child.send(request, (error) => {
        if (error) {
          fail(
            new Error(`Failed to send report to background studio server: ${error.message}`),
          );
        }
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      fail(new Error(`Failed to send report to background studio server: ${message}`));
    }
  });
}

/**
 * Opens the launch file written by startStudioServer. It takes a file, never the launch URL,
 * because a browser started cold keeps its arguments visible to other local accounts.
 */
export function openBrowser(launchFile: string): void {
  if (!path.isAbsolute(launchFile) || path.extname(launchFile) !== ".html") {
    throw new Error("Invalid studio launch file.");
  }

  let command: string;
  let args: string[];
  let windowsHide = false;

  if (process.platform === "win32") {
    // cmd parses its arguments, so only URL-safe characters may reach it.
    const safeUrl = pathToFileURL(launchFile).href.replace(
      /[^A-Za-z0-9/:._~%-]/g,
      (char) =>
        Array.from(Buffer.from(char), (byte) => `%${byte.toString(16).toUpperCase().padStart(2, "0")}`).join(""),
    );
    command = "cmd";
    args = ["/c", "start", "", safeUrl];
    windowsHide = true;
  } else if (process.platform === "darwin") {
    command = "open";
    args = [launchFile];
  } else {
    command = "xdg-open";
    args = [launchFile];
  }

  const child = spawn(command, args, {
    detached: true,
    stdio: "ignore",
    windowsHide,
  });
  child.on("error", () => {
    // Ignore spawn errors in headless environments without a browser launcher.
  });
  child.unref();
}
