import { availableParallelism } from "node:os";
import { Worker } from "node:worker_threads";
import { mergeSessionRecords, type SessionSourceBatch } from "../domain/dedupe.js";
import type {
  NormalizedSessionRecord,
  ProviderCoverage,
  RecordOrigin,
} from "../domain/types.js";
import { antigravityAdapter } from "./antigravity.js";
import { claudeAdapter } from "./claude.js";
import {
  codexAdapter,
  findCodexRollouts,
  mergeCodexRolloutScans,
  scanCodexRollouts,
  type CodexRolloutScan,
  type CodexScanBatch,
} from "./codex.js";
import type { CodexQuotaTurn } from "../domain/quota.js";
import type { ProviderAdapter, ProviderScanOptions, ProviderScanResult } from "./interface.js";
import { copilotAdapter } from "./copilot.js";
import { cursorAdapter, devinAdapter, droidAdapter, hermesAdapter, museAdapter } from "./localHarnesses.js";
import { opencodeAdapter } from "./opencode.js";
import { piAdapter } from "./pi.js";
import { t3CacheAdapter } from "./t3Cache.js";

export const DEFAULT_ADAPTERS: readonly ProviderAdapter[] = [
  claudeAdapter,
  codexAdapter,
  opencodeAdapter,
  antigravityAdapter,
  piAdapter,
  copilotAdapter,
  droidAdapter,
  hermesAdapter,
  cursorAdapter,
  museAdapter,
  devinAdapter,
  t3CacheAdapter,
];

export interface ScanAllAdaptersOptions {
  readonly env: NodeJS.ProcessEnv;
  readonly homeDir: string;
  readonly sinceUtcMs: number;
  readonly untilUtcMs: number;
  readonly hostId: string;
  readonly hostTimeZone: string;
  readonly adapters?: readonly ProviderAdapter[] | undefined;
  readonly ledgerSessions?: readonly NormalizedSessionRecord[] | undefined;
}

export interface ScanAllAdaptersResult {
  readonly sessions: readonly NormalizedSessionRecord[];
  readonly coverage: readonly ProviderCoverage[];
  readonly warnings: readonly string[];
  /** Codex `rate_limits.plan_type` event counts per local month. */
  readonly codexPlanTypes?: ProviderScanResult["codexPlanTypes"];
}

async function runCodexWorker(batch: CodexScanBatch): Promise<CodexRolloutScan> {
  try {
    return await new Promise<CodexRolloutScan>((resolve, reject) => {
      const worker = new Worker(new URL("./codexWorker.js", import.meta.url), {
        workerData: batch,
        execArgv: [],
      });
      worker.once("message", resolve);
      worker.once("error", reject);
      worker.once("exit", (code) => reject(new Error(`Codex worker exited before reporting (${code})`)));
    });
  } catch {
    return scanCodexRollouts(batch.options, batch.files);
  }
}

async function scanCodexConcurrently(
  options: ProviderScanOptions,
  hasOtherProviders: boolean,
): Promise<readonly CodexRolloutScan[]> {
  const files = await findCodexRollouts(options);
  if (files.length === 0) return [];

  const totalBytes = files.reduce((total, { size }) => total + size, 0);
  if (files.length < 2 || totalBytes < 16 * 1024 * 1024) {
    const scan = hasOtherProviders
      ? await runCodexWorker({ options, files })
      : await scanCodexRollouts(options, files);
    return [scan];
  }

  // Keep both groups contiguous so warning order and duplicate tie-breaking
  // match a serial scan. Balance by bytes since file sizes vary substantially.
  let bytes = 0;
  const middle = files.findIndex(({ size }) => {
    bytes += size;
    return bytes >= totalBytes / 2;
  }) + 1;
  const cut = Math.min(middle, files.length - 1);
  return Promise.all([
    runCodexWorker({ options, files: files.slice(0, cut) }),
    runCodexWorker({ options, files: files.slice(cut) }),
  ]);
}

function canUseCodexWorker(): boolean {
  return import.meta.url.endsWith(".js") && availableParallelism() > 1;
}

/** Every Codex turn on disk that recorded the weekly quota meter, from any year. */
export async function scanCodexQuota(
  options: Pick<ScanAllAdaptersOptions, "env" | "homeDir" | "hostId" | "hostTimeZone">,
): Promise<{ readonly turns: readonly CodexQuotaTurn[]; readonly warnings: readonly string[] }> {
  const scanOptions: ProviderScanOptions = {
    roots: await codexAdapter.detectRoots(options.env, options.homeDir),
    sinceUtcMs: 0,
    untilUtcMs: Number.MAX_SAFE_INTEGER,
    hostId: options.hostId,
    hostTimeZone: options.hostTimeZone,
  };
  const scans = canUseCodexWorker()
    ? await scanCodexConcurrently(scanOptions, false)
    : [await scanCodexRollouts(scanOptions, await findCodexRollouts(scanOptions))];
  return {
    turns: scans.flatMap((scan) => scan.quotaTurns),
    warnings: scans.flatMap((scan) => scan.warnings),
  };
}

export async function scanAllAdapters(
  options: ScanAllAdaptersOptions,
): Promise<ScanAllAdaptersResult> {
  const adapters = options.adapters ?? DEFAULT_ADAPTERS;
  const batches: SessionSourceBatch[] = [];
  const coverage: ProviderCoverage[] = [];
  const warnings: string[] = [];
  let codexPlanTypes: ProviderScanResult["codexPlanTypes"];

  const detected = await Promise.all(
    adapters.map(async (adapter) => ({
      adapter,
      roots: await adapter.detectRoots(options.env, options.homeDir),
    })),
  );
  const useCodexWorker = options.adapters === undefined && canUseCodexWorker();
  const hasOtherProviders = detected.some(({ adapter, roots }) =>
    adapter !== codexAdapter && roots.length > 0,
  );
  const results = await Promise.all(
    detected.map(async ({ adapter, roots }) => {
      if (roots.length === 0) {
        return { adapter, result: null };
      }
      const scanOptions = {
        roots,
        sinceUtcMs: options.sinceUtcMs,
        untilUtcMs: options.untilUtcMs,
        hostId: options.hostId,
        hostTimeZone: options.hostTimeZone,
      };
      // Native SQLite and other transcript parsers can run while Codex decodes.
      const result = useCodexWorker && adapter === codexAdapter
        ? mergeCodexRolloutScans(await scanCodexConcurrently(scanOptions, hasOtherProviders))
        : await adapter.scan(scanOptions);
      return { adapter, result };
    }),
  );

  for (const { adapter, result } of results) {
    if (result === null) {
      continue;
    }
    const origin: RecordOrigin =
      adapter.id === "t3-cache" ? "t3-cache" : "native";
    batches.push({ origin, sessions: result.sessionRuns ?? result.sessions });
    coverage.push(...result.coverage);
    warnings.push(...result.warnings);
    codexPlanTypes ??= result.codexPlanTypes;
  }

  if (options.ledgerSessions && options.ledgerSessions.length > 0) {
    batches.push({ origin: "ledger", sessions: options.ledgerSessions });
  }

  const sessions = mergeSessionRecords(batches);
  return {
    sessions,
    // Suppress the empty Cursor row when T3 accounted for every conversation.
    coverage: coverage.filter((entry) => entry.provider !== "cursor" || entry.partial ||
      entry.sessionCount === 0 || sessions.some((session) => session.provider === "cursor")),
    warnings,
    ...(codexPlanTypes === undefined ? {} : { codexPlanTypes }),
  };
}
