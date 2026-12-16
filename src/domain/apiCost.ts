import type { ProviderId, RecapReport } from "./types.js";

export type ApiCostComparison =
  | { readonly kind: "unpriced" }
  | { readonly kind: "estimate-only"; readonly estimatedUsd: number }
  | {
      readonly kind: "compared";
      readonly estimatedUsd: number;
      readonly cacheReadsAsInputUsd: number;
      readonly differenceUsd: number;
      /** Agents whose cost arrives without a cache split, so both amounts carry it unchanged. */
      readonly reportedCostProviders: readonly ProviderId[];
    };

function finite(value: number | null): value is number {
  return value !== null && Number.isFinite(value);
}

/**
 * The estimated API cost next to the same usage with cache reads billed at the regular input rate.
 * Both sides come from the same priced sessions, so the difference is exactly the cache savings.
 */
export function compareApiCost(
  report: Pick<RecapReport, "costUsd" | "cacheSavingsUsd" | "providers">,
): ApiCostComparison {
  if (!finite(report.costUsd)) {
    return { kind: "unpriced" };
  }
  if (!finite(report.cacheSavingsUsd)) {
    return { kind: "estimate-only", estimatedUsd: report.costUsd };
  }
  return {
    kind: "compared",
    estimatedUsd: report.costUsd,
    cacheReadsAsInputUsd: report.costUsd + report.cacheSavingsUsd,
    differenceUsd: report.cacheSavingsUsd,
    reportedCostProviders: report.providers
      .filter((p) => p.costUsd !== null && p.cacheSavingsUsd === null)
      .map((p) => p.provider),
  };
}
