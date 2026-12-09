import { readFile } from "node:fs/promises";
import path from "node:path";
import { normalizeTokens } from "../domain/normalize.js";
import { isRecord } from "../domain/parse.js";
import type {
  NormalizedSessionRecord,
  NormalizedTokens,
  ProviderCoverage,
} from "../domain/types.js";
import { opaqueAntigravitySessionId } from "./antigravity.js";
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
const MAX_DATE_MS = 8_640_000_000_000_000;
const PLAIN_MODEL_ID_PATTERN = /^[a-z0-9][a-z0-9._-]{0,99}$/i;
// Rows without request ids carry `antigravity:<conversation>:<kind>:<entry>:<part>`.
const COPY_ID_PATTERN = /^antigravity:.+:(step|generation):(\d+):(\d+)$/;

/** One request's usage. Rows that share a request key are the same request. */
interface UsageRow {
  readonly timestampMs: number;
  readonly timestampQuality: number;
  readonly model: string;
  readonly modelQuality: number;
  readonly sessionId: string;
  readonly tokens: NormalizedTokens;
  readonly copyId: string;
  readonly keys: readonly string[];
}

interface DecodedFile {
  readonly rows: UsageRow[];
  readonly malformedRows: number;
  readonly malformedDatabases: number;
}

function isCount(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function qualityAt(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

const REQUEST_TIMESTAMP_QUALITY = 2;

// Row layout: [tsMs, modelIdx, sessionIdx, uncached, cached, cacheWrite,
// output, reasoning, copyId, modelId, modelQuality, tsQuality, keys[]].
// modelQuality 4 marks a concrete model; tsQuality 2 marks the request's own
// timestamp, lower values a conversation or scan-time fallback.
function decodeRows(file: Record<string, unknown>): DecodedFile | null {
  const strings = file["strings"];
  const databases = file["databases"];
  if (!Array.isArray(strings) || !isRecord(databases)) return null;
  const stringAt = (index: unknown): string | undefined =>
    typeof index === "number" && typeof strings[index] === "string"
      ? strings[index]
      : undefined;

  const rows: UsageRow[] = [];
  let malformedRows = 0;
  let malformedDatabases = 0;
  for (const db of Object.values(databases)) {
    if (!isRecord(db) || !Array.isArray(db["c"])) {
      malformedDatabases += 1;
      continue;
    }
    const modelById = new Map<unknown, string>();
    for (const entry of Array.isArray(db["m"]) ? db["m"] : []) {
      const name = Array.isArray(entry) ? stringAt(entry[1]) : undefined;
      if (name) modelById.set(entry[0], name);
    }
    for (const row of db["c"]) {
      if (!Array.isArray(row) || row.length < 13) {
        malformedRows += 1;
        continue;
      }
      const [timestampMs, modelIdx, sessionIdx, ...rest] = row;
      const counts = rest.slice(0, 5);
      const rawSessionId = stringAt(sessionIdx)?.trim();
      const copyId = row[8];
      const keys = row[12];
      if (
        typeof timestampMs !== "number" || !(timestampMs > 0 && timestampMs <= MAX_DATE_MS) ||
        !rawSessionId || !counts.every(isCount) || typeof copyId !== "string" ||
        !Array.isArray(keys) || !keys.every((key) => typeof key === "string")
      ) {
        malformedRows += 1;
        continue;
      }
      const rowModel = stringAt(modelIdx) ?? "";
      const knownModel = modelById.get(row[9]);
      const rowModelQuality = qualityAt(row[10]);
      const model = (rowModelQuality === 4 ? rowModel : "") || knownModel || rowModel;
      rows.push({
        timestampMs,
        timestampQuality: qualityAt(row[11]),
        model: PLAIN_MODEL_ID_PATTERN.test(model) ? model : "unknown",
        modelQuality: rowModelQuality === 4 ? 4 : knownModel ? 3 : rowModelQuality,
        sessionId: opaqueAntigravitySessionId(rawSessionId),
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
        copyId,
        keys: keys.filter((key) => key.length > 0),
      });
    }
  }
  return { rows, malformedRows, malformedDatabases };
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

/** Merges two copies of one request the way T3 Code does. `first` was seen first. */
function mergeCopies(first: UsageRow, second: UsageRow): UsageRow {
  const modelSource = second.modelQuality > first.modelQuality ? second : first;
  const timeSource =
    second.timestampQuality > first.timestampQuality ||
    (second.timestampQuality === first.timestampQuality && second.timestampMs < first.timestampMs)
      ? second
      : first;
  return {
    ...first,
    timestampMs: timeSource.timestampMs,
    timestampQuality: timeSource.timestampQuality,
    model: modelSource.model,
    modelQuality: modelSource.modelQuality,
    tokens: maxTokens(first.tokens, second.tokens),
    keys: [...new Set([...first.keys, ...second.keys])],
  };
}

/** Merges rows of one session that share any request key. */
function mergeByRequestKey(rows: readonly UsageRow[]): UsageRow[] {
  const merged: (UsageRow | null)[] = [];
  const indexByKey = new Map<string, number>();
  for (const row of rows) {
    let current = row;
    for (const key of row.keys) {
      const index = indexByKey.get(key);
      const other = index === undefined ? null : merged[index];
      if (index === undefined || !other) continue;
      merged[index] = null;
      current = mergeCopies(other, current);
    }
    const index = merged.push(current) - 1;
    for (const key of current.keys) indexByKey.set(key, index);
  }
  return merged.filter((row): row is UsageRow => row !== null);
}

/**
 * Rows without request ids log one request as a step row plus generation
 * rows with equal counts. Within one session and one set of counts, each
 * distinct step or generation entry is one request, so equal-count requests
 * stay separate. A generation that spans steps logs one part per step plus a
 * part-0 sum, and the sum is dropped so its tokens count once.
 */
function mergeCopiesWithoutRequestIds(rows: readonly UsageRow[]): UsageRow[] {
  const parts = rows.map((row) => {
    const match = COPY_ID_PATTERN.exec(row.copyId);
    return match
      ? { row, kind: match[1]!, entry: match[2]!, part: Number(match[3]) }
      : { row, kind: "step", entry: row.copyId, part: 0 };
  });
  const multiPart = new Set(
    parts.filter((p) => p.kind === "generation" && p.part === 2).map((p) => p.entry),
  );

  const groups = new Map<string, { step: Map<string, UsageRow>; generation: Map<string, UsageRow> }>();
  for (const { row, kind, entry, part } of parts) {
    if (kind === "generation" && part === 0 && multiPart.has(entry)) continue;
    const countsKey = Object.values(row.tokens).join(",");
    let group = groups.get(countsKey);
    if (!group) {
      group = { step: new Map(), generation: new Map() };
      groups.set(countsKey, group);
    }
    const entries = kind === "generation" ? group.generation : group.step;
    const entryKey = kind === "generation" && multiPart.has(entry) ? `${entry}:${part}` : entry;
    const existing = entries.get(entryKey);
    entries.set(entryKey, existing ? mergeCopies(existing, row) : row);
  }

  const requests: UsageRow[] = [];
  const byTime = (a: UsageRow, b: UsageRow) => a.timestampMs - b.timestampMs;
  for (const { step, generation } of groups.values()) {
    const steps = [...step.values()].sort(byTime);
    const generations = [...generation.values()].sort(byTime);
    for (let i = 0; i < Math.max(steps.length, generations.length); i += 1) {
      const a = steps[i];
      const b = generations[i];
      requests.push(a && b ? mergeCopies(a, b) : (a ?? b)!);
    }
  }
  return requests;
}

export async function scanT3AntigravityCache(
  options: ProviderScanOptions,
): Promise<ProviderScanResult> {
  const warnings: string[] = [];
  const rowsBySession = new Map<string, UsageRow[]>();

  for (const file of await findVersionedFiles(options.roots, ANTIGRAVITY_CACHE_FILENAME_PATTERN)) {
    const fileName = path.basename(file.filePath);
    if (file.version !== SUPPORTED_VERSION) {
      warnings.push(`Skipped unsupported T3 Antigravity usage cache version ${file.version} in "${fileName}".`);
      continue;
    }
    let decoded: DecodedFile | null = null;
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
    if (decoded.malformedRows > 0 || decoded.malformedDatabases > 0) {
      warnings.push(
        `Skipped ${decoded.malformedRows} malformed row(s) and ${decoded.malformedDatabases} malformed database(s) in T3 Antigravity usage cache "${fileName}".`,
      );
    }
    for (const row of decoded.rows) {
      const sessionRows = rowsBySession.get(row.sessionId);
      if (sessionRows) sessionRows.push(row);
      else rowsBySession.set(row.sessionId, [row]);
    }
  }

  const sessions: NormalizedSessionRecord[] = [];
  for (const [sessionId, rawRows] of rowsBySession) {
    const sessionRows = [
      ...mergeByRequestKey(rawRows.filter((row) => row.keys.length > 0)),
      ...mergeCopiesWithoutRequestIds(rawRows.filter((row) => row.keys.length === 0)),
    ];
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
      usage: sessionRows.map((row) => ({
        atMs: row.timestampMs,
        estimatedTime: row.timestampQuality < REQUEST_TIMESTAMP_QUALITY,
        model: row.model,
        tokens: row.tokens,
      })),
      tokenDefinitionApplied: "anthropic-split",
      behavior: null,
    }));
  }

  const coverage: ProviderCoverage[] = sessions.length === 0 && warnings.length === 0 ? [] : [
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
