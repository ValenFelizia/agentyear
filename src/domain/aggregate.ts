import { displayModelName, isNamedModel } from "./modelName.js";
import { formatLocalDay, getLocalHour, parseUtcDayMs } from "./normalize.js";
import { deriveNotes, selectNote } from "./notes.js";
import { derivePersonas } from "./persona.js";
import { computeSubscriptionRoi, detectPlanSuggestions, type PlanSignals } from "./plans.js";
import { collectActivityByDay, groupSessionRuns, pickPrimaryModel } from "./sessionRuns.js";
import { EMPTY_TOKENS, sumTokens, totalTokenCount } from "./tokens.js";
import type {
  DailyAttribution,
  DailyPeakSummary,
  PlanEntry,
  LongestSessionSummary,
  ModelSummary,
  NormalizedSessionRecord,
  NormalizedTokens,
  PeakActivityHour,
  PeakStartHour,
  PeriodTokens,
  ProviderCoverage,
  ProviderId,
  ProviderSummary,
  RecapReport,
  SourceId,
  ToolUsageSummary,
} from "./types.js";
import { compareStrings } from "./parse.js";

const MS_PER_DAY = 86_400_000;
const DEFAULT_TOP_TOOLS_LIMIT = 10;
const TOP_UNPRICED_MODELS_LIMIT = 3;
/**
 * Fewest days with dated usage before the daily peak is compared with a
 * typical day; below it a median of a handful of days says little.
 */
export const MIN_COMPARABLE_DAYS = 7;

const CANONICAL_TOOL_NAMES: ReadonlyMap<string, string> = new Map([
  ["bash", "shell"],
  ["exec", "shell"],
  ["exec_command", "shell"],
  ["run_command", "shell"],
  ["shell", "shell"],
  ["read", "read"],
  ["read_file", "read"],
  ["view_file", "read"],
  ["apply_patch", "edit"],
  ["edit", "edit"],
  ["edit_file", "edit"],
  ["multiedit", "edit"],
  ["replace_file_content", "edit"],
  ["multi_replace_file_content", "edit"],
  ["write", "write"],
  ["write_file", "write"],
  ["write_to_file", "write"],
  ["glob", "search"],
  ["grep", "search"],
  ["grep_search", "search"],
  ["search", "search"],
  ["search_files", "search"],
  ["find_by_name", "search"],
  ["list_dir", "list"],
  ["list_directory", "list"],
]);

export interface AggregateRecapOptions {
  readonly year: number;
  readonly hostTimeZone: string;
  readonly sessions: readonly NormalizedSessionRecord[];
  readonly coverage?: readonly ProviderCoverage[] | undefined;
  readonly generatedAtUtc?: string | undefined;
  readonly asOfLocalDay?: string | undefined;
  readonly topToolsLimit?: number | undefined;
  readonly planSignals?: PlanSignals | undefined;
  readonly confirmedPlans?: readonly PlanEntry[] | undefined;
  readonly demo?: true | undefined;
}

export interface StreakSummary {
  readonly longestStreakDays: number;
  readonly currentStreakDays: number;
}

/** The session's main model after grouping, since two variants can together outweigh the stored one. */
function displayPrimaryModel(session: NormalizedSessionRecord): string {
  const grouped: Record<string, NormalizedTokens> = {};
  for (const [raw, tokens] of Object.entries(session.models)) {
    const name = displayModelName(raw);
    grouped[name] = sumTokens(grouped[name] ?? EMPTY_TOKENS, tokens);
  }
  return Object.keys(grouped).length > 0
    ? pickPrimaryModel(grouped)
    : displayModelName(session.primaryModel);
}

function pickLongerSession(
  current: LongestSessionSummary | null,
  session: NormalizedSessionRecord,
  durationMs: number | undefined,
): LongestSessionSummary | null {
  if (durationMs === undefined || durationMs <= 0 || !Number.isFinite(durationMs)) return current;

  const candidate: LongestSessionSummary = {
    sessionId: session.sessionId,
    provider: session.provider,
    primaryModel: displayPrimaryModel(session),
    localDay: session.localDay,
    durationMs,
    outputTokens: session.totals.outputTokens,
  };
  if (current === null) return candidate;

  const order = current.durationMs - candidate.durationMs ||
    current.outputTokens - candidate.outputTokens ||
    compareStrings(candidate.sessionId, current.sessionId) ||
    compareStrings(candidate.provider, current.provider);
  return order < 0 ? candidate : current;
}

function pickPeakHour(counts: readonly number[]): number | null {
  let bestHour: number | null = null;
  let bestCount = 0;
  for (let hour = 0; hour < 24; hour += 1) {
    const count = counts[hour] ?? 0;
    if (count > bestCount) {
      bestCount = count;
      bestHour = hour;
    }
  }
  return bestHour;
}

// `share` is output share, so rankings must follow output tokens or the first
// row (topModel, studio accent) can show a smaller percentage than the second.
function compareByOutputShare(
  a: { readonly tokens: NormalizedTokens; readonly totalTokens: number },
  b: { readonly tokens: NormalizedTokens; readonly totalTokens: number },
): number {
  return (
    b.tokens.outputTokens - a.tokens.outputTokens ||
    b.totalTokens - a.totalTokens
  );
}

export function computeStreaks(
  sortedUniqueDays: readonly string[],
  asOfLocalDay?: string,
): StreakSummary {
  const timestamps: number[] = [];
  const seen = new Set<number>();

  for (const day of sortedUniqueDays) {
    const utcMs = parseUtcDayMs(day);
    if (utcMs !== null && !seen.has(utcMs)) {
      seen.add(utcMs);
      timestamps.push(utcMs);
    }
  }

  if (timestamps.length === 0) {
    return { longestStreakDays: 0, currentStreakDays: 0 };
  }

  timestamps.sort((a, b) => a - b);

  let longestStreakDays = 1;
  let currentRun = 1;

  for (let i = 1; i < timestamps.length; i += 1) {
    const prev = timestamps[i - 1]!;
    const curr = timestamps[i]!;
    if (curr - prev === MS_PER_DAY) {
      currentRun += 1;
    } else {
      currentRun = 1;
    }
    if (currentRun > longestStreakDays) {
      longestStreakDays = currentRun;
    }
  }

  let currentStreakDays = currentRun;
  if (asOfLocalDay !== undefined) {
    const asOfMs = parseUtcDayMs(asOfLocalDay);
    if (asOfMs === null) {
      currentStreakDays = 0;
    } else {
      let anchorIndex = -1;
      for (let i = timestamps.length - 1; i >= 0; i -= 1) {
        if (timestamps[i]! <= asOfMs) {
          anchorIndex = i;
          break;
        }
      }

      if (
        anchorIndex === -1 ||
        asOfMs - timestamps[anchorIndex]! > MS_PER_DAY
      ) {
        currentStreakDays = 0;
      } else {
        let anchoredRun = 1;
        for (let i = anchorIndex; i > 0; i -= 1) {
          if (timestamps[i]! - timestamps[i - 1]! === MS_PER_DAY) {
            anchoredRun += 1;
          } else {
            break;
          }
        }
        currentStreakDays = anchoredRun;
      }
    }
  }

  return {
    longestStreakDays,
    currentStreakDays,
  };
}

function isoWeekOf(dayMs: number): string {
  const mondayFirstWeekday = (new Date(dayMs).getUTCDay() + 6) % 7;
  const thursday = new Date(dayMs + (3 - mondayFirstWeekday) * MS_PER_DAY);
  const isoYear = thursday.getUTCFullYear();
  const week = Math.floor((thursday.getTime() - Date.UTC(isoYear, 0, 1)) / MS_PER_DAY / 7) + 1;
  return `${String(isoYear).padStart(4, "0")}-W${String(week).padStart(2, "0")}`;
}

function monthOf(dayMs: number): string {
  return new Date(dayMs).toISOString().slice(0, 7);
}

function bucketDailyTokens(
  year: number,
  providers: readonly ProviderSummary[],
  coverage: readonly ProviderCoverage[],
  periodOf: (dayMs: number) => string,
): PeriodTokens[] {
  const yearStartMs = Date.UTC(year, 0, 1);
  const daysInYear = Math.round((Date.UTC(year + 1, 0, 1) - yearStartMs) / MS_PER_DAY);
  const buckets: {
    period: string;
    startDay: string;
    endDay: string;
    totalTokens: number;
    providerTokens: Partial<Record<ProviderId, number>>;
  }[] = [];
  for (let dayIndex = 0; dayIndex < daysInYear; dayIndex += 1) {
    const dayMs = yearStartMs + dayIndex * MS_PER_DAY;
    const day = new Date(dayMs).toISOString().slice(0, 10);
    const period = periodOf(dayMs);
    let bucket = buckets[buckets.length - 1];
    if (bucket === undefined || bucket.period !== period) {
      bucket = {
        period,
        startDay: day,
        endDay: day,
        totalTokens: 0,
        providerTokens: Object.fromEntries(providers.map((p) => [p.provider, 0])),
      };
      buckets.push(bucket);
    }
    bucket.endDay = day;
    for (const provider of providers) {
      const tokens = provider.dailyTokens[dayIndex] ?? 0;
      bucket.providerTokens[provider.provider] =
        (bucket.providerTokens[provider.provider] ?? 0) + tokens;
      bucket.totalTokens += tokens;
    }
  }
  return buckets.map((bucket) => {
    const partialProviders = coverage
      .filter(
        (cov) =>
          cov.partial && cov.earliestDay !== null && cov.earliestDay > bucket.startDay,
      )
      .map((cov) => cov.provider);
    return partialProviders.length > 0 ? { ...bucket, partialProviders } : bucket;
  });
}

function median(sortedValues: readonly number[]): number {
  const mid = Math.floor(sortedValues.length / 2);
  return sortedValues.length % 2 === 1
    ? sortedValues[mid]!
    : (sortedValues[mid - 1]! + sortedValues[mid]!) / 2;
}

/**
 * The session's dated tokens on days of the recap year, keyed by day index.
 * Null when it has none or when the dates claim more than the session total,
 * in which case the whole session counts as unattributed.
 */
function datedDayTokens(
  session: NormalizedSessionRecord,
  sessionTotalTokens: number,
  yearStartMs: number,
  daysInYear: number,
): Map<number, number> | null {
  if (session.dailyTokens === undefined) return null;
  const byIndex = new Map<number, number>();
  let dated = 0;
  for (const [day, tokens] of Object.entries(session.dailyTokens)) {
    const dayMs = parseUtcDayMs(day);
    if (dayMs === null || !Number.isFinite(tokens) || !(tokens > 0)) continue;
    const dayIndex = Math.round((dayMs - yearStartMs) / MS_PER_DAY);
    if (dayIndex < 0 || dayIndex >= daysInYear) continue;
    byIndex.set(dayIndex, (byIndex.get(dayIndex) ?? 0) + tokens);
    dated += tokens;
  }
  return byIndex.size === 0 || dated > sessionTotalTokens ? null : byIndex;
}

function pickDailyPeak(
  year: number,
  datedTokens: readonly number[],
  qualifier: DailyPeakSummary["qualifier"],
): DailyPeakSummary | null {
  let peakIndex = -1;
  const positive: number[] = [];
  datedTokens.forEach((tokens, dayIndex) => {
    if (!(tokens > 0)) return;
    positive.push(tokens);
    if (peakIndex === -1 || tokens > datedTokens[peakIndex]!) peakIndex = dayIndex;
  });
  if (peakIndex === -1) return null;
  const totalTokens = datedTokens[peakIndex]!;
  const typicalDayTokens = positive.length >= MIN_COMPARABLE_DAYS
    ? median(positive.sort((a, b) => a - b))
    : null;
  return {
    localDay: new Date(Date.UTC(year, 0, 1) + peakIndex * MS_PER_DAY).toISOString().slice(0, 10),
    totalTokens,
    typicalDayTokens,
    ratio: typicalDayTokens !== null && typicalDayTokens > 0 ? totalTokens / typicalDayTokens : null,
    comparableDays: positive.length,
    qualifier,
  };
}

interface ModelAccumulator {
  tokens: NormalizedTokens;
  sessionCount: number;
  providerTokens: Map<ProviderId, number>;
}

interface ProviderAccumulator {
  tokens: NormalizedTokens;
  dailyTokens: number[];
  sessionCount: number;
  unpricedSessionCount: number;
  costUsd: number;
  hasCost: boolean;
  cacheSavingsUsd: number;
  hasCacheSavings: boolean;
  earliestDay: string | null;
  latestDay: string | null;
  sources: Set<SourceId>;
}

interface PartialAccumulator {
  partial: boolean;
  reasons: string[];
}

interface AdapterCoverageAccumulator {
  sources: Set<SourceId>;
  native: PartialAccumulator;
  t3Cache: PartialAccumulator;
}

function isT3CacheCoverage(cov: ProviderCoverage): boolean {
  return cov.sources.length > 0 && cov.sources.every((s) => s === "t3-cache");
}

function addPartial(target: PartialAccumulator, cov: ProviderCoverage): void {
  if (!cov.partial) {
    return;
  }
  target.partial = true;
  if (
    cov.partialReason !== null &&
    cov.partialReason.length > 0 &&
    !target.reasons.includes(cov.partialReason)
  ) {
    target.reasons.push(cov.partialReason);
  }
}

// Native partial flags always apply. The T3 cache's partial flag only applies
// when the cache actually contributed sessions to that provider; otherwise a
// cache that merely knows about a provider would mark it partial falsely.
function resolvePartial(
  adapterCov: AdapterCoverageAccumulator | undefined,
  t3CacheContributed: boolean,
): { partial: boolean; partialReason: string | null } {
  if (!adapterCov) {
    return { partial: false, partialReason: null };
  }
  const reasons = [...adapterCov.native.reasons];
  let partial = adapterCov.native.partial;
  if (t3CacheContributed && adapterCov.t3Cache.partial) {
    partial = true;
    for (const reason of adapterCov.t3Cache.reasons) {
      if (!reasons.includes(reason)) {
        reasons.push(reason);
      }
    }
  }
  return {
    partial,
    partialReason: partial && reasons.length > 0 ? reasons.join("; ") : null,
  };
}

export function aggregateRecap(options: AggregateRecapOptions): RecapReport {
  const generatedAtUtc = options.generatedAtUtc ?? new Date().toISOString();
  const yearRuns = options.sessions.filter((session) => {
    const utcMs = parseUtcDayMs(session.localDay);
    return utcMs !== null && new Date(utcMs).getUTCFullYear() === options.year;
  });
  const yearSessions = groupSessionRuns(yearRuns);
  const providersMissingUsage = new Set(yearRuns.filter((run) => run.usageUnavailable).map((run) => run.provider));
  const activityByDay = collectActivityByDay(options.sessions, options.year);

  let totals: NormalizedTokens = EMPTY_TOKENS;
  let costSum = 0;
  let hasCost = false;
  let cacheSavingsSum = 0;
  let hasCacheSavings = false;
  let unpricedSessionCount = 0;
  const unpricedModelSessions = new Map<string, number>();

  const monthlyOutputTokens = new Array<number>(12).fill(0);
  const yearStartMs = Date.UTC(options.year, 0, 1);
  const daysInYear = Math.round(
    (Date.UTC(options.year + 1, 0, 1) - yearStartMs) / MS_PER_DAY,
  );
  const datedDailyTokens = new Array<number>(daysInYear).fill(0);
  let attributedTokens = 0;
  const activityHourWeights = new Array<number>(24).fill(0);
  const startHourCounts = new Array<number>(24).fill(0);

  let longestSession: LongestSessionSummary | null = null;
  let longestStretch: LongestSessionSummary | null = null;
  const toolTotals = new Map<string, number>();
  const modelBuckets = new Map<string, ModelAccumulator>();
  const providerBuckets = new Map<ProviderId, ProviderAccumulator>();

  for (const session of yearSessions) {
    const sessionTotalTokens = totalTokenCount(session.totals);
    totals = sumTokens(totals, session.totals);

    if (session.costUsd !== null && Number.isFinite(session.costUsd)) {
      costSum += session.costUsd;
      hasCost = true;
    } else {
      unpricedSessionCount += 1;
      for (const model of Object.keys(session.models)) {
        unpricedModelSessions.set(
          model,
          (unpricedModelSessions.get(model) ?? 0) + 1,
        );
      }
    }

    if (
      session.cacheSavingsUsd !== null &&
      Number.isFinite(session.cacheSavingsUsd)
    ) {
      cacheSavingsSum += session.cacheSavingsUsd;
      hasCacheSavings = true;
    }

    const monthIndex = Number(session.localDay.slice(5, 7)) - 1;
    if (Number.isInteger(monthIndex) && monthIndex >= 0 && monthIndex < 12) {
      monthlyOutputTokens[monthIndex] =
        (monthlyOutputTokens[monthIndex] ?? 0) + session.totals.outputTokens;
    }

    try {
      const startHour = getLocalHour(session.startedAtUtc, session.hostTimeZone);
      startHourCounts[startHour] = (startHourCounts[startHour] ?? 0) + 1;
    } catch {
      // Malformed start times or zones still contribute to non-hour aggregates.
    }

    if (session.behavior !== null) {
      const hour = session.behavior.peakLocalHour;
      if (Number.isInteger(hour) && hour >= 0 && hour <= 23) {
        const rawWeight = Number.isFinite(session.behavior.messageCount)
          ? session.behavior.messageCount
          : 0;
        const weight = Math.max(1, rawWeight);
        activityHourWeights[hour] = (activityHourWeights[hour] ?? 0) + weight;
      }

      for (const [toolName, calls] of Object.entries(
        session.behavior.toolCalls,
      )) {
        if (Number.isFinite(calls) && calls > 0) {
          const name = CANONICAL_TOOL_NAMES.get(toolName.toLowerCase()) ?? toolName;
          toolTotals.set(name, (toolTotals.get(name) ?? 0) + calls);
        }
      }
    }

    longestSession = pickLongerSession(longestSession, session, session.activeDurationMs);
    longestStretch = pickLongerSession(longestStretch, session, session.longestStretchMs);

    const seenModels = new Set<string>();
    for (const [modelName, modelTokens] of Object.entries(session.models)) {
      const displayName = displayModelName(modelName);
      if (!isNamedModel(displayName)) continue;
      const modelTokenTotal = totalTokenCount(modelTokens);
      let modelAcc = modelBuckets.get(displayName);
      if (!modelAcc) {
        modelAcc = {
          tokens: EMPTY_TOKENS,
          sessionCount: 0,
          providerTokens: new Map<ProviderId, number>(),
        };
        modelBuckets.set(displayName, modelAcc);
      }
      modelAcc.tokens = sumTokens(modelAcc.tokens, modelTokens);
      if (!seenModels.has(displayName)) {
        modelAcc.sessionCount += 1;
        seenModels.add(displayName);
      }
      modelAcc.providerTokens.set(
        session.provider,
        (modelAcc.providerTokens.get(session.provider) ?? 0) + modelTokenTotal,
      );
    }

    let providerAcc = providerBuckets.get(session.provider);
    if (!providerAcc) {
      providerAcc = {
        tokens: EMPTY_TOKENS,
        dailyTokens: new Array<number>(daysInYear).fill(0),
        sessionCount: 0,
        unpricedSessionCount: 0,
        costUsd: 0,
        hasCost: false,
        cacheSavingsUsd: 0,
        hasCacheSavings: false,
        earliestDay: null,
        latestDay: null,
        sources: new Set<SourceId>(),
      };
      providerBuckets.set(session.provider, providerAcc);
    }

    providerAcc.tokens = sumTokens(providerAcc.tokens, session.totals);
    // Dated usage goes on the day it happened; the rest stays on the start day
    // so the daily series still sums to the provider total.
    let startDayTokens = sessionTotalTokens;
    for (const [dayIndex, tokens] of datedDayTokens(session, sessionTotalTokens, yearStartMs, daysInYear) ?? []) {
      providerAcc.dailyTokens[dayIndex] = (providerAcc.dailyTokens[dayIndex] ?? 0) + tokens;
      datedDailyTokens[dayIndex] = (datedDailyTokens[dayIndex] ?? 0) + tokens;
      attributedTokens += tokens;
      startDayTokens -= tokens;
    }
    const sessionDayMs = parseUtcDayMs(session.localDay);
    if (sessionDayMs !== null && startDayTokens > 0) {
      const dayIndex = Math.round((sessionDayMs - yearStartMs) / MS_PER_DAY);
      if (dayIndex >= 0 && dayIndex < daysInYear) {
        providerAcc.dailyTokens[dayIndex] =
          (providerAcc.dailyTokens[dayIndex] ?? 0) + startDayTokens;
      }
    }
    providerAcc.sessionCount += 1;
    for (const source of session.sources) providerAcc.sources.add(source);

    if (session.costUsd !== null && Number.isFinite(session.costUsd)) {
      providerAcc.costUsd += session.costUsd;
      providerAcc.hasCost = true;
    } else {
      providerAcc.unpricedSessionCount += 1;
    }
    if (
      session.cacheSavingsUsd !== null &&
      Number.isFinite(session.cacheSavingsUsd)
    ) {
      providerAcc.cacheSavingsUsd += session.cacheSavingsUsd;
      providerAcc.hasCacheSavings = true;
    }

    if (
      providerAcc.earliestDay === null ||
      session.localDay < providerAcc.earliestDay
    ) {
      providerAcc.earliestDay = session.localDay;
    }
    if (
      providerAcc.latestDay === null ||
      session.localDay > providerAcc.latestDay
    ) {
      providerAcc.latestDay = session.localDay;
    }
  }

  const reportTotalTokens = totalTokenCount(totals);
  const outputShare = (outputTokens: number): number =>
    totals.outputTokens > 0 ? outputTokens / totals.outputTokens : 0;
  const sortedUniqueDays = Array.from(activityByDay.keys()).sort(compareStrings);
  const yearEndDay = `${String(options.year).padStart(4, "0")}-12-31`;
  const yearEndMs = parseUtcDayMs(yearEndDay);
  const derivedAsOfDay =
    options.asOfLocalDay ?? formatLocalDay(generatedAtUtc, options.hostTimeZone);
  const derivedAsOfMs = parseUtcDayMs(derivedAsOfDay);
  const effectiveAsOfDay =
    derivedAsOfMs !== null && yearEndMs !== null && derivedAsOfMs > yearEndMs
      ? yearEndDay
      : derivedAsOfDay;
  const { longestStreakDays, currentStreakDays } = computeStreaks(
    sortedUniqueDays,
    effectiveAsOfDay,
  );

  const dateSpan = {
    earliestDay: sortedUniqueDays[0] ?? null,
    latestDay: sortedUniqueDays[sortedUniqueDays.length - 1] ?? null,
  };

  const rawPeakActivityHour = pickPeakHour(activityHourWeights);
  const peakActivityHour: PeakActivityHour | null =
    rawPeakActivityHour === null
      ? null
      : (rawPeakActivityHour as PeakActivityHour);
  const rawPeakStartHour = pickPeakHour(startHourCounts);
  const peakStartHour: PeakStartHour | null =
    rawPeakStartHour === null ? null : (rawPeakStartHour as PeakStartHour);

  const rawTopToolsLimit = options.topToolsLimit ?? DEFAULT_TOP_TOOLS_LIMIT;
  const topToolsLimit = Number.isFinite(rawTopToolsLimit)
    ? Math.max(0, Math.floor(rawTopToolsLimit))
    : DEFAULT_TOP_TOOLS_LIMIT;
  const topTools: ToolUsageSummary[] = Array.from(toolTotals.entries())
    .map(([name, calls]) => ({ name, calls }))
    .sort((a, b) =>
      b.calls !== a.calls ? b.calls - a.calls : compareStrings(a.name, b.name),
    )
    .slice(0, topToolsLimit);

  const topUnpricedModels = Array.from(unpricedModelSessions)
    .sort(([modelA, countA], [modelB, countB]) =>
      countB - countA || compareStrings(modelA, modelB),
    )
    .slice(0, TOP_UNPRICED_MODELS_LIMIT)
    .map(([model]) => model);

  const models: ModelSummary[] = Array.from(modelBuckets.entries())
    .map(([model, acc]) => {
      const modelTotalTokens = totalTokenCount(acc.tokens);
      let primaryProvider: ProviderId | null = null;
      let bestProviderTokens = -1;

      for (const [provider, tokenSum] of acc.providerTokens.entries()) {
        if (
          primaryProvider === null ||
          tokenSum > bestProviderTokens ||
          (tokenSum === bestProviderTokens && provider < primaryProvider)
        ) {
          primaryProvider = provider;
          bestProviderTokens = tokenSum;
        }
      }

      return {
        model,
        primaryProvider: primaryProvider!,
        tokens: acc.tokens,
        totalTokens: modelTotalTokens,
        share: outputShare(acc.tokens.outputTokens),
        sessionCount: acc.sessionCount,
      };
    })
    .sort(
      (a, b) =>
        compareByOutputShare(a, b) || compareStrings(a.model, b.model),
    );

  const adapterCoverageByProvider = new Map<
    ProviderId,
    AdapterCoverageAccumulator
  >();
  for (const cov of options.coverage ?? []) {
    let acc = adapterCoverageByProvider.get(cov.provider);
    if (!acc) {
      acc = {
        sources: new Set<SourceId>(),
        native: { partial: false, reasons: [] },
        t3Cache: { partial: false, reasons: [] },
      };
      adapterCoverageByProvider.set(cov.provider, acc);
    }
    for (const source of cov.sources) {
      acc.sources.add(source);
    }
    addPartial(isT3CacheCoverage(cov) ? acc.t3Cache : acc.native, cov);
  }

  const providers: ProviderSummary[] = Array.from(providerBuckets.entries())
    .map(([provider, acc]) => {
      const providerTotalTokens = totalTokenCount(acc.tokens);
      const adapterCov = adapterCoverageByProvider.get(provider);

      const partial = resolvePartial(adapterCov, acc.sources.has("t3-cache"));
      const usageUnavailable = providersMissingUsage.has(provider);
      const providerCoverage: ProviderCoverage = {
        provider,
        sources: Array.from(acc.sources).sort(compareStrings),
        sessionCount: acc.sessionCount,
        earliestDay: acc.earliestDay,
        latestDay: acc.latestDay,
        partial: partial.partial || usageUnavailable,
        partialReason: [partial.partialReason, usageUnavailable ? "some sessions have no usage data" : null]
          .filter(Boolean).join("; ") || null,
      };

      return {
        provider,
        tokens: acc.tokens,
        totalTokens: providerTotalTokens,
        dailyTokens: acc.dailyTokens,
        share: outputShare(acc.tokens.outputTokens),
        sessionCount: acc.sessionCount,
        unpricedSessionCount: acc.unpricedSessionCount,
        costUsd: acc.hasCost ? acc.costUsd : null,
        cacheSavingsUsd: acc.hasCacheSavings ? acc.cacheSavingsUsd : null,
        coverage: providerCoverage,
      };
    })
    .sort(
      (a, b) =>
        compareByOutputShare(a, b) || compareStrings(a.provider, b.provider),
    );

  const coverage: ProviderCoverage[] = providers.map((p) => p.coverage);
  // Providers with no sessions this year keep their coverage entry only when a
  // native adapter reported it; a T3-cache-only entry carries no information.
  const extraCoverageProviders = Array.from(adapterCoverageByProvider.entries())
    .filter(
      ([provider, adapterCov]) =>
        !providerBuckets.has(provider) &&
        Array.from(adapterCov.sources).some((source) => source !== "t3-cache"),
    )
    .map(([provider]) => provider)
    .sort(compareStrings);

  for (const provider of extraCoverageProviders) {
    const adapterCov = adapterCoverageByProvider.get(provider)!;
    coverage.push({
      provider,
      sources: Array.from(adapterCov.sources).sort(compareStrings),
      sessionCount: 0,
      earliestDay: null,
      latestDay: null,
      ...resolvePartial(adapterCov, false),
    });
  }

  // One daily series feeds the monthly chart, `monthlyTokens` and the peak month.
  const byMonth = bucketDailyTokens(options.year, providers, coverage, monthOf);
  const monthlyTokens = byMonth.map((month) => month.totalTokens);
  let peakMonthIndex: number | null = null;
  let bestMonthTokens = 0;
  monthlyTokens.forEach((tokens, month) => {
    if (tokens > bestMonthTokens) {
      bestMonthTokens = tokens;
      peakMonthIndex = month;
    }
  });

  const hasPartialCoverage = coverage.some((entry) => entry.partial);
  const dailyAttribution: DailyAttribution = {
    attributedTokens,
    unattributedTokens: reportTotalTokens - attributedTokens,
    attributedDays: datedDailyTokens.filter((tokens) => tokens > 0).length,
  };
  const dailyPeak = pickDailyPeak(
    options.year,
    datedDailyTokens,
    dailyAttribution.unattributedTokens > 0 || hasPartialCoverage ? "highest-observed" : "record",
  );

  const { persona, alternatePersona, personaScores, runnersUp } = derivePersonas({
    year: options.year,
    asOfLocalDay: effectiveAsOfDay,
    sessions: yearSessions,
    activityByDay,
    providers,
  });

  const costUsd = hasCost ? costSum : null;

  const report = {
    year: options.year,
    generatedAtUtc,
    hostTimeZone: options.hostTimeZone,
    dateSpan,
    totals,
    totalTokens: reportTotalTokens,
    costUsd,
    cacheSavingsUsd: hasCacheSavings ? cacheSavingsSum : null,
    unpricedSessionCount,
    topUnpricedModels,
    sessionCount: yearSessions.length,
    activeDays: sortedUniqueDays.length,
    longestStreakDays,
    currentStreakDays,
    monthlyTokens,
    monthlyOutputTokens,
    peakMonthIndex,
    byWeek: bucketDailyTokens(options.year, providers, coverage, isoWeekOf),
    byMonth,
    dailyAttribution,
    dailyPeak,
    peakActivityHour,
    peakStartHour,
    longestSession,
    longestStretch,
    topTools,
    topModel: models[0] ?? null,
    models,
    providers,
    coverage,
    persona,
    alternatePersona,
    personaScores,
    runnersUp,
    hasPartialCoverage,
    planSuggestions: detectPlanSuggestions(byMonth, options.planSignals ?? {}),
    subscriptionRoi: computeSubscriptionRoi(options.confirmedPlans ?? [], byMonth, costUsd),
    ...(options.demo === true ? { demo: true as const } : {}),
  };
  const notes = deriveNotes({ report, datedDailyTokens, activityByDay });
  return { ...report, notes, selectedNote: selectNote(notes, persona.id) };
}
