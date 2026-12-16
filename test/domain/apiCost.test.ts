import { describe, expect, it } from "vitest";
import { compareApiCost } from "../../src/domain/apiCost.js";
import type { ProviderSummary } from "../../src/domain/types.js";

const provider = (id: ProviderSummary["provider"], costUsd: number | null, cacheSavingsUsd: number | null) =>
  ({ provider: id, costUsd, cacheSavingsUsd }) as ProviderSummary;

describe("compareApiCost", () => {
  it("adds the cache savings back so the difference equals them on the same priced usage", () => {
    expect(
      compareApiCost({
        costUsd: 12.5,
        cacheSavingsUsd: 30.25,
        providers: [provider("claude", 11.25, 30.25), provider("grok-build", 1.25, null), provider("codex", null, null)],
      }),
    ).toEqual({
      kind: "compared",
      estimatedUsd: 12.5,
      cacheReadsAsInputUsd: 42.75,
      differenceUsd: 30.25,
      reportedCostProviders: ["grok-build"],
    });
  });

  it("keeps a genuine zero as zero", () => {
    expect(compareApiCost({ costUsd: 0, cacheSavingsUsd: 0, providers: [] })).toEqual({
      kind: "compared",
      estimatedUsd: 0,
      cacheReadsAsInputUsd: 0,
      differenceUsd: 0,
      reportedCostProviders: [],
    });
  });

  it("reports an unavailable estimate or comparison instead of a zero", () => {
    expect(compareApiCost({ costUsd: null, cacheSavingsUsd: null, providers: [] })).toEqual({ kind: "unpriced" });
    expect(compareApiCost({ costUsd: 1.65, cacheSavingsUsd: null, providers: [] })).toEqual({
      kind: "estimate-only",
      estimatedUsd: 1.65,
    });
  });
});
