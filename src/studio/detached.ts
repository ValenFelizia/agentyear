import { isQuizGuess } from "../domain/quiz.js";
import {
  startStudioServer,
  type DetachedStudioRequest,
  type DetachedStudioResponse,
} from "./server.js";

function sendResponse(message: DetachedStudioResponse): void {
  if (typeof process.send !== "function" || !process.connected) {
    return;
  }
  try {
    process.send(message);
  } catch {
    // Parent already disconnected.
  }
}

function isValidRequest(value: unknown): value is DetachedStudioRequest {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const candidate = value as Record<string, unknown>;
  return (
    typeof candidate["report"] === "object" &&
    candidate["report"] !== null &&
    typeof candidate["idleTimeoutMs"] === "number" &&
    Number.isFinite(candidate["idleTimeoutMs"]) &&
    candidate["idleTimeoutMs"] > 0 &&
    (candidate["namesHidden"] === undefined || typeof candidate["namesHidden"] === "boolean") &&
    (candidate["templateHtml"] === undefined ||
      typeof candidate["templateHtml"] === "string") &&
    (candidate["launchDir"] === undefined || typeof candidate["launchDir"] === "string") &&
    (candidate["plansFile"] === undefined || typeof candidate["plansFile"] === "string") &&
    (candidate["skipQuiz"] === undefined || typeof candidate["skipQuiz"] === "boolean") &&
    (candidate["guess"] === undefined || isQuizGuess(candidate["guess"]))
  );
}

if (typeof process.send !== "function") {
  process.exitCode = 1;
} else {
  let received = false;
  const onEarlyDisconnect = (): void => {
    if (!received) {
      process.exitCode = 1;
    }
  };
  process.once("disconnect", onEarlyDisconnect);

  process.once("message", (raw: unknown) => {
    received = true;
    process.off("disconnect", onEarlyDisconnect);

    if (!isValidRequest(raw)) {
      sendResponse({ ok: false, error: "Invalid detached studio request." });
      if (process.connected) {
        process.disconnect();
      }
      process.exitCode = 1;
      return;
    }

    void (async () => {
      try {
        let shutdown = (): void => {};
        const handle = await startStudioServer({
          report: raw.report,
          namesHidden: raw.namesHidden,
          idleTimeoutMs: raw.idleTimeoutMs,
          templateHtml: raw.templateHtml,
          launchDir: raw.launchDir,
          plansFile: raw.plansFile,
          ...(raw.guess === undefined ? {} : { guess: raw.guess }),
          ...(raw.skipQuiz === undefined ? {} : { skipQuiz: raw.skipQuiz }),
          onClose: () => {
            process.off("SIGINT", shutdown);
            process.off("SIGTERM", shutdown);
          },
        });
        shutdown = (): void => {
          void handle.close();
        };
        process.once("SIGINT", shutdown);
        process.once("SIGTERM", shutdown);

        if (!process.connected) {
          await handle.close();
          return;
        }

        sendResponse({
          ok: true,
          url: handle.url,
          port: handle.port,
          pid: process.pid,
          launchFile: handle.launchFile,
        });
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        sendResponse({ ok: false, error: message });
        if (process.connected) {
          process.disconnect();
        }
        process.exitCode = 1;
      }
    })();
  });
}
