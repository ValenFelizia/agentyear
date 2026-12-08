import type { NormalizedTokens } from "../domain/types.js";
import rawSnapshot from "./rates.snapshot.json" with { type: "json" };

export interface ModelRate {
  readonly inputPerMillion: number;
  readonly cachedInputPerMillion: number;
  readonly cacheCreationPerMillion: number;
  readonly outputPerMillion: number;
}

export interface PricingSnapshot {
  readonly pricingVersion: string;
  readonly updatedAt: string;
  readonly models: Readonly<Record<string, ModelRate>>;
  readonly aliases?: Readonly<Record<string, string>> | undefined;
}

export interface ResolvedModelRate {
  readonly canonicalModel: string;
  readonly rate: ModelRate;
  readonly pricingVersion: string;
}

export interface CostEstimate {
  readonly costUsd: number;
  readonly cacheSavingsUsd: number;
  readonly canonicalModel: string;
  readonly pricingVersion: string;
}

export interface SessionCostResult {
  readonly costUsd: number | null;
  readonly cacheSavingsUsd: number | null;
  readonly pricingVersion: string;
  readonly unpricedModels: readonly string[];
}

export const DEFAULT_PRICING_SNAPSHOT: PricingSnapshot = rawSnapshot;

const PROVIDER_PREFIXES: readonly string[] = [
  "anthropic/",
  "openai/",
  "google/",
  "vertex_ai/",
  "openrouter/",
  "opencode/",
  "bedrock/",
  "azure/",
];

const DATED_TAIL_PATTERNS: readonly RegExp[] = [/@\d{8}$/, /-\d{4}-\d{2}-\d{2}$/, /-\d{8}$/];

const TRAILING_TAG_PATTERNS: readonly RegExp[] = [
  /\[\d+[km]\]$/,
  /:(thinking|free)$/,
  /-thinking$/,
  ...DATED_TAIL_PATTERNS,
];

const CLAUDE_FAMILY_PREFIX = /^(?:claude|opus|sonnet|haiku)-/;

const PREFIX_BOUNDARY_CHARS = new Set(["-", "_", ":", "@"]);

const ALLOWED_PREFIX_SUFFIX_TAGS = new Set([
  "preview",
  "latest",
  "exp",
  "experimental",
  "beta",
  "alpha",
  "free",
  "high",
  "medium",
  "low",
  "xhigh",
  "max",
  "fast",
  "thinking",
  "1m",
  "200k",
]);

/**
 * Normalizes a raw provider model string into a clean lowercase lookup key.
 */
export function normalizeModelId(rawModel: string): string {
  let value = rawModel.trim().toLowerCase();
  if (value.length === 0) {
    return "";
  }

  let strippedPrefix = true;
  while (strippedPrefix) {
    strippedPrefix = false;
    for (const prefix of PROVIDER_PREFIXES) {
      if (value.startsWith(prefix)) {
        value = value.slice(prefix.length);
        strippedPrefix = true;
        break;
      }
    }
  }

  let strippedSuffix = true;
  while (strippedSuffix) {
    strippedSuffix = false;
    for (const pattern of TRAILING_TAG_PATTERNS) {
      const next = value.replace(pattern, "");
      if (next !== value) {
        value = next;
        strippedSuffix = true;
      }
    }
  }

  if (CLAUDE_FAMILY_PREFIX.test(value)) {
    value = value.replace(/(\d)\.(?=\d)/g, "$1-");
  }

  return value;
}

function getOwnModelRate(
  models: Readonly<Record<string, ModelRate>>,
  key: string,
): ModelRate | undefined {
  return Object.hasOwn(models, key) ? models[key] : undefined;
}

function resolveDirectOrAlias(
  key: string,
  snapshot: PricingSnapshot,
): ResolvedModelRate | null {
  const directRate = getOwnModelRate(snapshot.models, key);
  if (directRate !== undefined) {
    return {
      canonicalModel: key,
      rate: directRate,
      pricingVersion: snapshot.pricingVersion,
    };
  }

  if (snapshot.aliases !== undefined && Object.hasOwn(snapshot.aliases, key)) {
    const target = snapshot.aliases[key];
    if (target !== undefined) {
      const aliasRate = getOwnModelRate(snapshot.models, target);
      if (aliasRate !== undefined) {
        return {
          canonicalModel: target,
          rate: aliasRate,
          pricingVersion: snapshot.pricingVersion,
        };
      }
    }
  }

  return null;
}

function buildDotDashVariants(normalized: string): readonly string[] {
  const variants: string[] = [];
  const dashed = normalized.replace(/(\d)\.(?=\d)/g, "$1-");
  if (dashed !== normalized) {
    variants.push(dashed);
  }
  const dotted = normalized.replace(/(\d)-(?=\d)/g, "$1.");
  if (dotted !== normalized && dotted !== dashed) {
    variants.push(dotted);
  }
  return variants;
}

function isBoundedPrefix(
  candidate: string,
  originalNormalized: string,
  prefix: string,
): boolean {
  if (prefix.length === 0 || candidate.length <= prefix.length) {
    return false;
  }
  if (!candidate.startsWith(prefix)) {
    return false;
  }
  const nextChar = originalNormalized[prefix.length];
  if (nextChar === undefined || !PREFIX_BOUNDARY_CHARS.has(nextChar)) {
    return false;
  }

  const tail = originalNormalized.slice(prefix.length + 1);
  if (tail.length === 0) {
    return false;
  }
  const segments = tail.split(/[-_:@]+/);
  return (
    segments.length > 0 &&
    segments.every((segment) => ALLOWED_PREFIX_SUFFIX_TAGS.has(segment))
  );
}

function resolveBoundedPrefix(
  originalNormalized: string,
  candidates: readonly string[],
  snapshot: PricingSnapshot,
): ResolvedModelRate | null {
  let bestMatch: {
    readonly keyLength: number;
    readonly isCanonical: boolean;
    readonly canonicalModel: string;
    readonly rate: ModelRate;
  } | null = null;

  for (const candidate of candidates) {
    for (const [key, rate] of Object.entries(snapshot.models)) {
      if (!isBoundedPrefix(candidate, originalNormalized, key)) {
        continue;
      }
      if (
        bestMatch === null ||
        key.length > bestMatch.keyLength ||
        (key.length === bestMatch.keyLength &&
          (!bestMatch.isCanonical || key < bestMatch.canonicalModel))
      ) {
        bestMatch = {
          keyLength: key.length,
          isCanonical: true,
          canonicalModel: key,
          rate,
        };
      }
    }

    if (snapshot.aliases !== undefined) {
      for (const [aliasKey, target] of Object.entries(snapshot.aliases)) {
        if (!isBoundedPrefix(candidate, originalNormalized, aliasKey)) {
          continue;
        }
        const aliasRate = getOwnModelRate(snapshot.models, target);
        if (aliasRate === undefined) {
          continue;
        }
        if (
          bestMatch === null ||
          aliasKey.length > bestMatch.keyLength ||
          (aliasKey.length === bestMatch.keyLength &&
            !bestMatch.isCanonical &&
            target < bestMatch.canonicalModel)
        ) {
          bestMatch = {
            keyLength: aliasKey.length,
            isCanonical: false,
            canonicalModel: target,
            rate: aliasRate,
          };
        }
      }
    }
  }

  if (bestMatch === null) {
    return null;
  }

  return {
    canonicalModel: bestMatch.canonicalModel,
    rate: bestMatch.rate,
    pricingVersion: snapshot.pricingVersion,
  };
}

/**
 * Whether `modelId` is, character for character, a bundled snapshot key or
 * alias, optionally followed by one dated tail (`-2025-08-07`, `-20250929`,
 * `@20250929`). Unlike `lookupModelRate`, it does no case folding or other
 * normalization, so a custom ID that merely prices like a known model is not
 * treated as that model.
 */
export function isBundledModelId(
  modelId: string,
  snapshot: PricingSnapshot = DEFAULT_PRICING_SNAPSHOT,
): boolean {
  const isKey = (key: string): boolean =>
    Object.hasOwn(snapshot.models, key) ||
    (snapshot.aliases !== undefined && Object.hasOwn(snapshot.aliases, key));
  if (isKey(modelId)) return true;
  return DATED_TAIL_PATTERNS.some((pattern) => {
    const base = modelId.replace(pattern, "");
    return base !== modelId && isKey(base);
  });
}

/**
 * Resolves a model ID to a canonical pricing entry via exact match,
 * normalized match, alias match, dot/dash variant match, or longest
 * bounded prefix match.
 */
export function lookupModelRate(
  modelId: string,
  snapshot: PricingSnapshot = DEFAULT_PRICING_SNAPSHOT,
): ResolvedModelRate | null {
  if (modelId.length === 0) {
    return null;
  }

  const exact = resolveDirectOrAlias(modelId, snapshot);
  if (exact !== null) {
    return exact;
  }

  const normalized = normalizeModelId(modelId);
  if (normalized.length === 0) {
    return null;
  }

  const direct = resolveDirectOrAlias(normalized, snapshot);
  if (direct !== null) {
    return direct;
  }

  const variants = buildDotDashVariants(normalized);
  for (const variant of variants) {
    const variantMatch = resolveDirectOrAlias(variant, snapshot);
    if (variantMatch !== null) {
      return variantMatch;
    }
  }

  return resolveBoundedPrefix(normalized, [normalized, ...variants], snapshot);
}

/**
 * Calculates API-equivalent token cost and cache savings in USD.
 * `reasoningTokens` is already a subset of `outputTokens` and is never billed separately.
 */
export function calculateTokenCost(
  tokens: NormalizedTokens,
  modelId: string,
  snapshot: PricingSnapshot = DEFAULT_PRICING_SNAPSHOT,
): CostEstimate | null {
  const resolved = lookupModelRate(modelId, snapshot);
  if (resolved === null) {
    return null;
  }

  const { rate, canonicalModel, pricingVersion } = resolved;

  const costUsd =
    (tokens.uncachedInputTokens * rate.inputPerMillion +
      tokens.cachedInputTokens * rate.cachedInputPerMillion +
      tokens.cacheCreationTokens * rate.cacheCreationPerMillion +
      tokens.outputTokens * rate.outputPerMillion) /
    1_000_000;

  const cacheSavingsUsd = Math.max(
    0,
    (tokens.cachedInputTokens *
      (rate.inputPerMillion - rate.cachedInputPerMillion)) /
      1_000_000,
  );

  return {
    costUsd,
    cacheSavingsUsd,
    canonicalModel,
    pricingVersion,
  };
}

/**
 * Aggregates estimated API cost and cache savings across all models in a session.
 * Returns `null` cost fields when no models in the session could be priced.
 */
export function priceSessionModels(
  models: Readonly<Record<string, NormalizedTokens>>,
  snapshot: PricingSnapshot = DEFAULT_PRICING_SNAPSHOT,
): SessionCostResult {
  let totalCostUsd = 0;
  let totalCacheSavingsUsd = 0;
  let pricedCount = 0;
  const unpricedModels: string[] = [];

  for (const [modelId, tokens] of Object.entries(models)) {
    const estimate = calculateTokenCost(tokens, modelId, snapshot);
    if (estimate === null) {
      unpricedModels.push(modelId);
      continue;
    }

    totalCostUsd += estimate.costUsd;
    totalCacheSavingsUsd += estimate.cacheSavingsUsd;
    pricedCount += 1;
  }

  unpricedModels.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));

  if (pricedCount === 0) {
    return {
      costUsd: null,
      cacheSavingsUsd: null,
      pricingVersion: snapshot.pricingVersion,
      unpricedModels,
    };
  }

  return {
    costUsd: totalCostUsd,
    cacheSavingsUsd: totalCacheSavingsUsd,
    pricingVersion: snapshot.pricingVersion,
    unpricedModels,
  };
}
