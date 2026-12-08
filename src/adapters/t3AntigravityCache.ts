import { readFile } from "node:fs/promises";
import path from "node:path";
import { normalizeTokens } from "../domain/normalize.js";
import type {
  NormalizedSessionRecord,
  NormalizedTokens,
  ProviderCoverage,
} from "../domain/types.js";
import type { ProviderScanOptions, ProviderScanResult } from "./interface.js";
import {
  buildSessionRecords,
  deriveProviderCoverage,
  findVersionedFiles,
  isWithinWindow,
} from "./shared.js";

// T3 Code decodes each Antigravity `conversations/<id>.db` into usage rows and
// caches them here. Older Antigravity transcripts carry no token fields, so
// this cache is the only local token source for those sessions.
const ANTIGRAVITY_CACHE_FILENAME_PATTERN = /^usage-antigravity-cache-v(\d+)\.json$/;
const SUPPORTED_VERSION = 1;

/** One request's usage. Rows that share a request key are the same request. */
interface UsageRow {
  readonly timestampMs: number;
  readonly model: string;
  readonly sessionId: string;
  readonly tokens: NormalizedTokens;
  readonly keys: readonly string[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isCount(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

// Row layout: [tsMs, modelIdx, sessionIdx, uncached, cached, cacheWrite,
// output, reasoning, dedupeKey, modelId, modelQuality, tsQuality, keys[]].
function decodeRows(file: Record<string, unknown>): UsageRow[] | null {
  const strings = file["strings"];
  const databases = file["databases"];
  if (!Array.isArray(strings) || !isRecord(databases)) return null;
  const stringAt = (index: unknown): string | undefined =>
    typeof index === "number" && typeof strings[index] === "string"
      ? strings[index]
      : undefined;

  const rows: UsageRow[] = [];
  for (const db of Object.values(databases)) {
    if (!isRecord(db) || !Array.isArray(db["c"])) continue;
    const modelById = new Map<unknown, string>();
    for (const entry of Array.isArray(db["m"]) ? db["m"] : []) {
      const name = Array.isArray(entry) ? stringAt(entry[1]) : undefined;
      if (name) modelById.set(entry[0], name);
    }
    for (const row of db["c"]) {
      if (!Array.isArray(row) || row.length !== 13) return null;
      const [timestampMs, modelIdx, sessionIdx, ...rest] = row;
      const counts = rest.slice(0, 5);
      const sessionId = stringAt(sessionIdx)?.trim();
      const keys = row[12];
      if (
        typeof timestampMs !== "number" || !Number.isFinite(timestampMs) ||
        !sessionId || !counts.every(isCount) ||
        !Array.isArray(keys) || !keys.every((key) => typeof key === "string")
      ) {
        return null;
      }
      rows.push({
        timestampMs,
        model: stringAt(modelIdx) || modelById.get(row[9]) || "unknown",
        sessionId,
        tokens: normalizeTokens(
          {
            inputTokens: counts[0],
            cachedInputTokens: counts[1],
            cacheCreationTokens: counts[2],
            outputTokens: counts[3],
            reasoningTokens: counts[4],
          },
          "anthropic-split",
        ),
        keys,
      });
    }
  }
  return rows;
}

function maxTokens(a: NormalizedTokens, b: NormalizedTokens): NormalizedTokens {
  return {
    uncachedInputTokens: Math.max(a.uncachedInputTokens, b.uncachedInputTokens),
    cachedInputTokens: Math.max(a.cachedInputTokens, b.cachedInputTokens),
    cacheCreationTokens: Math.max(a.cacheCreationTokens, b.cacheCreationTokens),
    outputTokens: Math.max(a.outputTokens, b.outputTokens),
    reasoningTokens: Math.max(a.reasoningTokens, b.reasoningTokens),
  };
}

/** Merges rows that share any request key, keeping each field's largest count. */
function mergeRequests(rows: readonly UsageRow[]): UsageRow[] {
  const merged: (UsageRow | null)[] = [];
  const indexByKey = new Map<string, number>();
  for (const row of rows) {
    // Without request ids, older conversations log each request three times
    // (one step row, two generation rows) with identical counts, and T3 Code
    // sums all three.
    const keys = row.keys.length > 0
      ? row.keys
      : [`${row.sessionId}\u0000${Object.values(row.tokens).join(",")}`];
    let current: UsageRow = { ...row, keys };
    for (const key of keys) {
      const index = indexByKey.get(key);
      const other = index === undefined ? null : merged[index];
      if (index === undefined || !other) continue;
      merged[index] = null;
      current = {
        timestampMs: Math.min(current.timestampMs, other.timestampMs),
        model: other.model !== "unknown" ? other.model : current.model,
        sessionId: other.sessionId,
        tokens: maxTokens(current.tokens, other.tokens),
        keys: [...new Set([...other.keys, ...current.keys])],
      };
    }
    const index = merged.push(current) - 1;
    for (const key of current.keys) indexByKey.set(key, index);
  }
  return merged.filter((row): row is UsageRow => row !== null);
}

export async function scanT3AntigravityCache(
  options: ProviderScanOptions,
): Promise<ProviderScanResult> {
  const warnings: string[] = [];
  const rows: UsageRow[] = [];

  for (const file of await findVersionedFiles(options.roots, ANTIGRAVITY_CACHE_FILENAME_PATTERN)) {
    const fileName = path.basename(file.filePath);
    if (file.version !== SUPPORTED_VERSION) {
      warnings.push(`Skipped unsupported T3 Antigravity usage cache version ${file.version} in "${fileName}".`);
      continue;
    }
    let decoded: UsageRow[] | null = null;
    try {
      const parsed: unknown = JSON.parse(await readFile(file.filePath, "utf8"));
      decoded = isRecord(parsed) && parsed["version"] === SUPPORTED_VERSION ? decodeRows(parsed) : null;
    } catch {
      decoded = null;
    }
    if (decoded === null) {
      warnings.push(`Skipped unreadable T3 Antigravity usage cache "${fileName}".`);
      continue;
    }
    rows.push(...decoded);
  }

  const bySession = new Map<string, UsageRow[]>();
  for (const row of mergeRequests(rows)) {
    const sessionRows = bySession.get(row.sessionId) ?? [];
    sessionRows.push(row);
    bySession.set(row.sessionId, sessionRows);
  }

  const sessions: NormalizedSessionRecord[] = [];
  for (const [sessionId, sessionRows] of bySession) {
    const timestamps = sessionRows.map((row) => row.timestampMs);
    const startedAtMs = timestamps.reduce((a, b) => Math.min(a, b));
    const endedAtMs = timestamps.reduce((a, b) => Math.max(a, b));
    if (!isWithinWindow(startedAtMs, endedAtMs, options.sinceUtcMs, options.untilUtcMs)) {
      continue;
    }
    sessions.push(...buildSessionRecords({
      hostId: options.hostId,
      hostTimeZone: options.hostTimeZone,
      provider: "antigravity",
      source: "t3-cache",
      sessionId,
      rawWorkspacePath: null,
      startedAtMs,
      endedAtMs,
      activityTimestampsMs: timestamps,
      usage: sessionRows.map((row) => ({ atMs: row.timestampMs, model: row.model, tokens: row.tokens })),
      tokenDefinitionApplied: "anthropic-split",
      behavior: null,
    }));
  }

  const coverage: ProviderCoverage[] = sessions.length === 0 ? [] : [
    deriveProviderCoverage({
      provider: "antigravity",
      source: "t3-cache",
      sessions,
      partial: warnings.length > 0,
      partialReason: warnings.length > 0 ? "Skipped T3 Antigravity usage cache data" : null,
    }),
  ];
  return { sessions, coverage, warnings };
}
