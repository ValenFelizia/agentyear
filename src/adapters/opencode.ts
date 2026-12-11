import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { normalizeTokens } from "../domain/normalize.js";
import { groupSessionRuns, isSessionAncestorId } from "../domain/sessionRuns.js";
import { totalTokenCount } from "../domain/tokens.js";
import type {
  NormalizedSessionRecord,
  NormalizedTokens,
} from "../domain/types.js";
import type {
  ProviderAdapter,
  ProviderScanOptions,
  ProviderScanResult,
} from "./interface.js";
import { detectAdapterRoots } from "./locations.js";
import {
  buildSessionRecords,
  deriveProviderCoverage,
  isWithinWindow,
  pathExists,
  recordHourHit,
  walkFiles,
  withSessionAncestors,
  type UsageEntry,
} from "./shared.js";
import { isRecord, parseTimestampMs } from "../domain/parse.js";

interface SessionAccumulator {
  readonly sessionId: string;
  parentId: string | undefined;
  rawWorkspacePath: string | null;
  sessionTimestampMs: number | null;
  startedAtMs: number | null;
  endedAtMs: number | null;
  readonly activityTimestampsMs: number[];
  readonly usage: UsageEntry[];
  readonly toolCalls: Record<string, number>;
  messageCount: number;
  readonly hourCounts: Record<number, number>;
  hasTokens: boolean;
}

type JsonRecord = Record<string, unknown>;

function firstNonEmptyString(...values: readonly unknown[]): string | null {
  for (const value of values) {
    if (typeof value === "string") {
      const trimmed = value.trim();
      if (trimmed.length > 0) {
        return trimmed;
      }
    }
  }
  return null;
}

function sanitizeNonNegInt(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
    return 0;
  }
  return Math.floor(value);
}

function formatError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function getOrCreateAccumulator(
  map: Map<string, SessionAccumulator>,
  sessionId: string,
): SessionAccumulator {
  let acc = map.get(sessionId);
  if (acc === undefined) {
    acc = {
      sessionId,
      parentId: undefined,
      rawWorkspacePath: null,
      sessionTimestampMs: null,
      startedAtMs: null,
      endedAtMs: null,
      activityTimestampsMs: [],
      usage: [],
      toolCalls: {},
      messageCount: 0,
      hourCounts: {},
      hasTokens: false,
    };
    map.set(sessionId, acc);
  }
  return acc;
}

function collectOpenCodeRuns(
  collected: Map<string, SessionAccumulator>,
  incoming: ReadonlyMap<string, SessionAccumulator>,
): void {
  for (const [id, candidate] of incoming) {
    const existing = collected.get(id);
    if (existing === undefined) {
      collected.set(id, candidate);
    } else if (!existing.hasTokens && candidate.hasTokens) {
      candidate.parentId ??= existing.parentId;
      collected.set(id, candidate);
    } else {
      existing.parentId ??= candidate.parentId;
    }
  }
}

function recordTimestamp(acc: SessionAccumulator, tsMs: number | null): void {
  if (tsMs === null) {
    return;
  }
  acc.activityTimestampsMs.push(tsMs);
  if (acc.startedAtMs === null || tsMs < acc.startedAtMs) {
    acc.startedAtMs = tsMs;
  }
  if (acc.endedAtMs === null || tsMs > acc.endedAtMs) {
    acc.endedAtMs = tsMs;
  }
}

function extractModelId(data: JsonRecord): string {
  const directModelId = firstNonEmptyString(data["modelID"], data["modelId"]);
  if (directModelId !== null) {
    return directModelId;
  }

  const rawModel = data["model"];
  if (typeof rawModel === "string") {
    const trimmed = rawModel.trim();
    if (trimmed.length > 0) {
      return trimmed;
    }
  } else if (isRecord(rawModel)) {
    const nested = firstNonEmptyString(
      rawModel["id"],
      rawModel["modelID"],
      rawModel["modelId"],
      rawModel["name"],
    );
    if (nested !== null) {
      return nested;
    }
  }

  return "unknown";
}

function extractNormalizedTokens(data: JsonRecord): NormalizedTokens | null {
  const rawTokens = data["tokens"];
  if (!isRecord(rawTokens)) {
    return null;
  }

  const cache = isRecord(rawTokens["cache"]) ? rawTokens["cache"] : null;
  const rawOutput = sanitizeNonNegInt(rawTokens["output"]);
  const rawReasoning = sanitizeNonNegInt(rawTokens["reasoning"]);

  // OpenCode reports `reasoning` separately from `output`.
  // Roll `reasoning` into `outputTokens` so `reasoningTokens` remains a subset of `outputTokens`.
  const normalized = normalizeTokens(
    {
      inputTokens: sanitizeNonNegInt(rawTokens["input"]),
      cachedInputTokens: sanitizeNonNegInt(cache?.["read"]),
      cacheCreationTokens: sanitizeNonNegInt(cache?.["write"]),
      outputTokens: rawOutput + rawReasoning,
      reasoningTokens: rawReasoning,
    },
    "anthropic-split",
  );

  return totalTokenCount(normalized) > 0 ? normalized : null;
}

function applyMessageData(
  acc: SessionAccumulator,
  data: JsonRecord,
  rowCreatedMs: number | null,
  rowUpdatedMs: number | null,
  hostTimeZone: string,
): void {
  const timeObj = isRecord(data["time"]) ? data["time"] : null;
  const createdMs = parseTimestampMs(timeObj?.["created"], "secondsOrMillisecondsLoose") ?? rowCreatedMs;
  const messageCompletedMs =
    parseTimestampMs(timeObj?.["completed"], "secondsOrMillisecondsLoose") ??
    parseTimestampMs(timeObj?.["updated"], "secondsOrMillisecondsLoose");
  const completedMs = messageCompletedMs ?? rowUpdatedMs;

  recordTimestamp(acc, createdMs);
  recordTimestamp(acc, completedMs);

  const hitMs = createdMs ?? completedMs;
  if (hitMs !== null) {
    recordHourHit(acc.hourCounts, hitMs, hostTimeZone);
  }

  acc.messageCount += 1;

  const tokens = extractNormalizedTokens(data);
  if (tokens !== null) {
    // The row's write time can be much later than the request, so it dates no day.
    const estimatedTime = createdMs === null && messageCompletedMs === null;
    acc.usage.push({ atMs: hitMs, estimatedTime, model: extractModelId(data), tokens });
    acc.hasTokens = true;
  }
}

function applyToolPartData(
  acc: SessionAccumulator,
  data: JsonRecord,
  partTypeColumn: string | null,
): void {
  const effectiveType = firstNonEmptyString(partTypeColumn, data["type"]);
  if (effectiveType !== "tool") {
    return;
  }

  const toolName = firstNonEmptyString(data["tool"], data["name"]);
  if (toolName !== null) {
    acc.toolCalls[toolName] = (acc.toolCalls[toolName] ?? 0) + 1;
  }
}

interface SqliteStatement {
  all(): unknown[];
}

interface SqliteDatabase {
  prepare(sql: string): SqliteStatement;
  close(): void;
}

type SqliteOpener = (location: string) => SqliteDatabase;

let sqliteOpenerPromise: Promise<SqliteOpener | null> | null = null;

// Resolve a read-only SQLite opener lazily so the CLI still loads on runtimes
// without `node:sqlite` (Bun ships `bun:sqlite` instead).
function loadSqliteOpener(): Promise<SqliteOpener | null> {
  sqliteOpenerPromise ??= (async (): Promise<SqliteOpener | null> => {
    try {
      const { DatabaseSync } = await import("node:sqlite");
      return (location) => new DatabaseSync(location, { readOnly: true });
    } catch {
      // Fall through to Bun.
    }
    try {
      const bunSqliteSpecifier = "bun:sqlite";
      const mod = (await import(bunSqliteSpecifier)) as {
        Database: new (location: string, flags: number) => SqliteDatabase;
      };
      // bun:sqlite reads URIs only with SQLITE_OPEN_URI, so pass the flags SQLite defines.
      const SQLITE_OPEN_READONLY = 0x01;
      const SQLITE_OPEN_URI = 0x40;
      return (location) => new mod.Database(location, SQLITE_OPEN_READONLY | SQLITE_OPEN_URI);
    } catch {
      return null;
    }
  })();
  return sqliteOpenerPromise;
}

/**
 * Without a `-wal` or `-journal` file no write is pending, and opening the
 * database `immutable` keeps SQLite from creating `-wal` and `-shm` files that
 * a read-only connection can never remove. If OpenCode starts writing during
 * that read, only a checkpoint changes the main file, so a torn read is rare
 * and surfaces as a read warning. While OpenCode runs, its `-wal` file holds
 * recent writes, so the database opens normally. Node before 22.15 and UNC
 * paths reject the URI, and they also open normally.
 */
async function openReadOnly(openSqlite: SqliteOpener, dbPath: string): Promise<SqliteDatabase> {
  const pending = (await pathExists(`${dbPath}-wal`)) || (await pathExists(`${dbPath}-journal`));
  if (!pending) {
    try {
      return openSqlite(`${pathToFileURL(dbPath).href}?immutable=1`);
    } catch {
      // Fall through to a plain read-only open.
    }
  }
  return openSqlite(dbPath);
}

function listTableColumns(db: SqliteDatabase, tableName: string): Set<string> {
  const rows = db.prepare(`PRAGMA table_info(${tableName})`).all() as ReadonlyArray<
    Record<string, unknown>
  >;
  const cols = new Set<string>();
  for (const row of rows) {
    const name = row["name"];
    if (typeof name === "string") {
      cols.add(name);
    }
  }
  return cols;
}

function parseJsonString(
  raw: unknown,
  contextLabel: string,
  warnings: string[],
): JsonRecord | null {
  if (typeof raw !== "string" || raw.trim().length === 0) {
    return null;
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!isRecord(parsed)) {
      warnings.push(`Skipping non-object JSON in ${contextLabel}.`);
      return null;
    }
    return parsed;
  } catch {
    // JSON.parse messages can quote raw file content, so never forward them.
    warnings.push(`Skipping corrupt JSON in ${contextLabel}.`);
    return null;
  }
}

function readSqliteSchema(
  db: SqliteDatabase,
  schema: {
    readonly label: string;
    readonly sessionTable: string;
    readonly messageTable: string;
    readonly partTable: string;
  },
  tables: ReadonlySet<string>,
  hostTimeZone: string,
  warnings: string[],
): Map<string, SessionAccumulator> {
  const accumulators = new Map<string, SessionAccumulator>();

  if (tables.has(schema.sessionTable)) {
    const sessionCols = listTableColumns(db, schema.sessionTable);
    const selectParts = ["id"];
    selectParts.push(sessionCols.has("parent_id") ? "parent_id" : "NULL AS parent_id");
    selectParts.push(
      sessionCols.has("directory") ? "directory" : "NULL AS directory",
    );
    selectParts.push(sessionCols.has("path") ? "path" : "NULL AS path");
    selectParts.push(
      sessionCols.has("time_created") ? "time_created" : "NULL AS time_created",
    );
    selectParts.push(
      sessionCols.has("time_updated") ? "time_updated" : "NULL AS time_updated",
    );

    const sessionRows = db
      .prepare(`SELECT ${selectParts.join(", ")} FROM ${schema.sessionTable}`)
      .all() as ReadonlyArray<Record<string, unknown>>;

    for (const row of sessionRows) {
      const sessionId = firstNonEmptyString(row["id"]);
      if (sessionId === null) {
        continue;
      }
      const acc = getOrCreateAccumulator(accumulators, sessionId);
      if (isSessionAncestorId(row.parent_id)) acc.parentId = row.parent_id;
      const workspacePath = firstNonEmptyString(row["directory"], row["path"]);
      if (workspacePath !== null) {
        acc.rawWorkspacePath = workspacePath;
      }
      acc.sessionTimestampMs =
        parseTimestampMs(row["time_created"], "secondsOrMillisecondsLoose") ??
        parseTimestampMs(row["time_updated"], "secondsOrMillisecondsLoose");
    }
  }

  if (!tables.has(schema.messageTable)) {
    return accumulators;
  }
  const msgCols = listTableColumns(db, schema.messageTable);
  const msgSelectParts = [
    msgCols.has("session_id") ? "session_id" : "NULL AS session_id",
    msgCols.has("time_created") ? "time_created" : "NULL AS time_created",
    msgCols.has("time_updated") ? "time_updated" : "NULL AS time_updated",
    msgCols.has("data") ? "data" : "NULL AS data",
  ];

  const messageRows = db
    .prepare(`SELECT ${msgSelectParts.join(", ")} FROM ${schema.messageTable}`)
    .all() as ReadonlyArray<Record<string, unknown>>;

  for (const row of messageRows) {
    const sessionId = firstNonEmptyString(row["session_id"]);
    if (sessionId === null) {
      continue;
    }
    const data = parseJsonString(
      row["data"],
      `OpenCode ${schema.label} ${schema.messageTable} (${sessionId})`,
      warnings,
    );
    if (data === null) {
      continue;
    }
    const acc = getOrCreateAccumulator(accumulators, sessionId);
    applyMessageData(
      acc,
      data,
      parseTimestampMs(row["time_created"], "secondsOrMillisecondsLoose"),
      parseTimestampMs(row["time_updated"], "secondsOrMillisecondsLoose"),
      hostTimeZone,
    );
  }

  if (tables.has(schema.partTable)) {
    const partCols = listTableColumns(db, schema.partTable);
    const partSelectParts = [
      partCols.has("session_id") ? "session_id" : "NULL AS session_id",
      partCols.has("type") ? "type" : "NULL AS type",
      partCols.has("data") ? "data" : "NULL AS data",
    ];

    const partRows = db
      .prepare(`SELECT ${partSelectParts.join(", ")} FROM ${schema.partTable}`)
      .all() as ReadonlyArray<Record<string, unknown>>;

    for (const row of partRows) {
      const sessionId = firstNonEmptyString(row["session_id"]);
      if (sessionId === null) {
        continue;
      }
      const partTypeCol = firstNonEmptyString(row["type"]);
      if (partTypeCol !== null && partTypeCol !== "tool") {
        continue;
      }
      const data = parseJsonString(
        row["data"],
        `OpenCode ${schema.label} ${schema.partTable} (${sessionId})`,
        warnings,
      );
      if (data === null) {
        continue;
      }
      const acc = accumulators.get(sessionId);
      if (acc !== undefined) {
        applyToolPartData(acc, data, partTypeCol);
      }
    }
  }

  return accumulators;
}

async function scanSqliteDatabase(
  dbPath: string,
  hostTimeZone: string,
  collected: Map<string, SessionAccumulator>,
  warnings: string[],
): Promise<void> {
  const openSqlite = await loadSqliteOpener();
  if (openSqlite === null) {
    warnings.push(
      `Skipping OpenCode SQLite database (${path.basename(dbPath)}): no SQLite driver available in this runtime.`,
    );
    return;
  }

  let db: SqliteDatabase | null = null;
  try {
    db = await openReadOnly(openSqlite, dbPath);
    try {
      db.prepare("PRAGMA busy_timeout = 2000").all();
    } catch {
      // Best effort: older drivers may reject PRAGMA via prepare().
    }
    const tableRows = db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
      .all() as ReadonlyArray<Record<string, unknown>>;

    const tables = new Set<string>();
    for (const row of tableRows) {
      if (typeof row["name"] === "string") {
        tables.add(row["name"]);
      }
    }

    // Prefer v2 over v1 when the same session exists in both (migrated DBs),
    // while still capturing v1-only sessions.
    const v2Sessions = readSqliteSchema(
      db,
      {
        label: "v2",
        sessionTable: "session_v2",
        messageTable: "session_message",
        partTable: "session_part",
      },
      tables,
      hostTimeZone,
      warnings,
    );

    collectOpenCodeRuns(collected, v2Sessions);

    const v1Sessions = readSqliteSchema(
      db,
      {
        label: "v1",
        sessionTable: "session",
        messageTable: "message",
        partTable: "part",
      },
      tables,
      hostTimeZone,
      warnings,
    );

    collectOpenCodeRuns(collected, v1Sessions);
  } catch (error) {
    warnings.push(
      `Failed to read OpenCode SQLite database (${path.basename(dbPath)}): ${formatError(error)}`,
    );
  } finally {
    try {
      db?.close();
    } catch {
      // Ignore close errors on failed/already-closed database handles.
    }
  }
}

async function scanLegacyStorage(
  storageDir: string,
  hostTimeZone: string,
  collected: Map<string, SessionAccumulator>,
  warnings: string[],
): Promise<void> {
  if (!(await pathExists(storageDir))) {
    return;
  }

  const categories = ["session", "message", "part"] as const;
  const legacyAccumulators = new Map<string, SessionAccumulator>();
  const messageToSession = new Map<string, string>();
  const pendingParts: Array<{
    readonly fileName: string;
    readonly data: JsonRecord;
    readonly fallbackParent: string;
  }> = [];

  for (const category of categories) {
    const categoryDir = path.join(storageDir, category);
    if (!(await pathExists(categoryDir))) {
      continue;
    }

    const jsonFiles = await walkFiles(categoryDir, (_filePath, fileName) =>
      fileName.endsWith(".json"),
    );

    for (const filePath of jsonFiles) {
      let rawContent: string;
      try {
        rawContent = await readFile(filePath, "utf8");
      } catch (error) {
        warnings.push(
          `Failed to read OpenCode legacy file (${path.basename(filePath)}): ${formatError(error)}`,
        );
        continue;
      }

      const parsed = parseJsonString(
        rawContent,
        `OpenCode legacy JSON (${path.basename(filePath)})`,
        warnings,
      );
      if (parsed === null) {
        continue;
      }

      if (category === "session") {
        const sessionId =
          firstNonEmptyString(parsed["id"]) ?? path.basename(filePath, ".json");
        if (sessionId.length === 0) {
          continue;
        }
        const acc = getOrCreateAccumulator(legacyAccumulators, sessionId);
        if (isSessionAncestorId(parsed.parentID)) acc.parentId = parsed.parentID;
        const workspacePath = firstNonEmptyString(
          parsed["directory"],
          parsed["path"],
        );
        if (workspacePath !== null) {
          acc.rawWorkspacePath = workspacePath;
        }
        const timeObj = isRecord(parsed["time"]) ? parsed["time"] : null;
        acc.sessionTimestampMs =
          parseTimestampMs(timeObj?.["created"], "secondsOrMillisecondsLoose") ??
          parseTimestampMs(timeObj?.["updated"], "secondsOrMillisecondsLoose");
      } else if (category === "message") {
        const parentDirName = path.basename(path.dirname(filePath));
        const sessionId = firstNonEmptyString(
          parsed["sessionID"],
          parsed["sessionId"],
          parsed["session_id"],
          parentDirName !== "message" ? parentDirName : null,
        );
        if (sessionId === null) {
          continue;
        }
        const messageId =
          firstNonEmptyString(parsed["id"]) ?? path.basename(filePath, ".json");
        if (messageId.length > 0) {
          messageToSession.set(messageId, sessionId);
        }
        const acc = getOrCreateAccumulator(legacyAccumulators, sessionId);
        applyMessageData(acc, parsed, null, null, hostTimeZone);
      } else {
        pendingParts.push({
          fileName: path.basename(filePath),
          data: parsed,
          fallbackParent: path.basename(path.dirname(filePath)),
        });
      }
    }
  }

  for (const part of pendingParts) {
    const messageId = firstNonEmptyString(
      part.data["messageID"],
      part.data["messageId"],
      part.data["message_id"],
      part.fallbackParent !== "part" ? part.fallbackParent : null,
    );
    const sessionId = firstNonEmptyString(
      part.data["sessionID"],
      part.data["sessionId"],
      part.data["session_id"],
      messageId !== null ? messageToSession.get(messageId) : null,
    );
    if (sessionId === null) {
      continue;
    }
    const acc = legacyAccumulators.get(sessionId);
    if (acc !== undefined) {
      applyToolPartData(acc, part.data, null);
    }
  }

  collectOpenCodeRuns(collected, legacyAccumulators);
}

export const opencodeAdapter: ProviderAdapter = {
  id: "opencode",
  providersCovered: ["opencode"],

  detectRoots(
    env: NodeJS.ProcessEnv,
    homeDir: string,
  ): Promise<readonly string[]> {
    return detectAdapterRoots("opencode", env, homeDir);
  },

  async scan(options: ProviderScanOptions): Promise<ProviderScanResult> {
    const warnings: string[] = [];
    const collected = new Map<string, SessionAccumulator>();

    for (const root of options.roots) {
      let rootStat;
      try {
        rootStat = await stat(root);
      } catch {
        continue;
      }

      if (rootStat.isFile()) {
        await scanSqliteDatabase(root, options.hostTimeZone, collected, warnings);
        continue;
      }

      if (!rootStat.isDirectory()) {
        continue;
      }

      const dbPath = path.join(root, "opencode.db");
      if (await pathExists(dbPath)) {
        await scanSqliteDatabase(dbPath, options.hostTimeZone, collected, warnings);
      }

      const storageDir = path.join(root, "storage");
      await scanLegacyStorage(
        storageDir,
        options.hostTimeZone,
        collected,
        warnings,
      );
    }

    const records: NormalizedSessionRecord[] = [];
    const parents = new Map<string, string>();
    for (const acc of collected.values()) {
      if (acc.parentId !== undefined) parents.set(acc.sessionId, acc.parentId);
      const startedAtMs = acc.startedAtMs ?? acc.sessionTimestampMs;
      if (startedAtMs === null) {
        continue;
      }
      const endedAtMs = acc.endedAtMs ?? startedAtMs;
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

      records.push(...buildSessionRecords({
        hostId: options.hostId,
        hostTimeZone: options.hostTimeZone,
        provider: "opencode",
        source: "opencode",
        sessionId: acc.sessionId,
        rawWorkspacePath: acc.rawWorkspacePath,
        startedAtMs,
        endedAtMs,
        activityTimestampsMs: acc.activityTimestampsMs,
        trackRun: true,
        usage: acc.usage,
        tokenDefinitionApplied: "anthropic-split",
        behavior: {
          toolCalls: acc.toolCalls,
          messageCount: acc.messageCount,
          hourCounts: acc.hourCounts,
        },
      }));
    }

    const sessionRuns = withSessionAncestors(records, parents);
    const sessions = groupSessionRuns(sessionRuns).sort((a, b) =>
      a.startedAtUtc !== b.startedAtUtc
        ? a.startedAtUtc < b.startedAtUtc
          ? -1
          : 1
        : a.sessionId < b.sessionId
          ? -1
          : a.sessionId > b.sessionId
            ? 1
            : 0,
    );

    return {
      sessions,
      sessionRuns,
      coverage: [
        deriveProviderCoverage({
          provider: "opencode",
          source: "opencode",
          sessions,
          ...(warnings.length > 0
            ? { partial: true, partialReason: "Skipped unreadable OpenCode data" }
            : {}),
        }),
      ],
      warnings,
    };
  },
};
