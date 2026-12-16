import type {
  NormalizedSessionRecord,
  ProviderCoverage,
  ProviderId,
  SourceId,
} from "../domain/types.js";

export interface ProviderScanOptions {
  readonly roots: readonly string[];
  readonly sinceUtcMs: number;
  readonly untilUtcMs: number;
  readonly hostId: string;
  readonly hostTimeZone: string;
}

export interface ProviderScanResult {
  readonly sessions: readonly NormalizedSessionRecord[];
  /** Individual runs for source precedence and ledger snapshots, when grouped. */
  readonly sessionRuns?: readonly NormalizedSessionRecord[];
  readonly coverage: readonly ProviderCoverage[];
  readonly warnings: readonly string[];
  /** Codex `rate_limits.plan_type` event counts per local month. */
  readonly codexPlanTypes?: Readonly<Record<string, Readonly<Record<string, number>>>>;
}

export interface ProviderAdapter {
  readonly id: SourceId;
  readonly providersCovered: readonly ProviderId[];
  detectRoots(
    env: NodeJS.ProcessEnv,
    homeDir: string,
  ): Promise<readonly string[]>;
  scan(options: ProviderScanOptions): Promise<ProviderScanResult>;
}
