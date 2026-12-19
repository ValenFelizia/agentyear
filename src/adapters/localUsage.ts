import { createReadStream } from "node:fs";
import { readFile } from "node:fs/promises";
import { createInterface } from "node:readline";
import { maskRecordNames } from "../domain/privateNames.js";
import { isRecord, parseTimestampMs } from "../domain/parse.js";
import { isSessionAncestorId } from "../domain/sessionRuns.js";
import type { NormalizedSessionRecord, ProviderId, TokenDefinition } from "../domain/types.js";
import type { ProviderAdapter, ProviderScanOptions } from "./interface.js";
import { detectAdapterRoots } from "./locations.js";
import { buildSessionRecords, deriveProviderCoverage, isWithinWindow, recordHourHit, type UsageEntry } from "./shared.js";
import { loadSqliteOpener, openReadOnly, type SqliteDatabase } from "./sqlite.js";

export type DataRow = Record<string, unknown>;

export function text(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

export function count(value: unknown): number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : 0;
}

export function object(value: unknown): DataRow {
  return isRecord(value) ? value : {};
}

export function parseObject(value: string): DataRow {
  return object(JSON.parse(value));
}

export async function readObject(file: string): Promise<DataRow> {
  const contents = await readFile(file, "utf8");
  try {
    return parseObject(contents);
  } catch (error) {
    // Cursor can leave a preallocated meta.json full of NULs. The store is still usable.
    if (error instanceof SyntaxError) return {};
    throw error;
  }
}

export async function* readEvents(file: string, result: LocalScan): AsyncGenerator<DataRow> {
  const stream = createReadStream(file, { encoding: "utf8" });
  const lines = createInterface({ input: stream, crlfDelay: Infinity });
  try {
    for await (const line of lines) {
      if (!line.trim()) continue;
      try {
        yield parseObject(line);
      } catch {
        result.malformed++;
      }
    }
  } finally {
    lines.close();
    stream.destroy();
  }
}

export function timestamp(value: unknown): number | null {
  // SQLite CURRENT_TIMESTAMP strings are UTC but have no explicit offset.
  const normalized = typeof value === "string" && /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(?:\.\d+)?$/.test(value)
    ? value.replace(" ", "T") + "Z"
    : value;
  const ms = parseTimestampMs(normalized, "secondsOrMillisecondsLoose");
  return ms !== null && ms < 8.64e15 ? ms : null;
}

export function rows(db: SqliteDatabase, sql: string): DataRow[] {
  return db.prepare(sql).all().filter(isRecord);
}

export async function withDatabase<T>(file: string, read: (db: SqliteDatabase) => T): Promise<T> {
  const open = await loadSqliteOpener();
  if (open === null) throw new Error("No read-only SQLite support");
  const db = await openReadOnly(open, file);
  try {
    return read(db);
  } finally {
    db.close();
  }
}

export interface LocalSession {
  readonly id: string;
  readonly times: number[];
  readonly usage: UsageEntry[];
  readonly hourCounts: Record<number, number>;
  workspace: string | null;
  start: number | null;
  end: number | null;
  messages: number;
}

export function newSession(id: string): LocalSession {
  return { id, times: [], usage: [], hourCounts: {}, workspace: null, start: null, end: null, messages: 0 };
}

export function markActivity(session: LocalSession, at: number, options: ProviderScanOptions): void {
  session.times.push(at);
  session.messages++;
  recordHourHit(session.hourCounts, at, options.hostTimeZone);
}

export function sessionRecords(
  provider: ProviderId,
  options: ProviderScanOptions,
  session: LocalSession,
  definition: TokenDefinition = "anthropic-split",
  usageUnavailable = false,
): NormalizedSessionRecord[] {
  if (!isSessionAncestorId(session.id)) return [];
  let start = session.start;
  let end = session.end;
  for (const at of session.times) {
    start = start === null ? at : Math.min(start, at);
    end = end === null ? at : Math.max(end, at);
  }
  for (const { atMs } of session.usage) {
    if (atMs === null) continue;
    start = start === null ? atMs : Math.min(start, atMs);
    end = end === null ? atMs : Math.max(end, atMs);
  }
  start ??= end;
  end ??= start;
  if (start === null || end === null || !isWithinWindow(start, end, options.sinceUtcMs, options.untilUtcMs)) return [];
  const records = buildSessionRecords({
    hostId: options.hostId,
    hostTimeZone: options.hostTimeZone,
    provider,
    source: provider,
    sessionId: session.id,
    rawWorkspacePath: session.workspace,
    startedAtMs: start,
    endedAtMs: end,
    activityTimestampsMs: session.times,
    trackRun: usageUnavailable,
    usage: session.usage,
    tokenDefinitionApplied: definition,
    behavior: session.messages ? { messageCount: session.messages, hourCounts: session.hourCounts, toolCalls: {} } : null,
  });
  return records.map((record) => maskRecordNames(
    usageUnavailable ? { ...record, usageUnavailable: true } : record, false,
  ));
}

export interface LocalScan {
  readonly sessions: NormalizedSessionRecord[];
  skipped: number;
  malformed: number;
}

export function localAdapter(
  provider: ProviderId,
  readRoot: (root: string, options: ProviderScanOptions, result: LocalScan) => Promise<void>,
): ProviderAdapter {
  return {
    id: provider,
    providersCovered: [provider],
    detectRoots: (env, homeDir) => detectAdapterRoots(provider, env, homeDir),
    async scan(options) {
      const result: LocalScan = { sessions: [], skipped: 0, malformed: 0 };
      for (const root of options.roots) {
        try {
          await readRoot(root, options, result);
        } catch {
          result.skipped++;
        }
      }
      const warnings: string[] = [];
      if (result.skipped) warnings.push(`${provider}: could not read ${result.skipped} history source(s).`);
      if (result.malformed) warnings.push(`${provider}: skipped ${result.malformed} malformed record(s).`);
      return {
        sessions: result.sessions,
        coverage: [deriveProviderCoverage({
          provider, source: provider, sessions: result.sessions, partial: warnings.length > 0, partialReason: warnings.join(" ") || null,
        })],
        warnings,
      };
    },
  };
}

// These stores persist separate input buckets under the same names.
export function splitUsage(row: DataRow) {
  return {
    inputTokens: count(row.input_tokens),
    cachedInputTokens: count(row.cache_read_tokens),
    cacheCreationTokens: count(row.cache_write_tokens ?? row.cache_creation_tokens),
    outputTokens: count(row.output_tokens),
    reasoningTokens: count(row.reasoning_tokens),
  };
}
