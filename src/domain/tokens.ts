import { formatLocalDay } from "./normalize.js";
import type { NormalizedTokens } from "./types.js";

export const EMPTY_TOKENS: NormalizedTokens = Object.freeze({
  uncachedInputTokens: 0,
  cachedInputTokens: 0,
  cacheCreationTokens: 0,
  outputTokens: 0,
  reasoningTokens: 0,
});

export function sumTokens(
  a: NormalizedTokens,
  b: NormalizedTokens,
): NormalizedTokens {
  return {
    uncachedInputTokens: a.uncachedInputTokens + b.uncachedInputTokens,
    cachedInputTokens: a.cachedInputTokens + b.cachedInputTokens,
    cacheCreationTokens: a.cacheCreationTokens + b.cacheCreationTokens,
    outputTokens: a.outputTokens + b.outputTokens,
    reasoningTokens: a.reasoningTokens + b.reasoningTokens,
  };
}

/**
 * Total billable/processed tokens across the four mutually exclusive buckets.
 * Excludes `reasoningTokens` because it is a subset of `outputTokens`.
 */
export function totalTokenCount(tokens: NormalizedTokens): number {
  return (
    tokens.uncachedInputTokens +
    tokens.cachedInputTokens +
    tokens.cacheCreationTokens +
    tokens.outputTokens
  );
}

/**
 * Buckets processed tokens by the host-local day each usage event happened.
 * Events without a request timestamp (none, or only an estimated one) are left
 * out, so they stay unattributed.
 * Returns undefined when no event could be dated.
 */
export function dailyTokensByLocalDay(
  usage: readonly {
    readonly atMs: number | null;
    readonly estimatedTime?: boolean;
    readonly tokens: NormalizedTokens;
  }[],
  hostTimeZone: string,
): Record<string, number> | undefined {
  const byDay: Record<string, number> = {};
  let dated = false;
  for (const entry of usage) {
    const tokens = totalTokenCount(entry.tokens);
    if (entry.atMs === null || entry.estimatedTime === true || !Number.isFinite(entry.atMs) || !(tokens > 0)) {
      continue;
    }
    let day: string;
    try {
      day = formatLocalDay(new Date(entry.atMs), hostTimeZone);
    } catch {
      continue;
    }
    byDay[day] = (byDay[day] ?? 0) + tokens;
    dated = true;
  }
  return dated ? byDay : undefined;
}

/** Adds per-day token maps; undefined when none of them has a dated day. */
export function sumDailyTokens(
  maps: readonly (Readonly<Record<string, number>> | undefined)[],
): Record<string, number> | undefined {
  const byDay: Record<string, number> = {};
  let dated = false;
  for (const map of maps) {
    for (const [day, tokens] of Object.entries(map ?? {})) {
      byDay[day] = (byDay[day] ?? 0) + tokens;
      dated = true;
    }
  }
  return dated ? byDay : undefined;
}
