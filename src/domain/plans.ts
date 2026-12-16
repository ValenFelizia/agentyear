import rawCatalog from "../pricing/plans.snapshot.json" with { type: "json" };
import type {
  LocalMonth,
  PeriodTokens,
  PlanEntry,
  PlanSuggestion,
  ProviderId,
  SubscriptionRoi,
} from "./types.js";

export interface PlanPrice {
  readonly id: string;
  readonly label: string;
  /** A month counts as paid when any of these agents was active. Null accepts activity from every agent. */
  readonly agents: readonly ProviderId[] | null;
  readonly monthlyUsd: number;
}

export interface PlanCatalog {
  readonly asOf: string;
  readonly asOfLabel: string;
  readonly plans: readonly PlanPrice[];
}

export const PLAN_CATALOG: PlanCatalog = rawCatalog as PlanCatalog;

const PLAN_BY_ID = new Map(PLAN_CATALOG.plans.map((plan) => [plan.id, plan]));

export function findPlan(planId: string): PlanPrice | undefined {
  return PLAN_BY_ID.get(planId);
}

/**
 * Plan evidence read without credentials: Codex token events carry
 * `rate_limits.plan_type`, and `~/.claude.json` says whether the Claude account
 * bills a subscription and when it started.
 */
export interface PlanSignals {
  /** Codex `plan_type` event counts per local month. */
  readonly codexPlanTypes?: Readonly<Record<LocalMonth, Readonly<Record<string, number>>>> | undefined;
  /** Present only when the Claude account bills a subscription. */
  readonly claudeSubscription?: { readonly startMonth: LocalMonth | null } | undefined;
}

const CODEX_PLAN_IDS: Readonly<Record<string, string>> = {
  plus: "chatgpt-plus",
  pro: "chatgpt-pro",
  team: "chatgpt-business",
  business: "chatgpt-business",
};

/** The cheapest paid tier, since the Claude tier is only readable from credentials. */
const DEFAULT_CLAUDE_PLAN_ID = "claude-pro";

const LOCAL_MONTH = /^(\d{4})-(0[1-9]|1[0-2])$/;

export function isLocalMonth(value: unknown): value is LocalMonth {
  return typeof value === "string" && LOCAL_MONTH.test(value);
}

/**
 * Months with recorded usage, ledger rows included: from any of the
 * given agents, or from every agent when null. Usage counts in the month it happened, not the
 * month its session started.
 */
export function activeMonths(byMonth: readonly PeriodTokens[], agents: readonly ProviderId[] | null): LocalMonth[] {
  return byMonth
    .filter((period) =>
      agents === null
        ? period.totalTokens > 0
        : agents.some((agent) => (period.providerTokens[agent] ?? 0) > 0),
    )
    .map((period) => period.period);
}

/**
 * The plans as charged: a month counts as paid only when one of the plan's agents was
 * active, so a cancelled or idle month is never charged. Plans left with no
 * month are dropped.
 */
export function chargeablePlans(plans: readonly PlanEntry[], byMonth: readonly PeriodTokens[]): PlanEntry[] {
  return plans.flatMap((plan) => {
    const eligible = new Set(activeMonths(byMonth, findPlan(plan.planId)?.agents ?? null));
    const months = plan.months.filter((month) => eligible.has(month));
    return months.length === 0 ? [] : [{ ...plan, months }];
  });
}

function dominantPlanType(counts: Readonly<Record<string, number>>): string | null {
  let best: string | null = null;
  let bestCount = 0;
  for (const [planType, count] of Object.entries(counts)) {
    if (count > bestCount || (count === bestCount && best !== null && planType < best)) {
      best = planType;
      bestCount = count;
    }
  }
  return best;
}

/** Months since year 0, so distances cross year boundaries. */
function monthIndex(month: LocalMonth): number {
  return Number(month.slice(0, 4)) * 12 + Number(month.slice(5, 7)) - 1;
}

function detectCodexPlans(
  year: number,
  months: readonly LocalMonth[],
  planTypes: Readonly<Record<LocalMonth, Readonly<Record<string, number>>>>,
): PlanSuggestion[] {
  // The adjacent years count too, so December can inform the next January.
  const observed = new Map<LocalMonth, string>();
  for (const [month, counts] of Object.entries(planTypes)) {
    if (!isLocalMonth(month) || Math.abs(Number(month.slice(0, 4)) - year) > 1) continue;
    const planType = dominantPlanType(counts);
    if (planType !== null) observed.set(month, planType);
  }
  if (observed.size === 0) return [];

  /** Older Codex logs lack plan_type, so a month takes the tier of the nearest month that recorded one, the later on a tie. */
  const nearestTier = (month: LocalMonth): string => {
    let best: LocalMonth | null = null;
    let bestDistance = Infinity;
    for (const candidate of observed.keys()) {
      const distance = Math.abs(monthIndex(candidate) - monthIndex(month));
      if (distance < bestDistance || (distance === bestDistance && candidate > best!)) {
        best = candidate;
        bestDistance = distance;
      }
    }
    return observed.get(best!)!;
  };

  const byPlan = new Map<string, { months: LocalMonth[]; inferredMonths: LocalMonth[] }>();
  for (const month of months) {
    const inferred = !observed.has(month);
    const planType = observed.get(month) ?? nearestTier(month);
    const planId = CODEX_PLAN_IDS[planType];
    if (planId === undefined) continue;
    const entry = byPlan.get(planId) ?? { months: [], inferredMonths: [] };
    entry.months.push(month);
    if (inferred) entry.inferredMonths.push(month);
    byPlan.set(planId, entry);
  }
  return [...byPlan].map(([planId, entry]) => ({ planId, source: "codex-logs", ...entry }));
}

/**
 * Suggests plans only for months the plan's agent was active: a month without
 * usage may be a cancelled month, so it is never charged.
 */
export function detectPlanSuggestions(
  byMonth: readonly PeriodTokens[],
  signals: PlanSignals,
): PlanSuggestion[] {
  const suggestions: PlanSuggestion[] = [];
  if (signals.codexPlanTypes !== undefined) {
    const year = byMonth[0] === undefined ? NaN : Number(byMonth[0].period.slice(0, 4));
    suggestions.push(...detectCodexPlans(year, activeMonths(byMonth, ["codex"]), signals.codexPlanTypes));
  }
  const claude = signals.claudeSubscription;
  if (claude !== undefined) {
    const months = activeMonths(byMonth, ["claude"]).filter(
      (month) => claude.startMonth === null || month >= claude.startMonth,
    );
    if (months.length > 0) {
      suggestions.push({
        planId: DEFAULT_CLAUDE_PLAN_ID,
        source: "claude-account",
        months,
        inferredMonths: [],
      });
    }
  }
  return suggestions;
}

/** Cents, so a sum of prices like $19.99 adds up exactly. */
function cents(usd: number): number {
  return Math.round(usd * 100);
}

/**
 * What the confirmed plans cost in the recap year (`byMonth`) next to the API
 * estimate, counting only months the plan's agent was active. Null without an
 * estimate or without anything paid, so a free plan never divides by zero.
 */
export function computeSubscriptionRoi(
  plans: readonly PlanEntry[],
  byMonth: readonly PeriodTokens[],
  apiValueUsd: number | null,
): SubscriptionRoi | null {
  if (apiValueUsd === null || !Number.isFinite(apiValueUsd)) return null;
  const lines = chargeablePlans(plans, byMonth).map((plan) => ({
    planId: plan.planId,
    label: findPlan(plan.planId)?.label ?? plan.planId,
    months: plan.months,
    monthlyUsd: plan.monthlyUsd,
    paidUsd: (cents(plan.monthlyUsd) * plan.months.length) / 100,
  }));
  const paidUsd = lines.reduce((sum, line) => sum + cents(line.paidUsd), 0) / 100;
  if (paidUsd <= 0) return null;
  return {
    paidUsd,
    apiValueUsd,
    multiple: apiValueUsd / paidUsd,
    plans: lines,
    pricesAsOf: PLAN_CATALOG.asOf,
  };
}

/** Per recap year, so years of saved history never push the file past the cap. */
const MAX_PLANS_PER_YEAR = 24;
const MAX_MONTHLY_USD = 10_000;
const PLAN_KEYS = new Set(["planId", "months", "monthlyUsd"]);

function parsePlanEntry(raw: unknown): PlanEntry | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
  const entry = raw as Record<string, unknown>;
  if (Object.keys(entry).some((key) => !PLAN_KEYS.has(key))) return null;
  const { planId, months, monthlyUsd } = entry;
  if (typeof planId !== "string" || findPlan(planId) === undefined) return null;
  if (
    typeof monthlyUsd !== "number" ||
    !Number.isFinite(monthlyUsd) ||
    monthlyUsd < 0 ||
    monthlyUsd > MAX_MONTHLY_USD ||
    cents(monthlyUsd) / 100 !== monthlyUsd
  ) {
    return null;
  }
  if (!Array.isArray(months) || months.length === 0 || months.length > 12) return null;
  if (!months.every(isLocalMonth)) return null;
  const sorted = [...new Set(months)].sort();
  if (sorted.length !== months.length) return null;
  const year = sorted[0]!.slice(0, 4);
  if (!sorted.every((month) => month.startsWith(year))) return null;
  return { planId, months: sorted, monthlyUsd };
}

/**
 * Strict schema for confirmed plans, shared by the config file and the Studio
 * endpoint: known plan ids, months of one year, prices in cents, no month of a
 * plan listed twice. Anything else rejects the whole list.
 */
export function parsePlanEntries(raw: unknown): PlanEntry[] | null {
  if (!Array.isArray(raw)) return null;
  const plans: PlanEntry[] = [];
  const perYear = new Map<number, number>();
  // The same plan may repeat at another price, but never pays one month twice.
  const paidMonths = new Set<string>();
  for (const item of raw) {
    const plan = parsePlanEntry(item);
    if (plan === null) return null;
    const count = (perYear.get(planYear(plan)) ?? 0) + 1;
    if (count > MAX_PLANS_PER_YEAR) return null;
    perYear.set(planYear(plan), count);
    for (const month of plan.months) {
      const key = `${plan.planId} ${month}`;
      if (paidMonths.has(key)) return null;
      paidMonths.add(key);
    }
    plans.push(plan);
  }
  return plans;
}

export function planYear(plan: PlanEntry): number {
  return Number(plan.months[0]!.slice(0, 4));
}
