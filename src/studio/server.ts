import { spawn } from "node:child_process";
import { readFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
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

const STUDIO_URL_PATTERN = /^http:\/\/127\.0\.0\.1:(\d{1,5})\/?$/;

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

    let pathname: string;
    try {
      pathname = new URL(req.url ?? "/", `http://${LOOPBACK_HOST}`).pathname;
    } catch {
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
  const url = `http://${LOOPBACK_HOST}:${port}`;

  resetIdleTimer();

  return {
    url,
    port,
    close,
  };
}

export function openBrowser(url: string): void {
  if (!url.startsWith(`http://${LOOPBACK_HOST}:`)) {
    throw new Error(
      `Refusing to open non-loopback URL: expected prefix "http://${LOOPBACK_HOST}:".`,
    );
  }

  const match = STUDIO_URL_PATTERN.exec(url);
  const port = match?.[1] !== undefined ? Number(match[1]) : NaN;
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`Invalid studio URL: ${url}`);
  }
  // Rebuild from the validated port so nothing else from the input reaches the shell.
  const safeUrl = `http://${LOOPBACK_HOST}:${port}`;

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
