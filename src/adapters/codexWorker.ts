import { parentPort, workerData } from "node:worker_threads";
import { scanCodexRollouts, type CodexScanBatch } from "./codex.js";

if (parentPort !== null) {
  const { options, files }: CodexScanBatch = workerData;
  parentPort.postMessage(await scanCodexRollouts(options, files));
}
