export const PROVIDER_IDS = [
  "claude",
  "codex",
  "opencode",
  "antigravity",
] as const;

export type ProviderId = (typeof PROVIDER_IDS)[number];

export type SourceId = ProviderId | "t3-cache";

export type RecordOrigin = "native" | "ledger" | "t3-cache";

export type TokenDefinition = "anthropic-split" | "openai-inclusive";

/**
 * Normalized token counts where the four primary categories are mutually
 * exclusive, and `reasoningTokens` is a subset of `outputTokens`.
 */
export interface NormalizedTokens {
  readonly uncachedInputTokens: number;
  readonly cachedInputTokens: number;
  readonly cacheCreationTokens: number;
  readonly outputTokens: number;
  readonly reasoningTokens: number;
}

export interface BehavioralSignals {
  readonly toolCalls: Readonly<Record<string, number>>;
  /** Elapsed span retained for v1 ledger compatibility. */
  readonly durationMs: number | null;
  readonly messageCount: number;
  readonly peakLocalHour: number;
}

/**
 * Primary unit of storage and deduplication.
 * Unique key: (hostId, provider, sessionId).
 */
export interface NormalizedSessionRecord {
  readonly schemaVersion: 1;
  readonly hostId: string;
  readonly hostTimeZone: string;
  readonly provider: ProviderId;
  readonly source: SourceId;
  readonly sessionId: string;
  readonly workspaceHash: string | null;
  readonly startedAtUtc: string;
  readonly endedAtUtc: string;
  /** Omitted for legacy rows and sessions with fewer than two activity timestamps. */
  readonly activeDurationMs?: number;
  readonly localDay: string;
  readonly primaryModel: string;
  readonly models: Readonly<Record<string, NormalizedTokens>>;
  readonly totals: NormalizedTokens;
  readonly tokenDefinitionApplied: TokenDefinition;
  readonly costUsd: number | null;
  readonly cacheSavingsUsd: number | null;
  readonly pricingVersion: string;
  readonly behavior: BehavioralSignals | null;
}

export interface ProviderCoverage {
  readonly provider: ProviderId;
  readonly sources: readonly SourceId[];
  readonly sessionCount: number;
  readonly earliestDay: string | null;
  readonly latestDay: string | null;
  readonly partial: boolean;
  readonly partialReason: string | null;
}

export interface ModelSummary {
  readonly model: string;
  readonly primaryProvider: ProviderId;
  readonly tokens: NormalizedTokens;
  readonly totalTokens: number;
  /** Fraction of the report's output tokens. */
  readonly share: number;
  readonly sessionCount: number;
}

export interface ProviderSummary {
  readonly provider: ProviderId;
  readonly tokens: NormalizedTokens;
  readonly totalTokens: number;
  /** Fraction of the report's output tokens. */
  readonly share: number;
  readonly sessionCount: number;
  readonly costUsd: number | null;
  readonly cacheSavingsUsd: number | null;
  readonly coverage: ProviderCoverage;
}

export interface PeakDaySummary {
  readonly localDay: string;
  readonly totalTokens: number;
  readonly outputTokens: number;
  readonly sessionCount: number;
}

export interface LongestSessionSummary {
  readonly sessionId: string;
  readonly provider: ProviderId;
  readonly primaryModel: string;
  readonly localDay: string;
  readonly durationMs: number;
  readonly outputTokens: number;
}

export interface ToolUsageSummary {
  readonly name: string;
  readonly calls: number;
}

export const PERSONA_IDS = [
  "multi-agent-conductor",
  "night-owl",
  "early-bird",
  "relentless-shipper",
  "weekend-warrior",
  "marathoner",
  "sprinter",
  "loyalist",
  "daily-builder",
] as const;

export type PersonaId = (typeof PERSONA_IDS)[number];

/** The series one persona's evidence chart draws, discriminated by chart kind. */
export type PersonaEvidence =
  | {
      readonly kind: "agent-months";
      /** Providers in output-share order; columns of `monthlyOutputTokens`. */
      readonly providers: readonly ProviderId[];
      /** Twelve rows (Jan..Dec) of output tokens per provider. */
      readonly monthlyOutputTokens: readonly (readonly number[])[];
    }
  | {
      readonly kind: "hours";
      /** Sessions by local start hour, 0..23. */
      readonly sessionsByHour: readonly number[];
      readonly highlightHours: readonly number[];
    }
  | {
      readonly kind: "streak-grid";
      readonly year: number;
      /** Output tokens per day, or null when there were no sessions. Index 0 = Jan 1. */
      readonly dailyOutputTokens: readonly (number | null)[];
      /** Days after this index have not happened yet. */
      readonly lastDayIndex: number;
      readonly streakStartIndex: number;
      readonly streakEndIndex: number;
    }
  | {
      readonly kind: "weekdays";
      /** Active days per weekday, Monday first. */
      readonly activeDaysByWeekday: readonly number[];
    }
  | {
      readonly kind: "longest-sessions";
      /** Active durations of up to ten sessions, longest first. */
      readonly durationsMs: readonly number[];
      readonly highlightAboveMs: number;
    }
  | {
      readonly kind: "sessions-per-day";
      /** Active days by session count; index i = i + 1 sessions, last bucket open-ended. */
      readonly activeDaysBySessionCount: readonly number[];
      readonly highlightFrom: number;
    }
  | {
      readonly kind: "agent-models";
      readonly provider: ProviderId;
      /** Top models within the provider; `share` is of that provider's output. */
      readonly models: readonly { readonly model: string; readonly share: number }[];
    }
  | {
      readonly kind: "day-grid";
      readonly year: number;
      /** Output tokens per day, or null when there were no sessions. Index 0 = Jan 1. */
      readonly dailyOutputTokens: readonly (number | null)[];
      /** Days after this index have not happened yet. */
      readonly lastDayIndex: number;
    };

export interface PersonaResult {
  readonly id: PersonaId;
  readonly title: string;
  /** One sentence citing the number the persona rests on. */
  readonly line: string;
  readonly accent: string;
  readonly evidence: PersonaEvidence;
}

export interface DateSpan {
  readonly earliestDay: string | null;
  readonly latestDay: string | null;
}

export interface RecapReport {
  readonly year: number;
  readonly generatedAtUtc: string;
  readonly hostTimeZone: string;
  readonly dateSpan: DateSpan;
  readonly totals: NormalizedTokens;
  readonly totalTokens: number;
  readonly costUsd: number | null;
  readonly cacheSavingsUsd: number | null;
  readonly unpricedSessionCount: number;
  readonly topUnpricedModels: readonly string[];
  readonly sessionCount: number;
  readonly activeDays: number;
  readonly longestStreakDays: number;
  readonly currentStreakDays: number;
  readonly monthlyTokens: readonly number[];
  readonly monthlyOutputTokens: readonly number[];
  readonly peakMonthIndex: number | null;
  readonly peakDay: PeakDaySummary | null;
  readonly peakLocalHour: number | null;
  readonly longestSession: LongestSessionSummary | null;
  readonly topTools: readonly ToolUsageSummary[];
  readonly topModel: ModelSummary | null;
  readonly models: readonly ModelSummary[];
  readonly providers: readonly ProviderSummary[];
  readonly coverage: readonly ProviderCoverage[];
  readonly persona: PersonaResult;
  /** The runner-up qualifying persona, if any. */
  readonly alternatePersona: PersonaResult | null;
  readonly hasPartialCoverage: boolean;
}
