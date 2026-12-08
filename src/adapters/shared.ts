import { readdir, stat } from "node:fs/promises";
import path from "node:path";
import {
  formatLocalDay,
  getLocalHour,
  hashWorkspacePath,
} from "../domain/normalize.js";
import { activitySpansFromTimestamps, findAncestorIds, pickPrimaryModel, sumActivitySpans } from "../domain/sessionRuns.js";
import { EMPTY_TOKENS, sumTokens, totalTokenCount } from "../domain/tokens.js";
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
  readonly models: Readonly<Record<string, NormalizedTokens>>;
  readonly tokenDefinitionApplied: TokenDefinition;
  readonly reportedCostUsd?: number | null;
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
  return records.map((record) => ({
    ...record,
    run: { ...record.run, ancestorIds: findAncestorIds(record.sessionId, parents) },
  }));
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

export function buildSessionRecord(
  input: SessionBuildInput,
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

  if (!input.trackRun && totalTokenCount(totals) === 0) {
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
    const durationMs = endMs > startMs ? endMs - startMs : null;
    behavior = {
      toolCalls: input.behavior.toolCalls,
      durationMs,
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
