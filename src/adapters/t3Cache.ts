import { readFile } from "node:fs/promises";
import path from "node:path";
import { formatLocalDay, normalizeTokens } from "../domain/normalize.js";
import { totalTokenCount } from "../domain/tokens.js";
import {
  PROVIDER_IDS,
  type NormalizedSessionRecord,
  type NormalizedTokens,
  type ProviderCoverage,
  type ProviderId,
} from "../domain/types.js";
import type {
  ProviderAdapter,
  ProviderScanOptions,
  ProviderScanResult,
} from "./interface.js";
import { detectAdapterRoots } from "./locations.js";
import { opaquePiSessionId } from "./pi.js";
import {
  buildSessionRecords,
  deriveProviderCoverage,
  findVersionedFiles,
  isWithinWindow,
  type VersionedFile,
} from "./shared.js";
import { scanT3AntigravityCache } from "./t3AntigravityCache.js";
import {
  CURSOR_ACCOUNT_PROVIDER_IDS,
  scanT3CursorAccountCache,
} from "./t3CursorAccount.js";
import { isRecord } from "../domain/parse.js";

const CACHE_FILENAME_PATTERN = /^usage-scan-cache-v(\d+)\.json$/;

/**
 * T3 Code writes Pi models as `<provider>/<model>` and tool/summary usage as
 * `Tools/summaries`. Strip the provider prefix so T3 rows align with native Pi
 * sessions and map the synthetic bucket to `unknown`.
 */
function normalizeT3PiModel(rawModel: string): string {
  const trimmed = rawModel.trim();
  if (trimmed.toLowerCase() === "tools/summaries") {
    return "unknown";
  }
  const slash = trimmed.indexOf("/");
  if (slash > 0 && slash < trimmed.length - 1) {
    return trimmed.slice(slash + 1);
  }
  return trimmed;
}
const CURSOR_ACCOUNT_PROVIDER_SET: ReadonlySet<string> = new Set(
  CURSOR_ACCOUNT_PROVIDER_IDS,
);
const SCAN_CACHE_PROVIDER_IDS: readonly ProviderId[] = PROVIDER_IDS.filter(
  (provider) => !CURSOR_ACCOUNT_PROVIDER_SET.has(provider),
);
const SCAN_CACHE_PROVIDER_SET: ReadonlySet<string> = new Set(
  SCAN_CACHE_PROVIDER_IDS,
);

interface ParsedRow {
  readonly tsMs: number;
  readonly model: string;
  readonly tokens: NormalizedTokens;
}

interface SessionAccumulator {
  readonly dedupedRows: Map<string, ParsedRow>;
  readonly unkeyedRows: ParsedRow[];
}

function isProviderId(value: string): value is ProviderId {
  return SCAN_CACHE_PROVIDER_SET.has(value);
}

function parseOptionalTokenNumber(value: unknown): number | null {
  if (value === null || value === undefined) {
    return 0;
  }
  if (typeof value === "number" && Number.isFinite(value)) {
    return value;
  }
  return null;
}

function shouldReplaceDedupedRow(
  existing: ParsedRow,
  candidate: ParsedRow,
): boolean {
  if (candidate.tokens.outputTokens !== existing.tokens.outputTokens) {
    return candidate.tokens.outputTokens > existing.tokens.outputTokens;
  }
  const candidateTotal = totalTokenCount(candidate.tokens);
  const existingTotal = totalTokenCount(existing.tokens);
  if (candidateTotal !== existingTotal) {
    return candidateTotal > existingTotal;
  }
  return candidate.tsMs > existing.tsMs;
}

async function resolveCacheFiles(
  roots: readonly string[],
): Promise<readonly string[]> {
  const bestByRoot = new Map<string, VersionedFile>();
  for (const file of await findVersionedFiles(roots, CACHE_FILENAME_PATTERN)) {
    const best = bestByRoot.get(file.root);
    if (
      best === undefined ||
      file.version > best.version ||
      (file.version === best.version && file.name > best.name)
    ) {
      bestByRoot.set(file.root, file);
    }
  }
  return [...bestByRoot.values()].map((file) => file.filePath);
}

function getOrCreateSession(
  byProvider: Map<ProviderId, Map<string, SessionAccumulator>>,
  provider: ProviderId,
  sessionId: string,
): SessionAccumulator {
  let providerSessions = byProvider.get(provider);
  if (!providerSessions) {
    providerSessions = new Map();
    byProvider.set(provider, providerSessions);
  }
  let session = providerSessions.get(sessionId);
  if (!session) {
    session = { dedupedRows: new Map(), unkeyedRows: [] };
    providerSessions.set(sessionId, session);
  }
  return session;
}

export const t3CacheAdapter: ProviderAdapter = {
  id: "t3-cache",
  providersCovered: PROVIDER_IDS,

  detectRoots(
    env: NodeJS.ProcessEnv,
    homeDir: string,
  ): Promise<readonly string[]> {
    return detectAdapterRoots("t3-cache", env, homeDir);
  },

  async scan(options: ProviderScanOptions): Promise<ProviderScanResult> {
    const warnings: string[] = [];
    const cacheFiles = await resolveCacheFiles(options.roots);
    const byProvider = new Map<ProviderId, Map<string, SessionAccumulator>>();
    const providerCoveredSince = new Map<ProviderId, number>();
    // Skipped data marks coverage partial: per provider when the row's provider
    // is known, otherwise for every provider the scan reports.
    const providersWithSkippedRows = new Set<ProviderId>();
    let skippedUnattributedData = false;

    for (const filePath of cacheFiles) {
      const fileName = path.basename(filePath);
      let rawText: string;
      try {
        rawText = await readFile(filePath, "utf8");
      } catch {
        warnings.push(`Failed to read T3 cache file "${fileName}".`);
        skippedUnattributedData = true;
        continue;
      }

      let parsed: unknown;
      try {
        parsed = JSON.parse(rawText);
      } catch {
        // JSON.parse messages can quote raw file content, so never forward them.
        warnings.push(`Skipped corrupt T3 cache JSON file "${fileName}".`);
        skippedUnattributedData = true;
        continue;
      }

      if (!isRecord(parsed)) {
        warnings.push(`Invalid T3 cache root in "${fileName}": expected JSON object.`);
        skippedUnattributedData = true;
        continue;
      }

      const models = parsed.models;
      const sessions = parsed.sessions;
      const files = parsed.files;

      if (!Array.isArray(models) || !Array.isArray(sessions) || !isRecord(files)) {
        warnings.push(
          `Invalid T3 cache schema in "${fileName}": expected models[], sessions[], and files{}.`,
        );
        skippedUnattributedData = true;
        continue;
      }

      const coveredSince = parsed.coveredSince;
      if (coveredSince !== undefined) {
        if (!isRecord(coveredSince)) {
          warnings.push(
            `Ignoring malformed coveredSince in "${fileName}": expected object.`,
          );
          skippedUnattributedData = true;
        } else {
          let invalidCoveredCount = 0;
          for (const [rawKey, rawTimestamp] of Object.entries(coveredSince)) {
            const sepIndex = rawKey.indexOf("\u0000");
            const rawProvider =
              sepIndex === -1 ? rawKey : rawKey.slice(0, sepIndex);
            if (!isProviderId(rawProvider)) {
              continue;
            }
            if (typeof rawTimestamp !== "number" || !Number.isFinite(rawTimestamp)) {
              invalidCoveredCount += 1;
              providersWithSkippedRows.add(rawProvider);
              continue;
            }
            const existing = providerCoveredSince.get(rawProvider);
            if (existing === undefined || rawTimestamp > existing) {
              providerCoveredSince.set(rawProvider, rawTimestamp);
            }
          }
          if (invalidCoveredCount > 0) {
            warnings.push(
              `Ignored ${invalidCoveredCount} invalid coveredSince entry/entries in "${fileName}".`,
            );
          }
        }
      }

      let invalidEntryCount = 0;
      let invalidRowCount = 0;

      for (const entry of Object.values(files)) {
        if (!isRecord(entry) || typeof entry.p !== "string" || !Array.isArray(entry.r)) {
          invalidEntryCount += 1;
          continue;
        }

        if (!isProviderId(entry.p)) {
          continue;
        }

        const provider = entry.p;
        const invalidRowsBeforeEntry = invalidRowCount;
        for (const row of entry.r) {
          if (!Array.isArray(row) || row.length < 8) {
            invalidRowCount += 1;
            continue;
          }

          const tsMs = row[0];
          const modelIdx = row[1];
          const sessionIdx = row[2];
          if (
            typeof tsMs !== "number" ||
            !Number.isFinite(tsMs) ||
            typeof modelIdx !== "number" ||
            !Number.isInteger(modelIdx) ||
            modelIdx < 0 ||
            modelIdx >= models.length ||
            typeof sessionIdx !== "number" ||
            !Number.isInteger(sessionIdx) ||
            sessionIdx < 0 ||
            sessionIdx >= sessions.length
          ) {
            invalidRowCount += 1;
            continue;
          }

          const rawModel = models[modelIdx];
          const rawSessionId = sessions[sessionIdx];
          if (
            typeof rawModel !== "string" ||
            typeof rawSessionId !== "string" ||
            rawSessionId.trim().length === 0
          ) {
            invalidRowCount += 1;
            continue;
          }

          const inputTokens = parseOptionalTokenNumber(row[3]);
          const cachedInputTokens = parseOptionalTokenNumber(row[4]);
          const cacheCreationTokens = parseOptionalTokenNumber(row[5]);
          const outputTokens = parseOptionalTokenNumber(row[6]);
          const reasoningTokens = parseOptionalTokenNumber(row[7]);

          if (
            inputTokens === null ||
            cachedInputTokens === null ||
            cacheCreationTokens === null ||
            outputTokens === null ||
            reasoningTokens === null
          ) {
            invalidRowCount += 1;
            continue;
          }

          const tokens = normalizeTokens(
            {
              inputTokens,
              cachedInputTokens,
              cacheCreationTokens,
              outputTokens,
              reasoningTokens,
            },
            "anthropic-split",
          );

          const model =
            provider === "pi" ? normalizeT3PiModel(rawModel) : rawModel;
          const parsedRow: ParsedRow = {
            tsMs,
            model,
            tokens,
          };

          const trimmedSessionId = rawSessionId.trim();
          const sessionId =
            provider === "pi"
              ? opaquePiSessionId(trimmedSessionId)
              : trimmedSessionId;
          const accumulator = getOrCreateSession(byProvider, provider, sessionId);
          const rawDedupeKey = row[8];
          const dedupeKey =
            typeof rawDedupeKey === "string" ? rawDedupeKey.trim() : "";

          if (dedupeKey.length > 0) {
            const existing = accumulator.dedupedRows.get(dedupeKey);
            if (!existing || shouldReplaceDedupedRow(existing, parsedRow)) {
              accumulator.dedupedRows.set(dedupeKey, parsedRow);
            }
          } else {
            accumulator.unkeyedRows.push(parsedRow);
          }
        }
        if (invalidRowCount > invalidRowsBeforeEntry) {
          providersWithSkippedRows.add(provider);
        }
      }

      if (invalidEntryCount > 0) {
        skippedUnattributedData = true;
        warnings.push(
          `Skipped ${invalidEntryCount} malformed cache file entry/entries in "${fileName}".`,
        );
      }
      if (invalidRowCount > 0) {
        warnings.push(
          `Skipped ${invalidRowCount} invalid usage row(s) in "${fileName}".`,
        );
      }
    }

    const sessionRecords: NormalizedSessionRecord[] = [];

    for (const provider of SCAN_CACHE_PROVIDER_IDS) {
      const providerSessions = byProvider.get(provider);
      if (!providerSessions) {
        continue;
      }

      for (const [sessionId, accumulator] of providerSessions.entries()) {
        const rows: ParsedRow[] = [
          ...accumulator.unkeyedRows,
          ...accumulator.dedupedRows.values(),
        ];
        if (rows.length === 0) {
          continue;
        }

        let startedAtMs = Number.POSITIVE_INFINITY;
        let endedAtMs = Number.NEGATIVE_INFINITY;

        for (const row of rows) {
          if (row.tsMs < startedAtMs) {
            startedAtMs = row.tsMs;
          }
          if (row.tsMs > endedAtMs) {
            endedAtMs = row.tsMs;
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

        sessionRecords.push(...buildSessionRecords({
          hostId: options.hostId,
          hostTimeZone: options.hostTimeZone,
          provider,
          source: "t3-cache",
          sessionId,
          rawWorkspacePath: null,
          startedAtMs,
          endedAtMs,
          activityTimestampsMs: rows.map((row) => row.tsMs),
          usage: rows.map((row) => ({ atMs: row.tsMs, model: row.model, tokens: row.tokens })),
          tokenDefinitionApplied: "anthropic-split",
          behavior: null,
        }));
      }
    }

    const coverage: ProviderCoverage[] = [];
    for (const provider of SCAN_CACHE_PROVIDER_IDS) {
      const hasSessions = sessionRecords.some((s) => s.provider === provider);
      const coveredSinceMs = providerCoveredSince.get(provider);

      // A provider with no sessions only earns a coverage entry when the cache
      // actually started covering it inside the requested window.
      if (
        !hasSessions &&
        (coveredSinceMs === undefined || coveredSinceMs > options.untilUtcMs)
      ) {
        continue;
      }

      const partialReasons: string[] = [];
      if (coveredSinceMs !== undefined && coveredSinceMs > options.sinceUtcMs) {
        partialReasons.push(
          `T3 cache coverage starts ${formatLocalDay(
            new Date(coveredSinceMs),
            options.hostTimeZone,
          )}`,
        );
      }
      if (skippedUnattributedData || providersWithSkippedRows.has(provider)) {
        partialReasons.push("Skipped malformed T3 cache data");
      }
      const isPartial = partialReasons.length > 0;
      const partialReason = isPartial ? partialReasons.join("; ") : null;

      coverage.push(
        deriveProviderCoverage({
          provider,
          source: "t3-cache",
          sessions: sessionRecords,
          partial: isPartial,
          partialReason,
        }),
      );
    }

    const cursorAccount = await scanT3CursorAccountCache(options);
    const antigravity = await scanT3AntigravityCache(options);
    const allSessions = [
      ...sessionRecords,
      ...cursorAccount.sessions,
      ...antigravity.sessions,
    ];
    allSessions.sort((a, b) => {
      if (a.startedAtUtc !== b.startedAtUtc) {
        return a.startedAtUtc < b.startedAtUtc ? -1 : 1;
      }
      if (a.provider !== b.provider) {
        return a.provider < b.provider ? -1 : 1;
      }
      return a.sessionId < b.sessionId ? -1 : a.sessionId > b.sessionId ? 1 : 0;
    });

    return {
      sessions: allSessions,
      coverage: [...coverage, ...cursorAccount.coverage, ...antigravity.coverage],
      warnings: [...warnings, ...cursorAccount.warnings, ...antigravity.warnings],
    };
  },
};
