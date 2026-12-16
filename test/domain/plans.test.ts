import { describe, expect, it } from "vitest";
import { computeSubscriptionRoi, detectPlanSuggestions } from "../../src/domain/plans.js";
import type { PeriodTokens, ProviderId } from "../../src/domain/types.js";

/** A 2026 `byMonth` where the given providers recorded usage in the given months. */
function byMonth(active: Partial<Record<ProviderId, readonly string[]>>): PeriodTokens[] {
  return Array.from({ length: 12 }, (_unused, i) => {
    const period = `2026-${String(i + 1).padStart(2, "0")}`;
    const providerTokens = Object.fromEntries(
      Object.entries(active).map(([provider, months]) => [provider, months.includes(period) ? 1000 : 0]),
    );
    const totalTokens = Object.values(providerTokens).reduce((sum, n) => sum + n, 0);
    return { period, startDay: `${period}-01`, endDay: `${period}-28`, totalTokens, providerTokens };
  });
}

const EVERY_MONTH = byMonth({ antigravity: byMonth({}).map((p) => p.period), codex: ["2026-06"], claude: ["2026-12"] });

describe("computeSubscriptionRoi", () => {
  it("adds plan prices in cents and divides the API estimate by what was paid", () => {
    const roi = computeSubscriptionRoi(
      [
        { planId: "google-ai-pro", months: ["2026-01", "2026-02", "2026-03"], monthlyUsd: 19.99 },
        { planId: "chatgpt-plus", months: ["2026-06"], monthlyUsd: 20 },
      ],
      EVERY_MONTH,
      799.4,
    );
    expect(roi?.paidUsd).toBe(79.97);
    expect(roi?.plans.map((plan) => plan.paidUsd)).toEqual([59.97, 20]);
    expect(roi?.multiple).toBeCloseTo(799.4 / 79.97, 12);
  });

  it("counts only the recap year's months", () => {
    const roi = computeSubscriptionRoi(
      [
        { planId: "claude-pro", months: ["2025-11", "2025-12"], monthlyUsd: 20 },
        { planId: "claude-max-5x", months: ["2026-12"], monthlyUsd: 100 },
      ],
      EVERY_MONTH,
      300,
    );
    expect(roi?.paidUsd).toBe(100);
    expect(roi?.plans.map((plan) => plan.planId)).toEqual(["claude-max-5x"]);
    expect(roi?.multiple).toBe(3);
  });

  it("never charges a month the plan's agent recorded no usage", () => {
    const usage = byMonth({ codex: ["2026-03"], claude: ["2026-05"] });
    const roi = computeSubscriptionRoi(
      [
        { planId: "chatgpt-plus", months: ["2026-03", "2026-04"], monthlyUsd: 20 },
        // Grok Build recorded nothing all year.
        { planId: "supergrok", months: ["2026-03"], monthlyUsd: 30 },
        // A plan without an agent counts any agent's activity.
        { planId: "cursor-pro", months: ["2026-05", "2026-06"], monthlyUsd: 20 },
      ],
      usage,
      400,
    );
    expect(roi?.plans.map((plan) => [plan.planId, plan.months])).toEqual([
      ["chatgpt-plus", ["2026-03"]],
      ["cursor-pro", ["2026-05"]],
    ]);
    expect(roi?.paidUsd).toBe(40);
  });

  it("counts a Grok Bot month for the X Subscription tiers that include it", () => {
    const usage = byMonth({ "grok-build": ["2026-10"], "grok-bot": ["2026-11"], claude: ["2026-12"] });
    const months = ["2026-10", "2026-11", "2026-12"];
    const roi = computeSubscriptionRoi(
      [
        { planId: "x-plus", months, monthlyUsd: 8 },
        { planId: "x-premium", months, monthlyUsd: 30 },
      ],
      usage,
      400,
    );
    expect(roi?.plans.map((plan) => [plan.planId, plan.months])).toEqual([
      ["x-plus", ["2026-10"]],
      ["x-premium", ["2026-10", "2026-11"]],
    ]);
  });

  it("has no ratio without an estimate or without anything paid", () => {
    const plans = [{ planId: "other", months: ["2026-05"], monthlyUsd: 0 }];
    expect(computeSubscriptionRoi(plans, EVERY_MONTH, 120)).toBeNull();
    expect(computeSubscriptionRoi([], EVERY_MONTH, 120)).toBeNull();
    expect(computeSubscriptionRoi([{ ...plans[0]!, monthlyUsd: 20 }], EVERY_MONTH, null)).toBeNull();
  });
});

describe("detectPlanSuggestions", () => {
  const codexIn = (...months: string[]) => byMonth({ codex: months });

  it("carries a month's tier over from the nearest month that recorded one, even when it came before", () => {
    const suggestions = detectPlanSuggestions(codexIn("2026-02", "2026-03", "2026-06"), {
      codexPlanTypes: { "2026-02": { plus: 3 }, "2026-06": { pro: 2 } },
    });
    // March is one month after February's Plus and three before June's Pro.
    expect(suggestions).toEqual([
      { planId: "chatgpt-plus", source: "codex-logs", months: ["2026-02", "2026-03"], inferredMonths: ["2026-03"] },
      { planId: "chatgpt-pro", source: "codex-logs", months: ["2026-06"], inferredMonths: [] },
    ]);
  });

  it("breaks a tie toward the later month", () => {
    const suggestions = detectPlanSuggestions(codexIn("2026-04"), {
      codexPlanTypes: { "2026-03": { plus: 1 }, "2026-05": { pro: 1 } },
    });
    expect(suggestions).toEqual([
      { planId: "chatgpt-pro", source: "codex-logs", months: ["2026-04"], inferredMonths: ["2026-04"] },
    ]);
  });

  it("lets the previous December inform January", () => {
    const suggestions = detectPlanSuggestions(codexIn("2026-01"), {
      codexPlanTypes: { "2025-12": { plus: 4 }, "2026-09": { pro: 1 } },
    });
    expect(suggestions).toEqual([
      { planId: "chatgpt-plus", source: "codex-logs", months: ["2026-01"], inferredMonths: ["2026-01"] },
    ]);
  });
});
