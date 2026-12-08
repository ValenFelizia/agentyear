import { readdir, readFile, stat } from "node:fs/promises";
import path from "node:path";
import { formatLocalDay, normalizeTokens } from "../domain/normalize.js";
import { sumTokens } from "../domain/tokens.js";
import type {
  NormalizedSessionRecord,
  NormalizedTokens,
  ProviderCoverage,
} from "../domain/types.js";
import type { ProviderScanOptions, ProviderScanResult } from "./interface.js";
import {
  buildSessionRecord,
  deriveProviderCoverage,
  isWithinWindow,
} from "./shared.js";

const CURSOR_ACCOUNT_CACHE_FILENAME_PATTERN =
  /^usage-cursor-account-cache-v(\d+)\.json$/;

export const CURSOR_ACCOUNT_PROVIDER_IDS = ["grok-build", "grok-bot"] as const;
export type CursorAccountProviderId =
  (typeof CURSOR_ACCOUNT_PROVIDER_IDS)[number];

interface DecodedUsageRow {
  readonly timestampMs: number;
  readonly model: string;
  readonly sessionId: string;
  readonly uncachedInputTokens: number;
  readonly cachedInputTokens: number;
  readonly cacheCreationTokens: number;
  readonly outputTokens: number;
  readonly reportedCostUsd: number | null;
}

interface DecodedAccount {
  readonly sinceMs: number;
  readonly rows: readonly DecodedUsageRow[];
  readonly emptySessionRowCount: number;
}

type FileDecodeResult =
  | {
      readonly ok: true;
      readonly accounts: readonly DecodedAccount[];
      readonly malformedAccountCount: number;
    }
  | {
      readonly ok: false;
      readonly warning: string;
    };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isNonNegativeFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

function parseCacheVersion(fileName: string): number | null {
  const match = CURSOR_ACCOUNT_CACHE_FILENAME_PATTERN.exec(fileName);
  if (!match?.[1]) {
    return null;
  }
  const version = Number.parseInt(match[1], 10);
  return Number.isSafeInteger(version) ? version : null;
}

function classifyCursorAccountProvider(model: string): CursorAccountProviderId {
  return model.startsWith("grok-bot") ? "grok-bot" : "grok-build";
}

// v1 caches can hold the same billing events under two credential keys with
// different dedupeKeys, so deduplication keys on row content rather than dedupeKey.
function recordContentSignature(row: DecodedUsageRow): string {
  return JSON.stringify([
    row.timestampMs,
    row.model,
    row.sessionId,
    row.uncachedInputTokens,
    row.cachedInputTokens,
    row.cacheCreationTokens,
    row.outputTokens,
    row.reportedCostUsd,
  ]);
}

function decodeAccount(
  rawAccount: unknown,
  strings: readonly string[],
): DecodedAccount | null {
  if (!isRecord(rawAccount)) {
    return null;
  }

  const accountKey = rawAccount["accountKey"];
  const sinceMs = rawAccount["sinceMs"];
  const untilMs = rawAccount["untilMs"];
  const fetchedAtMs = rawAccount["fetchedAtMs"];
  const records = rawAccount["records"];

  if (
    typeof accountKey !== "string" ||
    accountKey.length === 0 ||
    typeof sinceMs !== "number" ||
    !Number.isFinite(sinceMs) ||
    typeof untilMs !== "number" ||
    !Number.isFinite(untilMs) ||
    typeof fetchedAtMs !== "number" ||
    !Number.isFinite(fetchedAtMs) ||
    sinceMs > untilMs ||
    !Array.isArray(records)
  ) {
    return null;
  }

  const rows: DecodedUsageRow[] = [];
  let emptySessionRowCount = 0;

  for (const row of records) {
    if (!Array.isArray(row) || row.length !== 9) {
      return null;
    }

    const timestampMs = row[0];
    const modelIdx = row[1];
    const sessionIdx = row[2];
    const uncachedInputTokens = row[3];
    const cachedInputTokens = row[4];
    const cacheCreationTokens = row[5];
    const outputTokens = row[6];
    const reportedCostUsd = row[7];
    const dedupeKey = row[8];

    if (
      typeof timestampMs !== "number" ||
      !Number.isFinite(timestampMs) ||
      typeof modelIdx !== "number" ||
      !Number.isInteger(modelIdx) ||
      modelIdx < 0 ||
      modelIdx >= strings.length ||
      typeof sessionIdx !== "number" ||
      !Number.isInteger(sessionIdx) ||
      sessionIdx < 0 ||
      sessionIdx >= strings.length ||
      !isNonNegativeFiniteNumber(uncachedInputTokens) ||
      !isNonNegativeFiniteNumber(cachedInputTokens) ||
      !isNonNegativeFiniteNumber(cacheCreationTokens) ||
      !isNonNegativeFiniteNumber(outputTokens) ||
      (reportedCostUsd !== null && !isNonNegativeFiniteNumber(reportedCostUsd)) ||
      typeof dedupeKey !== "string"
    ) {
      return null;
    }

    const sessionId = strings[sessionIdx]!.trim();
    if (sessionId.length === 0) {
      emptySessionRowCount += 1;
      continue;
    }

    rows.push({
      timestampMs,
      model: strings[modelIdx]!.trim(),
      sessionId,
      uncachedInputTokens,
      cachedInputTokens,
      cacheCreationTokens,
      outputTokens,
      reportedCostUsd,
    });
  }

  return {
    sinceMs,
    rows,
    emptySessionRowCount,
  };
}

function decodeCacheFile(parsed: unknown, fileName: string): FileDecodeResult {
  if (!isRecord(parsed)) {
    return {
      ok: false,
      warning: `Invalid T3 Cursor account cache root in "${fileName}": expected JSON object.`,
    };
  }

  const version = parsed["version"];
  if (version !== 1 && version !== 2) {
    const warning =
      typeof version === "number" && Number.isInteger(version)
        ? `Skipped unsupported T3 Cursor account cache version ${version} in "${fileName}".`
        : `Invalid T3 Cursor account cache version in "${fileName}".`;
    return { ok: false, warning };
  }

  const strings = parsed["strings"];
  const accounts = parsed["accounts"];
  if (
    !Array.isArray(strings) ||
    !strings.every((value): value is string => typeof value === "string") ||
    !isRecord(accounts)
  ) {
    return {
      ok: false,
      warning: `Invalid T3 Cursor account cache schema in "${fileName}": expected strings[] and accounts{}.`,
    };
  }

  const decodedAccounts: DecodedAccount[] = [];
  let malformedAccountCount = 0;

  for (const rawAccount of Object.values(accounts)) {
    const decoded = decodeAccount(rawAccount, strings);
    if (decoded === null) {
      malformedAccountCount += 1;
      continue;
    }
    decodedAccounts.push(decoded);
  }

  return {
    ok: true,
    accounts: decodedAccounts,
    malformedAccountCount,
  };
}

async function resolveCursorAccountCacheFiles(
  roots: readonly string[],
): Promise<readonly string[]> {
  const candidates: {
    readonly version: number;
    readonly name: string;
    readonly resolved: string;
    readonly filePath: string;
  }[] = [];
  const seen = new Set<string>();

  const addUnique = (filePath: string, version: number): void => {
    const resolved = path.resolve(filePath);
    if (!seen.has(resolved)) {
      seen.add(resolved);
      candidates.push({
        version,
        name: path.basename(filePath),
        resolved,
        filePath,
      });
    }
  };

  for (const root of roots) {
    let rootStat;
    try {
      rootStat = await stat(root);
    } catch {
      continue;
    }

    if (rootStat.isFile()) {
      const version = parseCacheVersion(path.basename(root));
      if (version !== null) {
        addUnique(root, version);
      }
      continue;
    }

    if (!rootStat.isDirectory()) {
      continue;
    }

    let entries;
    try {
      entries = await readdir(root, { withFileTypes: true });
    } catch {
      continue;
    }

    for (const entry of entries) {
      const version = parseCacheVersion(entry.name);
      if (version === null) {
        continue;
      }

      const fullPath = path.join(root, entry.name);
      let isFile = entry.isFile();
      if (!isFile && entry.isSymbolicLink()) {
        try {
          isFile = (await stat(fullPath)).isFile();
        } catch {
          isFile = false;
        }
      }
      if (!isFile) {
        continue;
      }

      addUnique(fullPath, version);
    }
  }

  candidates.sort(
    (a, b) =>
      a.version - b.version ||
      (a.name < b.name ? -1 : a.name > b.name ? 1 : 0) ||
      (a.resolved < b.resolved ? -1 : a.resolved > b.resolved ? 1 : 0),
  );

  return candidates.map((entry) => entry.filePath);
}

export async function scanT3CursorAccountCache(
  options: ProviderScanOptions,
): Promise<ProviderScanResult> {
  const warnings: string[] = [];
  const cacheFiles = await resolveCursorAccountCacheFiles(options.roots);
  const seenSignatures = new Set<string>();
  const byProvider = new Map<
    CursorAccountProviderId,
    Map<string, DecodedUsageRow[]>
  >();
  let earliestSinceMs: number | undefined;
  let skippedData = false;

  for (const filePath of cacheFiles) {
    const fileName = path.basename(filePath);
    let rawText: string;
    try {
      rawText = await readFile(filePath, "utf8");
    } catch {
      warnings.push(`Failed to read T3 Cursor account cache file "${fileName}".`);
      skippedData = true;
      continue;
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(rawText);
    } catch {
      // JSON.parse messages can quote raw file content, so never forward them.
      warnings.push(
        `Skipped corrupt T3 Cursor account cache JSON file "${fileName}".`,
      );
      skippedData = true;
      continue;
    }

    const decoded = decodeCacheFile(parsed, fileName);
    if (!decoded.ok) {
      warnings.push(decoded.warning);
      skippedData = true;
      continue;
    }

    if (decoded.malformedAccountCount > 0) {
      skippedData = true;
      warnings.push(
        `Skipped ${decoded.malformedAccountCount} malformed T3 Cursor account cache entry/entries in "${fileName}".`,
      );
    }

    let emptySessionRowCount = 0;

    for (const account of decoded.accounts) {
      if (earliestSinceMs === undefined || account.sinceMs < earliestSinceMs) {
        earliestSinceMs = account.sinceMs;
      }
      emptySessionRowCount += account.emptySessionRowCount;

      for (const row of account.rows) {
        const signature = recordContentSignature(row);
        if (seenSignatures.has(signature)) {
          continue;
        }
        seenSignatures.add(signature);

        const provider = classifyCursorAccountProvider(row.model);
        let providerSessions = byProvider.get(provider);
        if (!providerSessions) {
          providerSessions = new Map();
          byProvider.set(provider, providerSessions);
        }
        let sessionRows = providerSessions.get(row.sessionId);
        if (!sessionRows) {
          sessionRows = [];
          providerSessions.set(row.sessionId, sessionRows);
        }
        sessionRows.push(row);
      }
    }

    if (emptySessionRowCount > 0) {
      skippedData = true;
      warnings.push(
        `Skipped ${emptySessionRowCount} T3 Cursor account cache row(s) with empty sessionId in "${fileName}".`,
      );
    }
  }

  const sessionRecords: NormalizedSessionRecord[] = [];

  for (const provider of CURSOR_ACCOUNT_PROVIDER_IDS) {
    const providerSessions = byProvider.get(provider);
    if (!providerSessions) {
      continue;
    }

    for (const [sessionId, rows] of providerSessions.entries()) {
      if (rows.length === 0) {
        continue;
      }

      let startedAtMs = Number.POSITIVE_INFINITY;
      let endedAtMs = Number.NEGATIVE_INFINITY;
      const modelsMap: Record<string, NormalizedTokens> = {};
      let reportedCostSum = 0;
      let hasReportedCost = false;

      for (const row of rows) {
        if (row.timestampMs < startedAtMs) {
          startedAtMs = row.timestampMs;
        }
        if (row.timestampMs > endedAtMs) {
          endedAtMs = row.timestampMs;
        }

        const tokens = normalizeTokens(
          {
            inputTokens: row.uncachedInputTokens,
            cachedInputTokens: row.cachedInputTokens,
            cacheCreationTokens: row.cacheCreationTokens,
            outputTokens: row.outputTokens,
            reasoningTokens: 0,
          },
          "anthropic-split",
        );

        const existing = modelsMap[row.model];
        modelsMap[row.model] = existing ? sumTokens(existing, tokens) : tokens;

        if (row.reportedCostUsd !== null) {
          reportedCostSum += row.reportedCostUsd;
          hasReportedCost = true;
        }
      }

      if (
        !isWithinWindow(
          startedAtMs,
          endedAtMs,
          options.sinceUtcMs,
          options.untilUtcMs,
        )
      ) {
        continue;
      }

      const record = buildSessionRecord({
        hostId: options.hostId,
        hostTimeZone: options.hostTimeZone,
        provider,
        source: "t3-cache",
        sessionId,
        rawWorkspacePath: null,
        startedAtMs,
        endedAtMs,
        activityTimestampsMs: rows.map((row) => row.timestampMs),
        models: modelsMap,
        tokenDefinitionApplied: "anthropic-split",
        reportedCostUsd: hasReportedCost ? reportedCostSum : null,
        behavior: null,
      });

      if (record !== null) {
        sessionRecords.push(record);
      }
    }
  }

  const coverage: ProviderCoverage[] = [];
  for (const provider of CURSOR_ACCOUNT_PROVIDER_IDS) {
    if (!sessionRecords.some((session) => session.provider === provider)) {
      continue;
    }

    const partialReasons: string[] = [];
    if (
      earliestSinceMs !== undefined &&
      earliestSinceMs > options.sinceUtcMs
    ) {
      partialReasons.push(
        `T3 Cursor account cache starts ${formatLocalDay(
          new Date(earliestSinceMs),
          options.hostTimeZone,
        )}`,
      );
    }
    if (skippedData) {
      partialReasons.push("Skipped T3 Cursor account cache data");
    }

    const isPartial = partialReasons.length > 0;
    coverage.push(
      deriveProviderCoverage({
        provider,
        source: "t3-cache",
        sessions: sessionRecords,
        partial: isPartial,
        partialReason: isPartial ? partialReasons.join("; ") : null,
      }),
    );
  }

  return {
    sessions: sessionRecords,
    coverage,
    warnings,
  };
}
