import { describe, expect, it } from "vitest";
import type { NormalizedTokens } from "../../src/domain/types.js";
import {
  DEFAULT_PRICING_SNAPSHOT,
  calculateTokenCost,
  lookupModelRate,
  normalizeModelId,
  priceSessionModels,
  type PricingSnapshot,
} from "../../src/pricing/pricing.js";

function makeTokens(
  overrides: Partial<NormalizedTokens> = {},
): NormalizedTokens {
  return {
    uncachedInputTokens: 0,
    cachedInputTokens: 0,
    cacheCreationTokens: 0,
    outputTokens: 0,
    reasoningTokens: 0,
    ...overrides,
  };
}

describe("DEFAULT_PRICING_SNAPSHOT integrity", () => {
  it("contains expected metadata and all required v0.1 canonical models", () => {
    expect(DEFAULT_PRICING_SNAPSHOT.pricingVersion).toBe(`litellm-${DEFAULT_PRICING_SNAPSHOT.updatedAt}`);

    const requiredModels = [
      // Claude
      "claude-opus-4-5",
      "claude-opus-4-6",
      "claude-opus-5-5",
      "claude-sonnet-4-5",
      "claude-sonnet-4-6",
      "claude-sonnet-5-5",
      "claude-haiku-4-5",
      "claude-haiku-5-5",
      // Codex / OpenAI
      "gpt-4.1",
      "gpt-4.1-mini",
      "gpt-5",
      "gpt-5-mini",
      "gpt-5-codex",
      "gpt-5.2-codex",
      "gpt-5.3-codex",
      "gpt-6-luna",
      "gpt-6.2-sol",
      "gpt-6.3-astra",
      "o3",
      "o4-mini",
      // Antigravity / Google
      "gemini-2.5-pro",
      "gemini-2.5-flash",
      "gemini-3-pro",
      "gemini-3-flash",
      "gemini-4-neon",
      "gemini-4-argon",
      // OpenCode / others
      "deepseek-chat",
      "deepseek-reasoner",
      "deepseek-v4.1-flash",
      "grok-4.7",
      "muse-spark-1.3",
      "minimax-m3.1-flash",
      "glm-5.3-flash",
      "kimi-k3",
      "qwen4-max",
    ];

    for (const modelId of requiredModels) {
      expect(Object.hasOwn(DEFAULT_PRICING_SNAPSHOT.models, modelId)).toBe(true);
    }
  });

  it("has valid non-negative finite rates and cached <= input for every model", () => {
    const entries = Object.entries(DEFAULT_PRICING_SNAPSHOT.models);
    expect(entries.length).toBeGreaterThan(0);

    for (const [modelId, rate] of entries) {
      expect(modelId).toBe(modelId.toLowerCase());
      expect(Number.isFinite(rate.inputPerMillion)).toBe(true);
      expect(Number.isFinite(rate.cachedInputPerMillion)).toBe(true);
      expect(Number.isFinite(rate.cacheCreationPerMillion)).toBe(true);
      expect(Number.isFinite(rate.outputPerMillion)).toBe(true);

      expect(rate.inputPerMillion).toBeGreaterThanOrEqual(0);
      expect(rate.cachedInputPerMillion).toBeGreaterThanOrEqual(0);
      expect(rate.cacheCreationPerMillion).toBeGreaterThanOrEqual(0);
      expect(rate.outputPerMillion).toBeGreaterThanOrEqual(0);

      expect(rate.cachedInputPerMillion).toBeLessThanOrEqual(
        rate.inputPerMillion,
      );
    }
  });

  it("maps every alias target to an existing canonical model", () => {
    const aliases = DEFAULT_PRICING_SNAPSHOT.aliases ?? {};
    for (const [alias, target] of Object.entries(aliases)) {
      expect(alias).toBe(alias.toLowerCase());
      expect(Object.hasOwn(DEFAULT_PRICING_SNAPSHOT.models, target)).toBe(true);
    }
  });
});

describe("normalizeModelId", () => {
  it("trims, lowercases, and strips known provider prefixes", () => {
    expect(normalizeModelId("  Anthropic/Claude-Sonnet-4-5  ")).toBe(
      "claude-sonnet-4-5",
    );
    expect(normalizeModelId("openai/gpt-5.2-codex")).toBe("gpt-5.2-codex");
    expect(normalizeModelId("google/gemini-4-neon")).toBe("gemini-4-neon");
    expect(normalizeModelId("vertex_ai/gemini-2.5-pro")).toBe("gemini-2.5-pro");
    expect(normalizeModelId("openrouter/anthropic/claude-opus-5-5")).toBe(
      "claude-opus-5-5",
    );
    expect(normalizeModelId("opencode/deepseek-v4.1-flash")).toBe(
      "deepseek-v4.1-flash",
    );
    expect(normalizeModelId("bedrock/claude-haiku-4-5")).toBe(
      "claude-haiku-4-5",
    );
    expect(normalizeModelId("azure/gpt-4.1-mini")).toBe("gpt-4.1-mini");
  });

  it("strips trailing effort/mode tags and date stamps", () => {
    expect(normalizeModelId("claude-sonnet-4-5-20250929")).toBe(
      "claude-sonnet-4-5",
    );
    expect(normalizeModelId("gpt-4.1-2025-04-14")).toBe("gpt-4.1");
    expect(normalizeModelId("claude-opus-4-6@20260205")).toBe(
      "claude-opus-4-6",
    );
    expect(normalizeModelId("claude-sonnet-5-5:thinking")).toBe(
      "claude-sonnet-5-5",
    );
    expect(normalizeModelId("deepseek-v4.1-flash:free")).toBe(
      "deepseek-v4.1-flash",
    );
    expect(normalizeModelId("gemini-2.5-pro-thinking")).toBe("gemini-2.5-pro");
    expect(
      normalizeModelId("anthropic/claude-sonnet-4-5-20250929:thinking"),
    ).toBe("claude-sonnet-4-5");
  });

  it("normalizes Claude dot/dash version variants while preserving dotted non-Claude IDs", () => {
    expect(normalizeModelId("claude-sonnet-4.5")).toBe("claude-sonnet-4-5");
    expect(normalizeModelId("claude-opus-5.5")).toBe("claude-opus-5-5");
    expect(normalizeModelId("sonnet-4.6")).toBe("sonnet-4-6");
    expect(normalizeModelId("gpt-4.1-mini")).toBe("gpt-4.1-mini");
    expect(normalizeModelId("deepseek-v4.1-flash")).toBe("deepseek-v4.1-flash");
  });
});

describe("lookupModelRate", () => {
  it("resolves exact canonical matches", () => {
    const resolved = lookupModelRate("claude-sonnet-4-5");
    expect(resolved).toEqual({
      canonicalModel: "claude-sonnet-4-5",
      rate: DEFAULT_PRICING_SNAPSHOT.models["claude-sonnet-4-5"],
      pricingVersion: DEFAULT_PRICING_SNAPSHOT.pricingVersion,
    });
  });

  it("resolves models with provider prefixes, mode tags, and date suffixes", () => {
    expect(
      lookupModelRate("anthropic/claude-opus-4-6-20260205:thinking")
        ?.canonicalModel,
    ).toBe("claude-opus-4-6");
    expect(
      lookupModelRate("openai/gpt-5.3-codex-2026-06-01")?.canonicalModel,
    ).toBe("gpt-5.3-codex");
    expect(
      lookupModelRate("opencode/deepseek-v4.1-flash:free")?.canonicalModel,
    ).toBe("deepseek-v4.1-flash");
    expect(
      lookupModelRate("vertex_ai/gemini-4-neon@20260801")?.canonicalModel,
    ).toBe("gemini-4-neon");
  });

  it("resolves aliases and dot/dash variants", () => {
    expect(lookupModelRate("sonnet-4-5")?.canonicalModel).toBe(
      "claude-sonnet-4-5",
    );
    expect(lookupModelRate("opus-5-5")?.canonicalModel).toBe("claude-opus-5-5");
    expect(
      lookupModelRate("claude-3-5-sonnet-20241022")?.canonicalModel,
    ).toBe("claude-sonnet-4-5");
    expect(lookupModelRate("claude-sonnet-4.5")?.canonicalModel).toBe(
      "claude-sonnet-4-5",
    );
    expect(lookupModelRate("gpt-4-1-mini")?.canonicalModel).toBe(
      "gpt-4.1-mini",
    );
    expect(lookupModelRate("gemini-2-5-pro")?.canonicalModel).toBe(
      "gemini-2.5-pro",
    );
  });

  it("prices the ids OpenCode writes for its default models, free tiers included", () => {
    const cases: ReadonlyArray<readonly [string, string]> = [
      ["muse-spark", "muse-spark-1.3"],
      ["muse-spark-1.2-contributor-free", "muse-spark-1.2-contributor"],
      ["muse-ember-1.1-free", "muse-ember-1.1"],
      ["minimax-m3.1-flash-free", "minimax-m3.1-flash"],
      ["hy4-flash-free", "hy4-flash"],
      ["glm-5.3-flash-free", "glm-5.3-flash"],
      ["kimi-k2.5-free", "kimi-k2.5"],
      ["qwen4-max-free", "qwen4-max"],
      ["opencode/deepseek-v4-pro", "deepseek-v4-pro"],
    ];
    for (const [modelId, canonical] of cases) {
      expect(lookupModelRate(modelId)?.canonicalModel).toBe(canonical);
    }
    expect(lookupModelRate("glm-5.3-flash")?.canonicalModel).not.toBe("glm-5.3");
    expect(lookupModelRate("big-pickle")).toBeNull();
  });

  it("prefers longest bounded prefix so gpt-4.1-mini never resolves to gpt-4.1", () => {
    expect(lookupModelRate("gpt-4.1")?.canonicalModel).toBe("gpt-4.1");
    expect(lookupModelRate("gpt-4.1-mini")?.canonicalModel).toBe(
      "gpt-4.1-mini",
    );
    expect(lookupModelRate("gpt-4.1-mini-preview")?.canonicalModel).toBe(
      "gpt-4.1-mini",
    );
    expect(lookupModelRate("gpt-4-1-mini-preview")?.canonicalModel).toBe(
      "gpt-4.1-mini",
    );
    expect(lookupModelRate("claude-sonnet-5-5-preview")?.canonicalModel).toBe(
      "claude-sonnet-5-5",
    );
    expect(lookupModelRate("claude-sonnet-4.5-preview")?.canonicalModel).toBe(
      "claude-sonnet-4-5",
    );
    expect(
      lookupModelRate("opencode/deepseek-v4.1-flash-free")?.canonicalModel,
    ).toBe("deepseek-v4.1-flash");
    expect(
      lookupModelRate("claude-opus-5-5[1m]")?.canonicalModel,
    ).toBe("claude-opus-5-5");
    expect(
      lookupModelRate("gemini-4-neon-high")?.canonicalModel,
    ).toBe("gemini-4-neon");
  });

  it("rejects unlisted model-tier suffixes instead of mispricing to a parent SKU", () => {
    expect(lookupModelRate("o3-mini")).toBeNull();
    expect(lookupModelRate("o3-mini-high")).toBeNull();
    expect(lookupModelRate("o3-pro")).toBeNull();
    expect(lookupModelRate("gpt-5-nano")).toBeNull();
    expect(lookupModelRate("gpt-5-nano-2025-08-07")).toBeNull();
    expect(lookupModelRate("gpt-5-pro")).toBeNull();
    expect(lookupModelRate("gpt-4.1-nano")).toBeNull();
    expect(lookupModelRate("gpt-5-codex-mini")).toBeNull();
    expect(lookupModelRate("gemini-2.5-flash-lite")).toBeNull();
  });

  it("returns null for unknown models, non-boundary prefixes, empty strings, and prototype keys", () => {
    expect(lookupModelRate("totally-unknown-model")).toBeNull();
    expect(lookupModelRate("gpt-50")).toBeNull();
    expect(lookupModelRate("gpt-5.9")).toBeNull();
    expect(lookupModelRate("gpt-5-9")).toBeNull();
    expect(lookupModelRate("")).toBeNull();
    expect(lookupModelRate("   ")).toBeNull();
    expect(lookupModelRate("toString")).toBeNull();
    expect(lookupModelRate("constructor")).toBeNull();
    expect(lookupModelRate("__proto__")).toBeNull();
  });
});

describe("calculateTokenCost", () => {
  it("computes exact token cost and cache savings", () => {
    // claude-sonnet-4-5: input=3, cached=0.3, cacheCreation=3.75, output=15
    const tokens = makeTokens({
      uncachedInputTokens: 200_000, // 0.2 * 3 = 0.60
      cachedInputTokens: 1_000_000, // 1.0 * 0.3 = 0.30; savings = 1.0 * (3 - 0.3) = 2.70
      cacheCreationTokens: 400_000, // 0.4 * 3.75 = 1.50
      outputTokens: 100_000, // 0.1 * 15 = 1.50
      reasoningTokens: 0,
    });

    const estimate = calculateTokenCost(tokens, "claude-sonnet-4-5");
    expect(estimate).not.toBeNull();
    expect(estimate?.canonicalModel).toBe("claude-sonnet-4-5");
    expect(estimate?.pricingVersion).toBe(DEFAULT_PRICING_SNAPSHOT.pricingVersion);
    expect(estimate?.costUsd).toBeCloseTo(3.9, 10);
    expect(estimate?.cacheSavingsUsd).toBeCloseTo(2.7, 10);
  });

  it("never double-bills reasoningTokens because they are a subset of outputTokens", () => {
    const withoutReasoning = makeTokens({
      uncachedInputTokens: 500_000,
      cachedInputTokens: 250_000,
      cacheCreationTokens: 0,
      outputTokens: 200_000,
      reasoningTokens: 0,
    });
    const withReasoning = makeTokens({
      ...withoutReasoning,
      reasoningTokens: 150_000,
    });

    const costWithout = calculateTokenCost(withoutReasoning, "gpt-6.2-sol");
    const costWith = calculateTokenCost(withReasoning, "gpt-6.2-sol");

    expect(costWithout).not.toBeNull();
    expect(costWith).toEqual(costWithout);
    // gpt-6.2-sol: input=2, cached=0.1, output=10
    // 0.5*2 + 0.25*0.1 + 0.2*10 = 1 + 0.025 + 2 = 3.025
    expect(costWith?.costUsd).toBeCloseTo(3.025, 10);
    // savings: 0.25 * (2 - 0.1) = 0.475
    expect(costWith?.cacheSavingsUsd).toBeCloseTo(0.475, 10);
  });

  it("clamps cacheSavingsUsd to zero if a custom snapshot has cached rate > input rate", () => {
    const customSnapshot: PricingSnapshot = {
      pricingVersion: "custom-test",
      updatedAt: "2026-12-06",
      models: {
        "weird-model": {
          inputPerMillion: 1,
          cachedInputPerMillion: 2,
          cacheCreationPerMillion: 0,
          outputPerMillion: 5,
        },
      },
    };

    const estimate = calculateTokenCost(
      makeTokens({ cachedInputTokens: 1_000_000 }),
      "weird-model",
      customSnapshot,
    );

    expect(estimate?.costUsd).toBeCloseTo(2, 10);
    expect(estimate?.cacheSavingsUsd).toBe(0);
  });

  it("returns null for unknown models", () => {
    const estimate = calculateTokenCost(
      makeTokens({ uncachedInputTokens: 100_000, outputTokens: 50_000 }),
      "nonexistent-model-xyz",
    );
    expect(estimate).toBeNull();
  });
});

describe("priceSessionModels", () => {
  it("prices a single known model", () => {
    const result = priceSessionModels({
      "gpt-4.1": makeTokens({
        uncachedInputTokens: 1_000_000, // $2.00
        cachedInputTokens: 1_000_000, // $0.50 (savings $1.50)
        outputTokens: 500_000, // $4.00
      }),
    });

    expect(result.costUsd).toBeCloseTo(6.5, 10);
    expect(result.cacheSavingsUsd).toBeCloseTo(1.5, 10);
    expect(result.unpricedModels).toEqual([]);
    expect(result.pricingVersion).toBe(DEFAULT_PRICING_SNAPSHOT.pricingVersion);
  });

  it("aggregates costs and cache savings across multiple models", () => {
    const result = priceSessionModels({
      "anthropic/claude-haiku-4-5": makeTokens({
        uncachedInputTokens: 1_000_000, // $1.00
        cachedInputTokens: 1_000_000, // $0.10 (savings $0.90)
        outputTokens: 1_000_000, // $5.00
      }),
      "google/gemini-4-neon": makeTokens({
        uncachedInputTokens: 500_000, // $1.50
        cachedInputTokens: 1_000_000, // $0.15 (savings $2.85)
        outputTokens: 250_000, // $3.75
      }),
    });

    // Total cost = 6.10 + 5.40 = 11.50; total savings = 0.90 + 2.85 = 3.75
    expect(result.costUsd).toBeCloseTo(11.5, 10);
    expect(result.cacheSavingsUsd).toBeCloseTo(3.75, 10);
    expect(result.unpricedModels).toEqual([]);
  });

  it("sums priced models and returns sorted unpricedModels for a partial mix", () => {
    const result = priceSessionModels({
      "zeta-unknown": makeTokens({ uncachedInputTokens: 100_000 }),
      "gpt-4.1-mini": makeTokens({
        uncachedInputTokens: 1_000_000, // $0.40
        cachedInputTokens: 1_000_000, // $0.10 (savings $0.30)
        outputTokens: 1_000_000, // $1.60
      }),
      "alpha-unknown": makeTokens({ outputTokens: 50_000 }),
    });

    expect(result.costUsd).toBeCloseTo(2.1, 10);
    expect(result.cacheSavingsUsd).toBeCloseTo(0.3, 10);
    expect(result.unpricedModels).toEqual(["alpha-unknown", "zeta-unknown"]);
  });

  it("returns null cost and cacheSavings when no models can be priced", () => {
    const allUnpriced = priceSessionModels({
      "mystery-b": makeTokens({ uncachedInputTokens: 100_000 }),
      "mystery-a": makeTokens({ outputTokens: 100_000 }),
    });

    expect(allUnpriced.costUsd).toBeNull();
    expect(allUnpriced.cacheSavingsUsd).toBeNull();
    expect(allUnpriced.unpricedModels).toEqual(["mystery-a", "mystery-b"]);
    expect(allUnpriced.pricingVersion).toBe(DEFAULT_PRICING_SNAPSHOT.pricingVersion);

    const empty = priceSessionModels({});
    expect(empty.costUsd).toBeNull();
    expect(empty.cacheSavingsUsd).toBeNull();
    expect(empty.unpricedModels).toEqual([]);
  });
});
