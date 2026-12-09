import { readdir, stat } from "node:fs/promises";
import path from "node:path";
import {
  formatLocalDay,
  getLocalHour,
  hashWorkspacePath,
} from "../domain/normalize.js";
import {
  activitySpansFromTimestamps,
  findAncestorIds,
  isSessionAncestorId,
  pickPrimaryModel,
  sumActivitySpans,
  yearPieceSessionId,
} from "../domain/sessionRuns.js";
import { dailyTokensByLocalDay, EMPTY_TOKENS, sumTokens, totalTokenCount } from "../domain/tokens.js";
import type {
  BehavioralSignals,
  NormalizedSessionRecord,
  NormalizedTokens,
  ProviderCoverage,
  ProviderId,
  SourceId,
  TokenDefinition,
} from "../domain/types.js";
import { priceSessionModels } from "../pricing/pricing.js";

export async function pathExists(targetPath: string): Promise<boolean> {
  try {
    await stat(targetPath);
    return true;
  } catch {
    return false;
  }
}

export interface VersionedFile {
  readonly root: string;
  readonly version: number;
  readonly name: string;
  readonly filePath: string;
}

function parseFileVersion(fileName: string, pattern: RegExp): number | null {
  const match = pattern.exec(fileName);
  if (!match?.[1]) {
    return null;
  }
  const version = Number.parseInt(match[1], 10);
  return Number.isSafeInteger(version) ? version : null;
}

/**
 * Lists files whose name matches `pattern` (capture group 1 is the version)
 * directly inside each root, or a root that is itself such a file. Each
 * resolved path appears once, in root order.
 */
export async function findVersionedFiles(
  roots: readonly string[],
  pattern: RegExp,
): Promise<readonly VersionedFile[]> {
  const found: VersionedFile[] = [];
  const seen = new Set<string>();

  const add = (root: string, filePath: string, version: number): void => {
    const resolved = path.resolve(filePath);
    if (!seen.has(resolved)) {
      seen.add(resolved);
      found.push({ root, version, name: path.basename(filePath), filePath });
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
      const version = parseFileVersion(path.basename(root), pattern);
      if (version !== null) {
        add(root, root, version);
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
      const version = parseFileVersion(entry.name, pattern);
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
      if (isFile) {
        add(root, fullPath, version);
      }
    }
  }

  return found;
}

export async function walkFiles(
  root: string,
  predicate: (filePath: string, fileName: string) => boolean,
): Promise<readonly string[]> {
  const results: string[] = [];

  async function visit(currentDir: string): Promise<void> {
    let entries;
    try {
      entries = await readdir(currentDir, { withFileTypes: true });
    } catch {
      return;
    }

    for (const entry of entries) {
      const fullPath = path.join(currentDir, entry.name);
      if (entry.isDirectory()) {
        await visit(fullPath);
      } else if (entry.isFile() && predicate(fullPath, entry.name)) {
        results.push(fullPath);
      }
    }
  }

  let rootStat;
  try {
    rootStat = await stat(root);
  } catch {
    return results;
  }

  if (rootStat.isFile()) {
    if (predicate(root, path.basename(root))) {
      results.push(root);
    }
    return results;
  }

  if (rootStat.isDirectory()) {
    await visit(root);
  }

  results.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  return results;
}

export interface UsageEntry {
  /** When the tokens were used; null attributes them to the session start. */
  readonly atMs: number | null;
  /**
   * True when `atMs` is a fallback (conversation, scan or row-write time) rather
   * than the moment of the request: it still places the usage in a year, but the
   * usage counts toward no day.
   */
  readonly estimatedTime?: boolean;
  readonly model: string;
  readonly tokens: NormalizedTokens;
  /** Set only by providers that report cost, null when this entry reported none. */
  readonly reportedCostUsd?: number | null;
}

export interface SessionBuildInput {
  readonly hostId: string;
  readonly hostTimeZone: string;
  readonly provider: ProviderId;
  readonly source: SourceId;
  readonly sessionId: string;
  readonly rawWorkspacePath: string | null | undefined;
  readonly startedAtMs: number;
  readonly endedAtMs: number;
  readonly activityTimestampsMs: readonly number[];
  readonly trackRun?: boolean;
  readonly usage: readonly UsageEntry[];
  readonly tokenDefinitionApplied: TokenDefinition;
  readonly behavior:
    | {
        readonly toolCalls: Readonly<Record<string, number>>;
        readonly messageCount: number;
        readonly hourCounts: Readonly<Record<number, number>>;
      }
    | null;
}

export function computeActiveDurationMs(
  timestampsMs: readonly number[],
): number | undefined {
  return timestampsMs.length < 2 ? undefined : sumActivitySpans(activitySpansFromTimestamps(timestampsMs));
}

export function withSessionAncestors(
  records: readonly NormalizedSessionRecord[],
  parents: ReadonlyMap<string, string>,
): NormalizedSessionRecord[] {
  return records.map((record) => {
    const splitFrom = record.run?.ancestorIds[0];
    const ancestorIds = splitFrom === undefined
      ? findAncestorIds(record.sessionId, parents)
      : [splitFrom, ...findAncestorIds(splitFrom, parents)];
    return { ...record, run: { ...record.run, ancestorIds } };
  });
}

function pickPeakLocalHour(
  hourCounts: Readonly<Record<number, number>>,
  fallbackMs: number,
  hostTimeZone: string,
): number {
  let bestHour = -1;
  let bestWeight = -1;

  for (const [rawHour, weight] of Object.entries(hourCounts)) {
    const hour = Number(rawHour);
    if (
      Number.isInteger(hour) &&
      hour >= 0 &&
      hour <= 23 &&
      (weight > bestWeight || (weight === bestWeight && hour < bestHour))
    ) {
      bestWeight = weight;
      bestHour = hour;
    }
  }

  if (bestHour >= 0) {
    return bestHour;
  }

  return getLocalHour(new Date(fallbackMs), hostTimeZone);
}

type RecordInput = Omit<SessionBuildInput, "usage"> & {
  readonly models: Readonly<Record<string, NormalizedTokens>>;
  readonly reportedCostUsd?: number | null;
  readonly dailyTokens: Readonly<Record<string, number>> | undefined;
};

function summarizeUsage(
  usage: readonly UsageEntry[],
  hostTimeZone: string,
): Pick<RecordInput, "models" | "reportedCostUsd" | "dailyTokens"> {
  const models: Record<string, NormalizedTokens> = {};
  let reportedCostUsd: number | null | undefined;
  for (const entry of usage) {
    const existing = models[entry.model];
    models[entry.model] = existing ? sumTokens(existing, entry.tokens) : entry.tokens;
    if (typeof entry.reportedCostUsd === "number") {
      reportedCostUsd = (reportedCostUsd ?? 0) + entry.reportedCostUsd;
    } else if (entry.reportedCostUsd === null) {
      reportedCostUsd ??= null;
    }
  }
  // Dated from the same entries that build `models`, so it can never count usage twice.
  const dailyTokens = dailyTokensByLocalDay(usage, hostTimeZone);
  return reportedCostUsd === undefined ? { models, dailyTokens } : { models, reportedCostUsd, dailyTokens };
}

function isCountedUsage(entry: UsageEntry): boolean {
  return totalTokenCount(entry.tokens) > 0 || (entry.reportedCostUsd ?? 0) > 0;
}

/**
 * Builds one record per local calendar year that has usage, so a session
 * resumed after New Year counts each turn in the year it happened. The earliest
 * year with usage keeps the session ID and its behavior. Later years get
 * `yearPieceSessionId` IDs and, when the ID is ledger-safe, the original session
 * as their first ancestor, so recaps group them with the session's subagent runs.
 * Activity in a year without usage joins the nearest earlier piece.
 */
export function buildSessionRecords(input: SessionBuildInput): NormalizedSessionRecord[] {
  const startMs = Math.min(input.startedAtMs, input.endedAtMs);
  const endMs = Math.max(input.startedAtMs, input.endedAtMs);
  const sessionId = input.sessionId.trim();
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || sessionId.length === 0) {
    return [];
  }

  const localYear = (ms: number) => formatLocalDay(new Date(ms), input.hostTimeZone).slice(0, 4);
  const startYear = localYear(startMs);
  const yearOf = (ms: number | null) => {
    if (ms === null || !Number.isFinite(ms)) return startYear;
    const year = localYear(ms);
    return year > startYear ? year : startYear;
  };
  const usageYears = [...new Set(input.usage.filter(isCountedUsage).map((entry) => yearOf(entry.atMs)))].sort();
  const firstYear = usageYears[0];
  const lastYear = usageYears.at(-1);
  if (firstYear === undefined || (usageYears.length === 1 && firstYear === startYear)) {
    const record = buildSessionRecord({ ...input, ...summarizeUsage(input.usage, input.hostTimeZone) });
    return record === null ? [] : [record];
  }

  const pieces = new Map(usageYears.map((year) => [year, {
    usage: [] as UsageEntry[],
    activity: [] as number[],
    firstOwnMs: Number.POSITIVE_INFINITY,
    lastMs: Number.NEGATIVE_INFINITY,
  }]));
  const place = (ms: number | null) => {
    const own = yearOf(ms);
    const year = usageYears.findLast((candidate) => candidate <= own) ?? firstYear;
    const piece = pieces.get(year)!;
    const at = ms !== null && Number.isFinite(ms) ? ms : startMs;
    if (own === year) piece.firstOwnMs = Math.min(piece.firstOwnMs, at);
    piece.lastMs = Math.max(piece.lastMs, at);
    return piece;
  };
  for (const entry of input.usage) place(entry.atMs).usage.push(entry);
  for (const timestampMs of input.activityTimestampsMs) place(timestampMs).activity.push(timestampMs);

  const records: NormalizedSessionRecord[] = [];
  for (const [year, piece] of pieces) {
    const isFirst = year === firstYear;
    const pieceStartMs = year === startYear ? startMs : piece.firstOwnMs;
    const record = buildSessionRecord({
      ...input,
      ...summarizeUsage(piece.usage, input.hostTimeZone),
      sessionId: isFirst ? sessionId : yearPieceSessionId(sessionId, year),
      startedAtMs: pieceStartMs,
      endedAtMs: year === lastYear ? endMs : Math.max(pieceStartMs, piece.lastMs),
      activityTimestampsMs: piece.activity,
      // Adapters count messages and tool calls per session, not per turn, so they stay with the first piece.
      behavior: isFirst ? input.behavior : null,
    });
    if (record === null) continue;
    records.push(isFirst || !isSessionAncestorId(sessionId)
      ? record
      : { ...record, run: { ...record.run, ancestorIds: [sessionId] } });
  }
  return records;
}

function buildSessionRecord(
  input: RecordInput,
): NormalizedSessionRecord | null {
  if (
    !Number.isFinite(input.startedAtMs) ||
    !Number.isFinite(input.endedAtMs) ||
    input.sessionId.trim().length === 0
  ) {
    return null;
  }

  const startMs = Math.min(input.startedAtMs, input.endedAtMs);
  const endMs = Math.max(input.startedAtMs, input.endedAtMs);

  let totals: NormalizedTokens = EMPTY_TOKENS;
  const nonEmptyModels: Record<string, NormalizedTokens> = {};

  for (const [model, tokens] of Object.entries(input.models)) {
    if (totalTokenCount(tokens) === 0) {
      continue;
    }
    const cleanModel = model.trim().length > 0 ? model.trim() : "unknown";
    const existing = nonEmptyModels[cleanModel];
    nonEmptyModels[cleanModel] = existing
      ? sumTokens(existing, tokens)
      : tokens;
    totals = sumTokens(totals, tokens);
  }

  if (!input.trackRun && totalTokenCount(totals) === 0 && !((input.reportedCostUsd ?? 0) > 0)) {
    return null;
  }

  const startedAtUtc = new Date(startMs).toISOString();
  const endedAtUtc = new Date(endMs).toISOString();
  const activitySpans = activitySpansFromTimestamps(input.activityTimestampsMs);
  const activeDurationMs = input.activityTimestampsMs.length < 2 ? undefined : sumActivitySpans(activitySpans);
  const localDay = formatLocalDay(startedAtUtc, input.hostTimeZone);
  const primaryModel = pickPrimaryModel(nonEmptyModels);
  const priced =
    input.reportedCostUsd !== undefined
      ? {
          costUsd:
            typeof input.reportedCostUsd === "number" &&
            Number.isFinite(input.reportedCostUsd)
              ? input.reportedCostUsd
              : null,
          cacheSavingsUsd: null,
          pricingVersion: "reported",
        }
      : priceSessionModels(nonEmptyModels);

  let behavior: BehavioralSignals | null = null;
  if (input.behavior !== null) {
    behavior = {
      toolCalls: input.behavior.toolCalls,
      messageCount: Math.max(0, Math.floor(input.behavior.messageCount)),
      peakLocalHour: pickPeakLocalHour(
        input.behavior.hourCounts,
        startMs,
        input.hostTimeZone,
      ),
    };
  }

  return {
    schemaVersion: 1,
    hostId: input.hostId,
    hostTimeZone: input.hostTimeZone,
    provider: input.provider,
    source: input.source,
    sessionId: input.sessionId.trim(),
    ...(input.trackRun || activitySpans.length > 0 ? { run: { ancestorIds: [], activitySpans } } : {}),
    workspaceHash: hashWorkspacePath(input.rawWorkspacePath),
    startedAtUtc,
    endedAtUtc,
    ...(activeDurationMs === undefined ? {} : { activeDurationMs }),
    localDay,
    ...(input.dailyTokens === undefined ? {} : { dailyTokens: input.dailyTokens }),
    primaryModel,
    models: nonEmptyModels,
    totals,
    tokenDefinitionApplied: input.tokenDefinitionApplied,
    costUsd: priced.costUsd,
    cacheSavingsUsd: priced.cacheSavingsUsd,
    pricingVersion: priced.pricingVersion,
    behavior,
  };
}

export function deriveProviderCoverage(options: {
  readonly provider: ProviderId;
  readonly source: SourceId;
  readonly sessions: readonly NormalizedSessionRecord[];
  readonly partial?: boolean;
  readonly partialReason?: string | null;
}): ProviderCoverage {
  let earliestDay: string | null = null;
  let latestDay: string | null = null;

  for (const session of options.sessions) {
    if (session.provider !== options.provider) {
      continue;
    }
    if (earliestDay === null || session.localDay < earliestDay) {
      earliestDay = session.localDay;
    }
    if (latestDay === null || session.localDay > latestDay) {
      latestDay = session.localDay;
    }
  }

  const matchingCount = options.sessions.filter(
    (s) => s.provider === options.provider,
  ).length;

  return {
    provider: options.provider,
    sources: [options.source],
    sessionCount: matchingCount,
    earliestDay,
    latestDay,
    partial: options.partial ?? false,
    partialReason: options.partial ? (options.partialReason ?? null) : null,
  };
}

export function recordHourHit(
  hourCounts: Record<number, number>,
  timestampMs: number,
  hostTimeZone: string,
): void {
  if (!Number.isFinite(timestampMs)) {
    return;
  }
  const hour = getLocalHour(new Date(timestampMs), hostTimeZone);
  hourCounts[hour] = (hourCounts[hour] ?? 0) + 1;
}

export function isWithinWindow(
  startedAtMs: number,
  endedAtMs: number,
  sinceUtcMs: number,
  untilUtcMs: number,
): boolean {
  const start = Math.min(startedAtMs, endedAtMs);
  const end = Math.max(startedAtMs, endedAtMs);
  return end >= sinceUtcMs && start <= untilUtcMs;
}
