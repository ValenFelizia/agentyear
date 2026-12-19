import { randomBytes, randomUUID } from "node:crypto";
import { constants as fsConstants } from "node:fs";
import {
  access,
  lstat,
  mkdir,
  open,
  readdir,
  readFile,
  realpath,
  rename,
  stat,
  unlink,
} from "node:fs/promises";
import { isDeepStrictEqual } from "node:util";
import path from "node:path";
import {
  mergeSessionRecords,
  mergeDuplicateSession,
  sessionDedupeKey,
  shouldUpsertLedgerSession,
  type TaggedSessionRecord,
} from "../domain/dedupe.js";
import { isSessionAncestorId, withRunMetadata } from "../domain/sessionRuns.js";
import {
  PROVIDER_IDS,
  type BehavioralSignals,
  type NormalizedSessionRecord,
  type NormalizedTokens,
  type ProviderId,
  type RecordOrigin,
  type SessionRun,
  type SourceId,
  type TokenDefinition,
} from "../domain/types.js";
import { compareStrings, isRecord } from "../domain/parse.js";

const MONTHLY_LEDGER_FILE_PATTERN = /^\d{4}-\d{2}\.jsonl$/;
const MONTH_KEY_PATTERN = /^\d{4}-\d{2}$/;
export const SAFE_HOST_ID_PATTERN = /^[A-Za-z0-9._-]+$/;
const LOCK_TIMEOUT_MS = 5_000;
const LOCK_STALE_MS = 30_000;

const PROVIDER_ID_SET: ReadonlySet<string> = new Set(PROVIDER_IDS);
const SOURCE_ID_SET: ReadonlySet<string> = new Set<SourceId>([
  ...PROVIDER_IDS,
  "t3-cache",
]);

export interface ReadLedgerOptions {
  readonly year?: number | undefined;
}

export interface IncomingLedgerRecord {
  readonly origin: RecordOrigin;
  readonly record: NormalizedSessionRecord;
}

export interface UpsertLedgerResult {
  readonly added: number;
  readonly updated: number;
  readonly skipped: number;
  readonly filesWritten: number;
}

function isFiniteNonNegativeNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

function isNormalizedTokens(value: unknown): value is NormalizedTokens {
  if (!isRecord(value)) {
    return false;
  }
  return (
    isFiniteNonNegativeNumber(value["uncachedInputTokens"]) &&
    isFiniteNonNegativeNumber(value["cachedInputTokens"]) &&
    isFiniteNonNegativeNumber(value["cacheCreationTokens"]) &&
    isFiniteNonNegativeNumber(value["outputTokens"]) &&
    isFiniteNonNegativeNumber(value["reasoningTokens"])
  );
}

function isBehavioralSignals(value: unknown): value is BehavioralSignals {
  if (!isRecord(value)) {
    return false;
  }
  if (!isRecord(value["toolCalls"])) {
    return false;
  }
  for (const count of Object.values(value["toolCalls"])) {
    if (!isFiniteNonNegativeNumber(count)) {
      return false;
    }
  }
  const durationMs = value["durationMs"];
  if (
    durationMs !== null && durationMs !== undefined &&
    (typeof durationMs !== "number" || !Number.isFinite(durationMs) || durationMs < 0)
  ) {
    return false;
  }
  const messageCount = value["messageCount"];
  const peakLocalHour = value["peakLocalHour"];
  return (
    isFiniteNonNegativeNumber(messageCount) &&
    typeof peakLocalHour === "number" &&
    Number.isInteger(peakLocalHour) &&
    peakLocalHour >= 0 &&
    peakLocalHour <= 23
  );
}

const LOCAL_DAY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

function isDailyTokens(value: unknown): value is Readonly<Record<string, number>> {
  return isRecord(value) && Object.entries(value).every(([day, tokens]) =>
    LOCAL_DAY_PATTERN.test(day) && isFiniteNonNegativeNumber(tokens),
  );
}

function isTokenDefinition(value: unknown): value is TokenDefinition {
  return value === "anthropic-split" || value === "openai-inclusive";
}

function isOptionalNonNegativeInt(value: unknown): boolean {
  return value === undefined || (typeof value === "number" && Number.isInteger(value) && value >= 0);
}

function isSessionRun(value: unknown): value is SessionRun {
  if (!isRecord(value) || !Array.isArray(value.ancestorIds) || !value.ancestorIds.every(isSessionAncestorId)) {
    return false;
  }
  return (
    isOptionalActivitySpans(value.activitySpans) &&
    isOptionalActivitySpans(value.childActivitySpans) &&
    isOptionalNonNegativeInt(value.directChildRunCount)
  );
}

function isOptionalActivitySpans(activity: unknown): boolean {
  return activity === undefined || (Array.isArray(activity) && activity.every((span: unknown) =>
    Array.isArray(span) && span.length === 2 &&
    typeof span[0] === "number" && Number.isFinite(span[0]) &&
    typeof span[1] === "number" && Number.isFinite(span[1]) && span[0] <= span[1],
  ));
}

/**
 * On-disk shape. `behavior.durationMs` is the elapsed span from start to end.
 * Writes always include it because v0.1.x readers reject rows without it.
 * It is not active time (#4), so it never leaves this module.
 */
type LedgerRow = Omit<NormalizedSessionRecord, "behavior"> & {
  readonly behavior: (BehavioralSignals & { readonly durationMs?: number | null }) | null;
};

function toLedgerRow(record: NormalizedSessionRecord): LedgerRow {
  if (record.behavior === null) {
    return { ...record, behavior: null };
  }
  const elapsedMs = Date.parse(record.endedAtUtc) - Date.parse(record.startedAtUtc);
  return { ...record, behavior: { ...record.behavior, durationMs: elapsedMs > 0 ? elapsedMs : null } };
}

function fromLedgerRow(rawRow: LedgerRow): NormalizedSessionRecord {
  // Malformed daily detail only costs the row its days: the usage turns unattributed.
  const { dailyTokens, ...rest } = rawRow;
  const row: LedgerRow = isDailyTokens(dailyTokens) ? rawRow : rest;
  if (row.behavior === null) {
    return row;
  }
  const { durationMs: _elapsedMs, ...behavior } = row.behavior;
  return { ...row, behavior };
}

function isLedgerRow(
  value: unknown,
): value is LedgerRow {
  if (!isRecord(value)) {
    return false;
  }
  if (value["schemaVersion"] !== 1) {
    return false;
  }

  const hostId = value["hostId"];
  const hostTimeZone = value["hostTimeZone"];
  const provider = value["provider"];
  const source = value["source"];
  const sessionId = value["sessionId"];
  const workspaceHash = value["workspaceHash"];
  const startedAtUtc = value["startedAtUtc"];
  const endedAtUtc = value["endedAtUtc"];
  const activeDurationMs = value["activeDurationMs"];
  const localDay = value["localDay"];
  const primaryModel = value["primaryModel"];
  const models = value["models"];
  const totals = value["totals"];
  const tokenDefinitionApplied = value["tokenDefinitionApplied"];
  const costUsd = value["costUsd"];
  const cacheSavingsUsd = value["cacheSavingsUsd"];
  const pricingVersion = value["pricingVersion"];
  const behavior = value["behavior"];

  if (
    typeof hostId !== "string" ||
    hostId.length === 0 ||
    typeof hostTimeZone !== "string" ||
    typeof provider !== "string" ||
    !PROVIDER_ID_SET.has(provider) ||
    typeof source !== "string" ||
    !SOURCE_ID_SET.has(source) ||
    typeof sessionId !== "string" ||
    sessionId.length === 0 ||
    (value.run !== undefined && !isSessionRun(value.run)) ||
    (value.usageUnavailable !== undefined && value.usageUnavailable !== true) ||
    (workspaceHash !== null && typeof workspaceHash !== "string") ||
    typeof startedAtUtc !== "string" ||
    typeof endedAtUtc !== "string" ||
    (activeDurationMs !== undefined &&
      !isFiniteNonNegativeNumber(activeDurationMs)) ||
    typeof localDay !== "string" ||
    localDay.length === 0 ||
    typeof primaryModel !== "string" ||
    !isRecord(models) ||
    !isNormalizedTokens(totals) ||
    !isTokenDefinition(tokenDefinitionApplied) ||
    (costUsd !== null &&
      (typeof costUsd !== "number" || !Number.isFinite(costUsd))) ||
    (cacheSavingsUsd !== null &&
      (typeof cacheSavingsUsd !== "number" ||
        !Number.isFinite(cacheSavingsUsd))) ||
    typeof pricingVersion !== "string" ||
    (behavior !== null && !isBehavioralSignals(behavior))
  ) {
    return false;
  }

  for (const modelTokens of Object.values(models)) {
    if (!isNormalizedTokens(modelTokens)) {
      return false;
    }
  }

  return true;
}

/** Copies only the v1 record fields, so nothing else a scan attached can leave the machine. */
export function sanitizeRecordForLedger(
  record: NormalizedSessionRecord,
): NormalizedSessionRecord {
  const models: Record<string, NormalizedTokens> = {};
  for (const [modelName, tokens] of Object.entries(record.models)) {
    models[modelName] = {
      uncachedInputTokens: tokens.uncachedInputTokens,
      cachedInputTokens: tokens.cachedInputTokens,
      cacheCreationTokens: tokens.cacheCreationTokens,
      outputTokens: tokens.outputTokens,
      reasoningTokens: tokens.reasoningTokens,
    };
  }

  let behavior: BehavioralSignals | null = null;
  if (record.behavior !== null) {
    const toolCalls: Record<string, number> = {};
    for (const [toolName, count] of Object.entries(record.behavior.toolCalls)) {
      toolCalls[toolName] = count;
    }
    behavior = {
      toolCalls,
      messageCount: record.behavior.messageCount,
      peakLocalHour: record.behavior.peakLocalHour,
    };
  }

  return {
    schemaVersion: 1,
    hostId: record.hostId,
    hostTimeZone: record.hostTimeZone,
    provider: record.provider as ProviderId,
    source: record.source as SourceId,
    sessionId: record.sessionId,
    ...(record.run === undefined ? {} : {
      run: {
        ancestorIds: record.run.ancestorIds.filter(isSessionAncestorId),
        ...(record.run.activitySpans === undefined ? {} : {
          activitySpans: record.run.activitySpans.map(([start, end]) => [start, end]),
        }),
        ...(record.run.childActivitySpans === undefined ? {} : {
          childActivitySpans: record.run.childActivitySpans.map(([start, end]) => [start, end]),
        }),
        ...(record.run.directChildRunCount === undefined ? {} : {
          directChildRunCount: Math.max(0, Math.floor(record.run.directChildRunCount)),
        }),
      },
    }),
    ...(record.usageUnavailable === true ? { usageUnavailable: true } : {}),
    workspaceHash: record.workspaceHash,
    startedAtUtc: record.startedAtUtc,
    endedAtUtc: record.endedAtUtc,
    ...(record.activeDurationMs === undefined
      ? {}
      : { activeDurationMs: record.activeDurationMs }),
    localDay: record.localDay,
    ...(record.dailyTokens === undefined ? {} : { dailyTokens: { ...record.dailyTokens } }),
    primaryModel: record.primaryModel,
    models,
    totals: {
      uncachedInputTokens: record.totals.uncachedInputTokens,
      cachedInputTokens: record.totals.cachedInputTokens,
      cacheCreationTokens: record.totals.cacheCreationTokens,
      outputTokens: record.totals.outputTokens,
      reasoningTokens: record.totals.reasoningTokens,
    },
    tokenDefinitionApplied: record.tokenDefinitionApplied,
    costUsd: record.costUsd,
    cacheSavingsUsd: record.cacheSavingsUsd,
    pricingVersion: record.pricingVersion,
    behavior,
  };
}

/** Parses one v1 session record from untrusted JSON, or null when it does not match. */
export function parseSessionRecord(value: unknown): NormalizedSessionRecord | null {
  return isLedgerRow(value) ? sanitizeRecordForLedger(fromLedgerRow(value)) : null;
}

function compareIsoTimestamps(a: string, b: string): number {
  const aMs = Date.parse(a);
  const bMs = Date.parse(b);
  const aFinite = Number.isFinite(aMs);
  const bFinite = Number.isFinite(bMs);

  if (aFinite && bFinite) {
    return aMs - bMs;
  }
  if (aFinite !== bFinite) {
    return aFinite ? -1 : 1;
  }
  return compareStrings(a, b);
}

function compareSessionRecords(
  a: NormalizedSessionRecord,
  b: NormalizedSessionRecord,
): number {
  const startDiff = compareIsoTimestamps(a.startedAtUtc, b.startedAtUtc);
  if (startDiff !== 0) {
    return startDiff;
  }
  const providerDiff = compareStrings(a.provider, b.provider);
  if (providerDiff !== 0) {
    return providerDiff;
  }
  const sessionDiff = compareStrings(a.sessionId, b.sessionId);
  if (sessionDiff !== 0) {
    return sessionDiff;
  }
  return compareStrings(a.hostId, b.hostId);
}

function isSafeHostId(hostId: string): boolean {
  return (
    hostId.length > 0 &&
    hostId !== "." &&
    hostId !== ".." &&
    SAFE_HOST_ID_PATTERN.test(hostId)
  );
}

const PRIVATE_FILE_MODE = 0o600;
const PRIVATE_DIR_MODE = 0o700;

export interface AtomicWriteOptions {
  /**
   * agentyear's own state: always owner-only, tightening a wider existing
   * file. Otherwise an existing file keeps its permission bits and a new one
   * is owner-only.
   */
  readonly ownerOnly?: boolean;
}

export interface WriteTarget {
  /** The file to read and replace: the link's real target when `viaLink`. */
  readonly path: string;
  /** The configured path is itself a symbolic link. */
  readonly viaLink: boolean;
  /**
   * Canonical path of the file, with every link in it resolved, including a
   * linked parent folder. keep records it so a later run can tell when the
   * configured path has been repointed at another file.
   */
  readonly realPath: string;
}

/** Resolves the deepest existing ancestor, so a missing file still compares by its real folder. */
async function canonicalPath(filePath: string): Promise<string> {
  const missing: string[] = [];
  for (let current = path.resolve(filePath); ; ) {
    try {
      return path.join(await realpath(current), ...missing);
    } catch {
      const parent = path.dirname(current);
      if (parent === current) {
        return path.resolve(filePath);
      }
      missing.unshift(path.basename(current));
      current = parent;
    }
  }
}

function refuseLink(filePath: string, reason: string): Error {
  return new Error(
    `Refusing to edit "${filePath}": it is a symbolic link ${reason}. Fix the link, or apply the change to the file it manages by hand.`,
  );
}

/**
 * The file a write to `filePath` should edit. A symlink resolves to its target,
 * so a dotfiles-managed settings file stays a link. A dangling, looping, or
 * non-regular link is refused rather than replaced with a standalone copy.
 * Messages name only `filePath`, never the link's target.
 */
export async function resolveWriteTarget(filePath: string): Promise<WriteTarget> {
  try {
    if (!(await lstat(filePath)).isSymbolicLink()) {
      return { path: filePath, viaLink: false, realPath: await canonicalPath(filePath) };
    }
  } catch (error) {
    if (errorCode(error) === "ENOENT") {
      return { path: filePath, viaLink: false, realPath: await canonicalPath(filePath) };
    }
    throw error;
  }
  let target: string;
  try {
    target = await realpath(filePath);
  } catch (error) {
    const code = errorCode(error);
    throw refuseLink(
      filePath,
      code === "ELOOP"
        ? "that loops"
        : code === "ENOENT"
          ? "whose target is missing"
          : "whose target cannot be reached",
    );
  }
  let isFile: boolean;
  try {
    isFile = (await stat(target)).isFile();
  } catch {
    throw refuseLink(filePath, "whose target cannot be reached");
  }
  if (!isFile) {
    throw refuseLink(filePath, "to something other than a regular file");
  }
  return { path: target, viaLink: true, realPath: target };
}

/**
 * Refuses a linked target that the atomic rename cannot replace as-is: a
 * read-only folder (a Nix store link) would fail mid-run, and on POSIX a file
 * owned by another user would change owner.
 */
export async function assertReplaceableTarget(
  filePath: string,
  target: WriteTarget,
): Promise<void> {
  if (!target.viaLink) {
    return;
  }
  try {
    await access(path.dirname(target.path), fsConstants.W_OK);
  } catch {
    throw refuseLink(filePath, "whose target is in a folder agentyear cannot write");
  }
  const uid = process.platform === "win32" ? undefined : process.getuid?.();
  if (uid !== undefined) {
    let ownerUid: number;
    try {
      ownerUid = (await stat(target.path)).uid;
    } catch {
      throw refuseLink(filePath, "whose target cannot be reached");
    }
    if (ownerUid !== uid) {
      throw refuseLink(filePath, "whose target is owned by another user");
    }
  }
}

interface ExistingFile {
  readonly mode: number;
  readonly gid: number;
}

async function existingFile(filePath: string): Promise<ExistingFile | null> {
  try {
    const stats = await stat(filePath);
    // Special bits never carry over: sticky on a regular file fails on BSD/macOS.
    return { mode: stats.mode & 0o777, gid: stats.gid };
  } catch (error) {
    if (errorCode(error) === "ENOENT") {
      return null;
    }
    throw error;
  }
}

/** Filesystems without POSIX permissions (vfat, exFAT, some CIFS, FUSE, WSL DrvFS). */
const CHMOD_UNSUPPORTED = new Set(["ENOTSUP", "EOPNOTSUPP", "ENOSYS", "EPERM"]);

/** A link at `filePath` itself is replaced, not followed. */
export async function atomicWriteFile(
  filePath: string,
  content: string,
  options: AtomicWriteOptions = {},
): Promise<void> {
  await mkdir(path.dirname(filePath), { recursive: true, mode: PRIVATE_DIR_MODE });
  const existing = options.ownerOnly === true ? null : await existingFile(filePath);
  let mode = existing?.mode ?? PRIVATE_FILE_MODE;
  const rand = randomBytes(6).toString("hex");
  const tmpPath = `${filePath}.tmp-${process.pid}-${rand}`;
  let created = false;
  try {
    // Created at `mode & 0o600`, so the temp file is never wider than the
    // destination, even where the chmod below is rejected and skipped.
    const handle = await open(tmpPath, "wx", mode & PRIVATE_FILE_MODE);
    created = true;
    try {
      await handle.writeFile(content, "utf8");
      const written = await handle.stat();
      if (existing !== null && process.platform !== "win32" && written.gid !== existing.gid) {
        try {
          await handle.chown(-1, existing.gid);
        } catch {
          // The group changes, so neither its members nor former members
          // excluded only by the old group may gain access through it.
          mode &= ~0o077;
        }
      }
      // Set through the handle so the umask cannot change it.
      if ((written.mode & 0o777) !== mode) {
        try {
          await handle.chmod(mode);
        } catch (error) {
          if (!CHMOD_UNSUPPORTED.has(String(errorCode(error)))) {
            throw error;
          }
        }
      }
    } finally {
      await handle.close();
    }
    await rename(tmpPath, filePath);
  } catch (error) {
    if (created) {
      await unlink(tmpPath).catch(() => {});
    }
    throw error;
  }
}

export function errorCode(error: unknown): unknown {
  return typeof error === "object" && error !== null && "code" in error
    ? error.code
    : undefined;
}

interface ParsedMonthlyFile {
  readonly records: NormalizedSessionRecord[];
  /** Non-empty lines this version cannot interpret (corrupt or future schema), kept verbatim. */
  readonly preservedLines: string[];
}

function parseJsonlRecords(raw: string): ParsedMonthlyFile {
  const records: NormalizedSessionRecord[] = [];
  const preservedLines: string[] = [];
  const lines = raw.split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed.length === 0) {
      continue;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      preservedLines.push(line);
      continue;
    }
    if (isLedgerRow(parsed)) {
      records.push(fromLedgerRow(parsed));
    } else {
      preservedLines.push(line);
    }
  }
  return { records, preservedLines };
}

async function readMonthlyFile(filePath: string): Promise<ParsedMonthlyFile> {
  let raw: string;
  try {
    raw = await readFile(filePath, "utf8");
  } catch (error) {
    if (errorCode(error) === "ENOENT") {
      return { records: [], preservedLines: [] };
    }
    throw error;
  }
  return parseJsonlRecords(raw);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Cross-process advisory lock: exclusive-create `lockPath` holding a unique
 * owner token, retry with jittered backoff until the deadline, and break locks
 * whose holder died more than LOCK_STALE_MS ago. Release only unlinks the
 * lockfile while it still holds our token, so a holder whose lock was broken
 * never deletes the lock a newer holder now owns.
 */
export async function withFileLock<T>(
  lockPath: string,
  fn: () => Promise<T>,
): Promise<T> {
  const lockToken = `${process.pid}:${randomUUID()}`;
  const deadline = Date.now() + LOCK_TIMEOUT_MS;
  let delayMs = 10;
  for (;;) {
    let acquired = false;
    try {
      const handle = await open(lockPath, "wx", PRIVATE_FILE_MODE);
      try {
        await handle.writeFile(lockToken, "utf8");
      } catch (error) {
        await handle.close().catch(() => {});
        await unlink(lockPath).catch(() => {});
        throw error;
      }
      await handle.close();
      acquired = true;
    } catch (error) {
      const code = errorCode(error);
      // Windows reports EPERM while another process is deleting the lockfile.
      if (code !== "EEXIST" && code !== "EPERM") {
        throw error;
      }
    }
    if (acquired) {
      break;
    }

    let retryNow = false;
    try {
      const lockStat = await stat(lockPath);
      if (Date.now() - lockStat.mtimeMs > LOCK_STALE_MS) {
        const stalePath = `${lockPath}.stale-${process.pid}-${randomUUID()}`;
        try {
          await rename(lockPath, stalePath);
          await unlink(stalePath).catch(() => {});
          retryNow = true;
        } catch {
          // Another contender already renamed or removed the stale lock.
        }
      }
    } catch (error) {
      if (errorCode(error) === "ENOENT") {
        retryNow = true;
      }
    }

    if (Date.now() >= deadline) {
      throw new Error(
        "Timed out waiting for an agentyear lock; another agentyear process may be running.",
      );
    }
    if (!retryNow) {
      const remaining = deadline - Date.now();
      const waitMs = Math.min(remaining, delayMs + Math.random() * delayMs);
      if (waitMs > 0) {
        await sleep(waitMs);
      }
      if (Date.now() >= deadline) {
        throw new Error(
          "Timed out waiting for an agentyear lock; another agentyear process may be running.",
        );
      }
      delayMs = Math.min(delayMs * 2, 200);
    }
  }

  try {
    return await fn();
  } finally {
    const current = await readFile(lockPath, "utf8").catch(() => null);
    if (current === lockToken) {
      await unlink(lockPath).catch(() => {});
    }
  }
}

export function resolveAgentyearHome(
  env: NodeJS.ProcessEnv,
  homeDir: string,
): string {
  const override = env["AGENTYEAR_HOME"]?.trim();
  if (override && override.length > 0) {
    return override;
  }
  return path.join(homeDir, ".agentyear");
}

async function readHostId(hostIdPath: string): Promise<string | null> {
  try {
    const existing = (await readFile(hostIdPath, "utf8")).trim();
    return existing.length > 0 ? existing : null;
  } catch (error) {
    if (errorCode(error) === "ENOENT") {
      return null;
    }
    throw error;
  }
}

export async function getOrCreateHostId(agentyearHome: string): Promise<string> {
  const hostIdPath = path.join(agentyearHome, "host-id");
  const existing = await readHostId(hostIdPath);
  if (existing !== null) {
    return existing;
  }

  await mkdir(agentyearHome, { recursive: true, mode: PRIVATE_DIR_MODE });
  return withFileLock(`${hostIdPath}.lock`, async () => {
    // Another process may have published the id while we waited for the lock.
    const published = await readHostId(hostIdPath);
    if (published !== null) {
      return published;
    }
    // Missing or empty (left by a crash): publish a fresh id atomically.
    const hostId = randomUUID();
    await atomicWriteFile(hostIdPath, `${hostId}\n`, { ownerOnly: true });
    return hostId;
  });
}

export async function readLedgerSessions(
  agentyearHome: string,
  options?: ReadLedgerOptions,
): Promise<readonly NormalizedSessionRecord[]> {
  const ledgerV1Dir = path.join(agentyearHome, "ledger", "v1");
  let hostEntries;
  try {
    hostEntries = await readdir(ledgerV1Dir, { withFileTypes: true });
  } catch (error) {
    const isNotFound =
      typeof error === "object" &&
      error !== null &&
      "code" in error &&
      error.code === "ENOENT";
    if (isNotFound) {
      return [];
    }
    throw error;
  }

  const yearPrefix =
    options?.year !== undefined ? `${options.year}-` : undefined;
  const collected: NormalizedSessionRecord[] = [];

  for (const hostEntry of hostEntries) {
    if (!hostEntry.isDirectory()) {
      continue;
    }
    const hostDir = path.join(ledgerV1Dir, hostEntry.name);
    let monthEntries;
    try {
      monthEntries = await readdir(hostDir, { withFileTypes: true });
    } catch {
      continue;
    }

    for (const monthEntry of monthEntries) {
      if (!monthEntry.isFile()) {
        continue;
      }
      if (!MONTHLY_LEDGER_FILE_PATTERN.test(monthEntry.name)) {
        continue;
      }
      if (yearPrefix !== undefined && !monthEntry.name.startsWith(yearPrefix)) {
        continue;
      }

      const filePath = path.join(hostDir, monthEntry.name);
      try {
        const { records } = await readMonthlyFile(filePath);
        collected.push(...records);
      } catch {
        continue;
      }
    }
  }

  if (collected.length === 0) {
    return [];
  }

  return mergeSessionRecords([{ origin: "ledger", sessions: collected }]);
}

function sameUsage(a: NormalizedSessionRecord, b: NormalizedSessionRecord): boolean {
  return isDeepStrictEqual(a.totals, b.totals) && isDeepStrictEqual(a.models, b.models);
}

function preserveHistoricalPricing(
  existing: NormalizedSessionRecord,
  next: NormalizedSessionRecord,
): NormalizedSessionRecord {
  if (!sameUsage(existing, next)) {
    return next;
  }
  return {
    ...next,
    costUsd: existing.costUsd,
    cacheSavingsUsd: existing.cacheSavingsUsd,
    pricingVersion: existing.pricingVersion,
  };
}

export async function upsertLedgerSessions(
  agentyearHome: string,
  incoming: readonly IncomingLedgerRecord[],
): Promise<UpsertLedgerResult> {
  if (incoming.length === 0) {
    return { added: 0, updated: 0, skipped: 0, filesWritten: 0 };
  }

  const ledgerV1Dir = path.join(agentyearHome, "ledger", "v1");
  const resolvedLedgerV1 = path.resolve(ledgerV1Dir);
  const grouped = new Map<
    string,
    {
      readonly hostId: string;
      readonly monthKey: string;
      readonly items: IncomingLedgerRecord[];
    }
  >();

  for (const item of incoming) {
    const { hostId, localDay } = item.record;
    if (!isSafeHostId(hostId)) {
      throw new Error(`Invalid path-unsafe hostId for ledger: "${hostId}"`);
    }
    const monthKey = localDay.slice(0, 7);
    if (!MONTH_KEY_PATTERN.test(monthKey)) {
      throw new Error(
        `Invalid localDay "${localDay}" for ledger month key: expected YYYY-MM`,
      );
    }

    const groupKey = `${hostId}\0${monthKey}`;
    let group = grouped.get(groupKey);
    if (group === undefined) {
      group = { hostId, monthKey, items: [] };
      grouped.set(groupKey, group);
    }
    group.items.push(item);
  }

  let added = 0;
  let updated = 0;
  let skipped = 0;
  let filesWritten = 0;

  for (const group of grouped.values()) {
    const hostDir = path.join(ledgerV1Dir, group.hostId);
    const resolvedHostDir = path.resolve(hostDir);
    if (
      resolvedHostDir !== path.join(resolvedLedgerV1, group.hostId) ||
      !resolvedHostDir.startsWith(`${resolvedLedgerV1}${path.sep}`)
    ) {
      throw new Error(
        `Host ledger directory escapes ledger root: "${group.hostId}"`,
      );
    }

    const filePath = path.join(hostDir, `${group.monthKey}.jsonl`);
    await mkdir(hostDir, { recursive: true, mode: PRIVATE_DIR_MODE });

    await withFileLock(`${filePath}.lock`, async () => {
      const { records: existingRecords, preservedLines } =
        await readMonthlyFile(filePath);
      const recordMap = new Map<string, TaggedSessionRecord>();

      for (const record of existingRecords) {
        const key = sessionDedupeKey(record);
        const tagged: TaggedSessionRecord = { origin: "ledger", record };
        const prev = recordMap.get(key);
        recordMap.set(key, mergeDuplicateSession(prev, tagged));
      }

      let dirty = false;

      for (const item of group.items) {
        const sanitizedRecord = sanitizeRecordForLedger(item.record);
        const key = sessionDedupeKey(sanitizedRecord);
        const existing = recordMap.get(key);

        if (existing === undefined) {
          recordMap.set(key, { origin: "ledger", record: sanitizedRecord });
          added += 1;
          dirty = true;
          continue;
        }

        const candidate: TaggedSessionRecord = {
          origin: item.origin,
          record: sanitizedRecord,
        };
        let updatedRecord = shouldUpsertLedgerSession(existing, candidate)
          ? withRunMetadata(preserveHistoricalPricing(existing.record, sanitizedRecord), existing.record)
          : withRunMetadata(existing.record, sanitizedRecord);
        const activitySpans = sanitizedRecord.run?.activitySpans;
        if (activitySpans !== undefined && updatedRecord.run?.activitySpans === undefined &&
            sameUsage(existing.record, sanitizedRecord)) {
          updatedRecord = {
            ...updatedRecord,
            run: { ...updatedRecord.run, ancestorIds: updatedRecord.run?.ancestorIds ?? [], activitySpans },
          };
        }
        // A row written before daily detail existed picks it up; totals and costs stay.
        if (sanitizedRecord.dailyTokens !== undefined && updatedRecord.dailyTokens === undefined &&
            sameUsage(existing.record, sanitizedRecord)) {
          updatedRecord = { ...updatedRecord, dailyTokens: sanitizedRecord.dailyTokens };
        }
        if (updatedRecord !== existing.record) {
          recordMap.set(key, { origin: "ledger", record: updatedRecord });
          updated += 1;
          dirty = true;
        } else {
          skipped += 1;
        }
      }

      if (dirty) {
        const sorted = Array.from(
          recordMap.values(),
          (entry) => entry.record,
        ).sort(compareSessionRecords);
        const lines = [
          ...sorted.map((record) => JSON.stringify(toLedgerRow(record))),
          ...preservedLines,
        ];
        await atomicWriteFile(filePath, `${lines.join("\n")}\n`, { ownerOnly: true });
        filesWritten += 1;
      }
    });
  }

  return { added, updated, skipped, filesWritten };
}
