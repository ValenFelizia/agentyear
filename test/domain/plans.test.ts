import { describe, expect, it } from "vitest";
import { computeSubscriptionRoi } from "../../src/domain/plans.js";

describe("computeSubscriptionRoi", () => {
  it("adds plan prices in cents and divides the API estimate by what was paid", () => {
    const roi = computeSubscriptionRoi(
      [
        { planId: "google-ai-pro", months: ["2026-01", "2026-02", "2026-03"], monthlyUsd: 19.99 },
        { planId: "chatgpt-plus", months: ["2026-06"], monthlyUsd: 20 },
      ],
      799.4,
      2026,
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
      300,
      2026,
    );
    expect(roi?.paidUsd).toBe(100);
    expect(roi?.plans.map((plan) => plan.planId)).toEqual(["claude-max-5x"]);
    expect(roi?.multiple).toBe(3);
  });

  it("has no ratio without an estimate or without anything paid", () => {
    const plans = [{ planId: "other", months: ["2026-05"], monthlyUsd: 0 }];
    expect(computeSubscriptionRoi(plans, 120, 2026)).toBeNull();
    expect(computeSubscriptionRoi([], 120, 2026)).toBeNull();
    expect(computeSubscriptionRoi([{ ...plans[0]!, monthlyUsd: 20 }], null, 2026)).toBeNull();
  });
});
