import { formatLocalDay, getLocalHour, parseUtcDayMs } from "./normalize.js";
import { derivePersonas } from "./persona.js";
import { collectActivityByDay, groupSessionRuns } from "./sessionRuns.js";
import { EMPTY_TOKENS, sumTokens, totalTokenCount } from "./tokens.js";
import type {
  LongestSessionSummary,
  ModelSummary,
  NormalizedSessionRecord,
  NormalizedTokens,
  PeakActivityHour,
  PeakDaySummary,
  PeakStartHour,
  PeriodTokens,
  ProviderCoverage,
  ProviderId,
  ProviderSummary,
  RecapReport,
  SourceId,
  ToolUsageSummary,
} from "./types.js";

const MS_PER_DAY = 86_400_000;
const DEFAULT_TOP_TOOLS_LIMIT = 10;
const TOP_UNPRICED_MODELS_LIMIT = 3;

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
}

export interface StreakSummary {
  readonly longestStreakDays: number;
  readonly currentStreakDays: number;
}

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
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
    primaryModel: session.primaryModel,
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

interface DayAccumulator {
  totalTokens: number;
  outputTokens: number;
  sessionCount: number;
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
  const activityByDay = collectActivityByDay(options.sessions, options.year);

  let totals: NormalizedTokens = EMPTY_TOKENS;
  let costSum = 0;
  let hasCost = false;
  let cacheSavingsSum = 0;
  let hasCacheSavings = false;
  let unpricedSessionCount = 0;
  const unpricedModelSessions = new Map<string, number>();

  const monthlyTokens = new Array<number>(12).fill(0);
  const monthlyOutputTokens = new Array<number>(12).fill(0);
  const yearStartMs = Date.UTC(options.year, 0, 1);
  const daysInYear = Math.round(
    (Date.UTC(options.year + 1, 0, 1) - yearStartMs) / MS_PER_DAY,
  );
  const dayBuckets = new Map<string, DayAccumulator>();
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
      monthlyTokens[monthIndex] =
        (monthlyTokens[monthIndex] ?? 0) + sessionTotalTokens;
      monthlyOutputTokens[monthIndex] =
        (monthlyOutputTokens[monthIndex] ?? 0) + session.totals.outputTokens;
    }

    const existingDay = dayBuckets.get(session.localDay);
    if (existingDay) {
      existingDay.totalTokens += sessionTotalTokens;
      existingDay.outputTokens += session.totals.outputTokens;
      existingDay.sessionCount += 1;
    } else {
      dayBuckets.set(session.localDay, {
        totalTokens: sessionTotalTokens,
        outputTokens: session.totals.outputTokens,
        sessionCount: 1,
      });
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

    for (const [modelName, modelTokens] of Object.entries(session.models)) {
      const modelTokenTotal = totalTokenCount(modelTokens);
      let modelAcc = modelBuckets.get(modelName);
      if (!modelAcc) {
        modelAcc = {
          tokens: EMPTY_TOKENS,
          sessionCount: 0,
          providerTokens: new Map<ProviderId, number>(),
        };
        modelBuckets.set(modelName, modelAcc);
      }
      modelAcc.tokens = sumTokens(modelAcc.tokens, modelTokens);
      modelAcc.sessionCount += 1;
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
    const sessionDayMs = parseUtcDayMs(session.localDay);
    if (sessionDayMs !== null) {
      const dayIndex = Math.round((sessionDayMs - yearStartMs) / MS_PER_DAY);
      if (dayIndex >= 0 && dayIndex < daysInYear) {
        providerAcc.dailyTokens[dayIndex] =
          (providerAcc.dailyTokens[dayIndex] ?? 0) + sessionTotalTokens;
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

  let peakMonthIndex: number | null = null;
  if (yearSessions.length > 0 && reportTotalTokens > 0) {
    let bestMonthTokens = 0;
    for (let month = 0; month < 12; month += 1) {
      const tokens = monthlyTokens[month] ?? 0;
      if (tokens > bestMonthTokens) {
        bestMonthTokens = tokens;
        peakMonthIndex = month;
      }
    }
  }

  let peakDay: PeakDaySummary | null = null;
  for (const [localDay, stats] of dayBuckets.entries()) {
    const candidate: PeakDaySummary = {
      localDay,
      totalTokens: stats.totalTokens,
      outputTokens: stats.outputTokens,
      sessionCount: stats.sessionCount,
    };

    if (
      peakDay === null ||
      candidate.totalTokens > peakDay.totalTokens ||
      (candidate.totalTokens === peakDay.totalTokens &&
        (candidate.outputTokens > peakDay.outputTokens ||
          (candidate.outputTokens === peakDay.outputTokens &&
            candidate.localDay < peakDay.localDay)))
    ) {
      peakDay = candidate;
    }
  }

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

      const providerCoverage: ProviderCoverage = {
        provider,
        sources: Array.from(acc.sources).sort(compareStrings),
        sessionCount: acc.sessionCount,
        earliestDay: acc.earliestDay,
        latestDay: acc.latestDay,
        ...resolvePartial(adapterCov, acc.sources.has("t3-cache")),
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

  const { persona, alternatePersona, personaScores, runnersUp } = derivePersonas({
    year: options.year,
    asOfLocalDay: effectiveAsOfDay,
    sessions: yearSessions,
    activityByDay,
    providers,
  });

  return {
    year: options.year,
    generatedAtUtc,
    hostTimeZone: options.hostTimeZone,
    dateSpan,
    totals,
    totalTokens: reportTotalTokens,
    costUsd: hasCost ? costSum : null,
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
    byMonth: bucketDailyTokens(options.year, providers, coverage, monthOf),
    peakDay,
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
    hasPartialCoverage: coverage.some((entry) => entry.partial),
  };
}
