import { calculateTokenCost } from "../pricing/pricing.js";
import { formatLocalDay } from "./normalize.js";
import type { NormalizedTokens } from "./types.js";

export interface WeeklyQuotaReading {
  readonly usedPercent: number;
  readonly resetsAtMs: number;
  readonly planType: string | null;
}

/** One Codex turn and the weekly meter it left behind. */
export interface CodexQuotaTurn {
  readonly atMs: number;
  readonly model: string;
  readonly tokens: NormalizedTokens;
  readonly weekly: WeeklyQuotaReading;
}

export interface QuotaWeek {
  readonly firstDay: string;
  readonly lastDay: string;
  readonly planType: string | null;
  /** Points the meter rose between local turns at most `MAX_GAP_MS` apart. */
  readonly measuredPercent: number;
  /** Points it rose across longer gaps, which can be use on another machine. */
  readonly unmeasuredPercent: number;
  readonly apiValueUsd: number;
  /** Null when too little of the meter moved to extrapolate. */
  readonly fullWeekUsd: number | null;
  /** Turns whose model has no API price. With any, the dollar values are minimums. */
  readonly unpricedTurns: number;
  readonly topModel: { readonly model: string; readonly share: number } | null;
}

export interface QuotaModelMonth {
  readonly model: string;
  readonly planType: string | null;
  readonly month: string;
  readonly weeks: number;
  readonly fullWeekUsd: number;
  readonly lowestUsd: number;
  readonly highestUsd: number;
  readonly hasUnpricedTurns: boolean;
}

export interface QuotaReport {
  readonly turns: number;
  /** Some log data could not be read, so the meter can rise without its spend. */
  readonly incomplete: boolean;
  readonly weeks: readonly QuotaWeek[];
  readonly byModel: readonly QuotaModelMonth[];
}

const MAX_GAP_MS = 30 * 60_000;
// Codex reports whole percents, so 20 points keeps that rounding within 5%.
export const MIN_MEASURED_PERCENT = 20;
export const SINGLE_MODEL_SHARE = 0.9;
// The reported reset time drifts a little between turns of the same week.
const RESET_TOLERANCE_MS = 60 * 60_000;

interface WeekTurns {
  readonly resetsAtMs: number;
  planType: string | null;
  readonly turns: CodexQuotaTurn[];
}

function groupByWeek(turns: readonly CodexQuotaTurn[]): WeekTurns[] {
  const weeks: WeekTurns[] = [];
  for (const turn of turns) {
    const { resetsAtMs, planType } = turn.weekly;
    // Some turns log the meter without the plan. They share the week's meter.
    let week = weeks.findLast((candidate) =>
      (planType === null || candidate.planType === null || candidate.planType === planType) &&
      Math.abs(candidate.resetsAtMs - resetsAtMs) <= RESET_TOLERANCE_MS);
    if (week === undefined) weeks.push(week = { resetsAtMs, planType, turns: [] });
    week.planType ??= planType;
    week.turns.push(turn);
  }
  return weeks;
}

function measureWeek({ planType, turns }: WeekTurns, timeZone: string): QuotaWeek {
  const first = turns[0]!;
  const usdByModel = new Map<string, number>();
  let meter = first.weekly.usedPercent;
  let previousMs = first.atMs;
  let measuredPercent = 0;
  let unmeasuredPercent = 0;
  let apiValueUsd = 0;
  let unpricedTurns = 0;
  for (const turn of turns.slice(1)) {
    // Parallel sessions can log an older reading, so the meter only moves up.
    const rise = Math.max(0, turn.weekly.usedPercent - meter);
    if (turn.atMs - previousMs <= MAX_GAP_MS) {
      measuredPercent += rise;
      const cost = calculateTokenCost(turn.tokens, turn.model);
      if (cost === null) {
        unpricedTurns += 1;
      } else {
        apiValueUsd += cost.costUsd;
        usdByModel.set(cost.canonicalModel, (usdByModel.get(cost.canonicalModel) ?? 0) + cost.costUsd);
      }
    } else {
      unmeasuredPercent += rise;
    }
    meter += rise;
    previousMs = turn.atMs;
  }
  const top = [...usdByModel].sort((a, b) => b[1] - a[1])[0];
  return {
    firstDay: formatLocalDay(new Date(first.atMs), timeZone),
    lastDay: formatLocalDay(new Date(previousMs), timeZone),
    planType,
    measuredPercent,
    unmeasuredPercent,
    apiValueUsd,
    fullWeekUsd: measuredPercent >= MIN_MEASURED_PERCENT && apiValueUsd > 0
      ? (apiValueUsd / measuredPercent) * 100
      : null,
    unpricedTurns,
    topModel: top === undefined || apiValueUsd === 0 ? null : { model: top[0], share: top[1] / apiValueUsd },
  };
}

function summarizeByModel(weeks: readonly QuotaWeek[]): QuotaModelMonth[] {
  const groups = new Map<string, { model: string; week: QuotaWeek; fullWeekUsd: number }[]>();
  for (const week of weeks) {
    if (week.fullWeekUsd === null || week.topModel === null || week.topModel.share < SINGLE_MODEL_SHARE) continue;
    const { model } = week.topModel;
    const key = JSON.stringify([model, week.planType, week.firstDay.slice(0, 7)]);
    const group = groups.get(key) ?? [];
    group.push({ model, week, fullWeekUsd: week.fullWeekUsd });
    groups.set(key, group);
  }
  return [...groups.values()].map((group) => {
    const { model, week } = group[0]!;
    const usd = group.reduce((sum, entry) => sum + entry.week.apiValueUsd, 0);
    const percent = group.reduce((sum, entry) => sum + entry.week.measuredPercent, 0);
    const values = group.map((entry) => entry.fullWeekUsd);
    return {
      model,
      planType: week.planType,
      month: week.firstDay.slice(0, 7),
      weeks: group.length,
      fullWeekUsd: (usd / percent) * 100,
      lowestUsd: Math.min(...values),
      highestUsd: Math.max(...values),
      hasUnpricedTurns: group.some((entry) => entry.week.unpricedTurns > 0),
    };
  });
}

export function buildQuotaReport(
  scanned: readonly CodexQuotaTurn[],
  timeZone: string,
  incomplete: boolean,
): QuotaReport {
  // A rollout can be on disk twice, in sessions and in archived_sessions.
  const unique = new Map(scanned.map((turn) => [JSON.stringify([turn.atMs, turn.model, turn.tokens]), turn]));
  const turns = [...unique.values()].sort((a, b) => a.atMs - b.atMs);
  const weeks = groupByWeek(turns).map((week) => measureWeek(week, timeZone));
  return { turns: turns.length, incomplete, weeks, byModel: summarizeByModel(weeks) };
}
