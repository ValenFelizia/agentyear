import { spawn } from "node:child_process";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";
import { formatActiveDuration } from "../domain/duration.js";
import type { RecapReport } from "../domain/types.js";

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
  readonly host?: "127.0.0.1" | undefined;
  readonly port?: number | undefined;
  readonly idleTimeoutMs?: number | undefined;
  readonly templateHtml?: string | undefined;
  readonly onClose?: (() => void) | undefined;
}

export interface StudioServerHandle {
  readonly url: string;
  readonly port: number;
  close(): Promise<void>;
}

export interface DetachedStudioOptions {
  readonly report: RecapReport;
  readonly idleTimeoutMs: number;
  readonly templateHtml?: string | undefined;
  readonly startTimeoutMs?: number | undefined;
}

export interface DetachedStudioHandle {
  readonly url: string;
  readonly port: number;
  readonly pid: number;
}

export interface DetachedStudioRequest {
  readonly report: RecapReport;
  readonly idleTimeoutMs: number;
  readonly templateHtml?: string | undefined;
}

export type DetachedStudioResponse =
  | {
      readonly ok: true;
      readonly url: string;
      readonly port: number;
      readonly pid: number;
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
    return template.replace("/*@duration*/", () => formatActiveDuration.toString());
  } catch (error) {
    if (isEnoentError(error)) {
      return FALLBACK_STUDIO_HTML;
    }
    throw new Error(
      `Failed to load studio template: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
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
  if (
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
  };
}

function studioLaunchUrl(port: number, token: string): string {
  return `http://${LOOPBACK_HOST}:${port}/?token=${token}`;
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
  const reportJson = JSON.stringify(options.report);
  const token = randomBytes(32).toString("base64url");
  const tokenDigest = digest(token);
  // Hashing first gives timingSafeEqual equal-length inputs whatever the caller sent.
  const isToken = (candidate: string | null | undefined): boolean =>
    typeof candidate === "string" && timingSafeEqual(digest(candidate), tokenDigest);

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
    resetIdleTimer();

    // DNS-rebinding guard: a page on an attacker domain resolving to 127.0.0.1
    // still sends its own Host header, so only the exact bound origin is served.
    if (req.headers.host !== `${LOOPBACK_HOST}:${boundPort}`) {
      writeJsonError(res, 403, "Forbidden");
      return;
    }

    if (req.method !== "GET") {
      writeJsonError(res, 405, "Method Not Allowed", { Allow: "GET" });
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
    // Cookies ignore ports, so the name carries it to keep concurrent Studios apart.
    const cookieName = `agentyear_studio_${boundPort}`;

    if (pathname === "/" && requestUrl.searchParams.has("token")) {
      if (!isToken(requestUrl.searchParams.get("token"))) {
        writeJsonError(res, 404, "Not Found");
        return;
      }
      res.writeHead(303, {
        Location: "/",
        "Set-Cookie": `${cookieName}=${token}; HttpOnly; SameSite=Strict; Path=/`,
        "Cache-Control": "no-store",
      });
      res.end();
      return;
    }

    if (!isToken(readCookie(req.headers.cookie, cookieName))) {
      writeJsonError(res, 404, "Not Found");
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
      res.writeHead(200, {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
      });
      res.end(reportJson);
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
    closePromise = new Promise<void>((resolve, reject) => {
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

  resetIdleTimer();

  return {
    url,
    port,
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
      });
    };

    child.once("error", onError);
    child.once("exit", onExit);
    child.once("disconnect", onDisconnect);
    child.once("message", onMessage);

    const request: DetachedStudioRequest = {
      report: options.report,
      idleTimeoutMs: options.idleTimeoutMs,
      templateHtml: options.templateHtml,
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

export function openBrowser(url: string): void {
  if (!url.startsWith(`http://${LOOPBACK_HOST}:`)) {
    throw new Error(
      `Refusing to open non-loopback URL: expected prefix "http://${LOOPBACK_HOST}:".`,
    );
  }

  const match = STUDIO_URL_PATTERN.exec(url);
  const port = match?.[1] !== undefined ? Number(match[1]) : NaN;
  const token = match?.[2];
  if (!Number.isInteger(port) || port < 1 || port > 65535 || token === undefined) {
    throw new Error("Invalid studio URL.");
  }
  // Rebuild from the validated parts so nothing else from the input reaches the shell.
  const safeUrl = studioLaunchUrl(port, token);

  let command: string;
  let args: string[];
  let windowsHide = false;

  if (process.platform === "win32") {
    command = "cmd";
    args = ["/c", "start", "", safeUrl];
    windowsHide = true;
  } else if (process.platform === "darwin") {
    command = "open";
    args = [safeUrl];
  } else {
    command = "xdg-open";
    args = [safeUrl];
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
