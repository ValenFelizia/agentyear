export const PROVIDER_IDS = [
  "claude",
  "codex",
  "opencode",
  "antigravity",
  "pi",
  "grok-build",
  "grok-bot",
  "copilot",
  "droid",
  "hermes",
  "cursor",
  "muse",
  "devin",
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

declare const peakActivityHourBrand: unique symbol;
declare const peakStartHourBrand: unique symbol;

/** 0..23 local hour with the most message activity (weighted by session message count). */
export type PeakActivityHour = number & {
  readonly [peakActivityHourBrand]: "PeakActivityHour";
};

/** 0..23 local hour when the most sessions started. */
export type PeakStartHour = number & {
  readonly [peakStartHourBrand]: "PeakStartHour";
};

export interface BehavioralSignals {
  readonly toolCalls: Readonly<Record<string, number>>;
  readonly messageCount: number;
  readonly peakLocalHour: number;
}

export type ActivitySpan = readonly [startMs: number, endMs: number];

export interface SessionRun {
  /** Provider-native IDs ordered from closest parent to furthest known ancestor. */
  readonly ancestorIds: readonly string[];
  /** Connected activity under the idle-gap rule, including isolated timestamps. */
  readonly activitySpans?: readonly ActivitySpan[];
  /** Activity from archived children that had no usage or tool calls. */
  readonly childActivitySpans?: readonly ActivitySpan[];
  /**
   * Direct child runs launched by this root session in this record's local year
   * (currently measured for Codex via `source.subagent.thread_spawn`).
   * Omitted when unknown (e.g. older records or sources without spawn tracking).
   */
  readonly directChildRunCount?: number;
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
  /** Optional v1 ledger extension for providers that record subagent runs. */
  readonly run?: SessionRun;
  /** The harness recorded session activity without metered usage. */
  readonly usageUnavailable?: true;
  readonly workspaceHash: string | null;
  readonly startedAtUtc: string;
  readonly endedAtUtc: string;
  /** Omitted for legacy rows and sessions with fewer than two activity timestamps. */
  readonly activeDurationMs?: number;
  readonly localDay: string;
  /**
   * Optional v1 ledger extension: processed tokens (`totalTokenCount`) per
   * host-local day `YYYY-MM-DD` of the usage events that carried a timestamp.
   * The values sum to at most the processed total; the rest is unattributed.
   * Omitted for legacy rows and usage with no timestamps.
   */
  readonly dailyTokens?: Readonly<Record<string, number>>;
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
  /**
   * Processed tokens per local day of the recap year. Index 0 = Jan 1. Dated
   * usage lands on the day it happened; unattributed usage on its session's
   * start day, so the days sum to `totalTokens`.
   */
  readonly dailyTokens: readonly number[];
  /** Fraction of the report's output tokens. */
  readonly share: number;
  readonly sessionCount: number;
  /** Sessions whose cost is unknown, so `costUsd` understates this provider. */
  readonly unpricedSessionCount: number;
  readonly costUsd: number | null;
  readonly cacheSavingsUsd: number | null;
  readonly coverage: ProviderCoverage;
}

/**
 * Processed tokens over one ISO week (Monday to Sunday, `2026-W01`) or one
 * calendar month (`2026-01`) of local days in the host time zone, summed from
 * `ProviderSummary.dailyTokens`. Only days inside the recap year count, so the
 * first and last ISO weeks can be shorter than seven days. Edge weeks keep
 * their ISO week-numbering year label (a 2027 report opens with `2026-W53`),
 * so join reports across years on `startDay`, not `period`.
 */
export interface PeriodTokens {
  readonly period: string;
  readonly startDay: string;
  readonly endDay: string;
  readonly totalTokens: number;
  /** Every provider in `providers`, zero when it had no sessions in the period. */
  readonly providerTokens: Readonly<Partial<Record<ProviderId, number>>>;
  /**
   * Providers with `coverage[].partial` whose `earliestDay` falls after this
   * period's `startDay`: agentyear is missing their history for at least part
   * of the period. Omitted when empty.
   */
  readonly partialProviders?: readonly ProviderId[];
}

/**
 * Splits the recap's processed tokens into usage with a timestamp, bucketed by
 * the local day it happened, and usage with none (legacy ledger rows, sources
 * without per-event times). `attributedTokens + unattributedTokens` equals
 * `RecapReport.totalTokens`.
 */
export interface DailyAttribution {
  readonly attributedTokens: number;
  readonly unattributedTokens: number;
  /** Days of the recap year with positive dated usage. */
  readonly attributedDays: number;
}

export interface DailyPeakSummary {
  readonly localDay: string;
  /** Dated processed tokens on `localDay`. */
  readonly totalTokens: number;
  /** Median of the days with positive dated usage; null below `MIN_COMPARABLE_DAYS`. */
  readonly typicalDayTokens: number | null;
  /** `totalTokens / typicalDayTokens`; null when there is no typical day. */
  readonly ratio: number | null;
  readonly comparableDays: number;
  /**
   * `highest-observed` when some usage is unattributed or an agent's history is
   * partial, so a busier day may be missing; `record` otherwise.
   */
  readonly qualifier: "record" | "highest-observed";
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
  "pit-crew",
  "the-dispatcher",
  "the-encore",
  "loyalist",
  "daily-builder",
] as const;

export type PersonaId = (typeof PERSONA_IDS)[number];

/** The series one persona's evidence chart draws, discriminated by chart kind. */
export type PersonaEvidence =
  | {
      readonly kind: "multi-agent-days";
      readonly year: number;
      /** Distinct agents with a session per day. Index 0 = Jan 1. */
      readonly dailyAgentCounts: readonly number[];
      /** Days after this index have not happened yet. */
      readonly lastDayIndex: number;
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
      /** Output tokens attributed to session starts. Index 0 = Jan 1. */
      readonly dailyOutputTokens: readonly (number | null)[];
      readonly dailyActive?: readonly boolean[];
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
      readonly kind: "tool-calls-per-session";
      /** Session counts per tool-call bucket (0, 1–4, 5–9, 10–19, 20–49, 50–99, 100+). */
      readonly buckets: readonly { readonly label: string; readonly sessions: number }[];
      /** Buckets at and above this index count as tool-heavy (20+ tool calls). */
      readonly highlightFromIndex: number;
      /** Sessions with recorded tool-call data (`behavior !== null`). */
      readonly measuredSessions: number;
    }
  | {
      readonly kind: "return-grid";
      readonly year: number;
      /** Output tokens attributed to session starts. Index 0 = Jan 1. */
      readonly dailyOutputTokens: readonly (number | null)[];
      readonly dailyActive?: readonly boolean[];
      /** Days after this index have not happened yet. */
      readonly lastDayIndex: number;
      /** Active day indices (0 = Jan 1) following 7+ full inactive days. */
      readonly returnDayIndices: readonly number[];
    }
  | {
      readonly kind: "child-runs-per-session";
      /** Codex sessions grouped by direct child-run count (0, 1, 2–4, 5+). */
      readonly buckets: readonly { readonly label: string; readonly sessions: number }[];
      /** Buckets at and above this index count as delegated (2+ child runs). */
      readonly highlightFromIndex: number;
      /** Codex sessions with a measured direct child-run count. */
      readonly measuredSessions: number;
    }
  | {
      readonly kind: "day-grid";
      readonly year: number;
      /** Output tokens attributed to session starts. Index 0 = Jan 1. */
      readonly dailyOutputTokens: readonly (number | null)[];
      readonly dailyActive?: readonly boolean[];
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

export interface PersonaScore {
  readonly id: PersonaId;
  readonly qualified: boolean;
  readonly value?: number;
  readonly threshold?: number;
  readonly full?: number;
  readonly score?: number;
}

export interface PersonaRunnerUp {
  readonly id: PersonaId;
  readonly title: string;
  readonly accent: string;
  /** Runner-up score as a share of the winner's, floored and kept within 1..99. */
  readonly closenessPercent: number;
}

export const NOTE_IDS = [
  "multi-agent-days",
  "peak-vs-typical",
  "concentration",
  "model-loyalty",
  "model-hopper",
  "subscription-roi",
] as const;

export type NoteId = (typeof NOTE_IDS)[number];

/** One short fact with a real number behind it. */
export interface Note {
  readonly id: NoteId;
  /** One sentence citing `value`. */
  readonly line: string;
  readonly value: number;
  /** 0..1, comparable across notes; higher is more remarkable. */
  readonly strength: number;
  /** The persona whose own line already states this fact. */
  readonly restates?: PersonaId;
  /** The line rests on USD amounts, so Hide USD drops it. */
  readonly citesUsd?: true;
}

export interface DateSpan {
  readonly earliestDay: string | null;
  readonly latestDay: string | null;
}

/** A calendar month in the host time zone, `YYYY-MM`. */
export type LocalMonth = string;

/** A plan the user confirmed, as kept in their local agentyear config. */
export interface PlanEntry {
  readonly planId: string;
  /** The months counted as paid, sorted, all inside one calendar year. */
  readonly months: readonly LocalMonth[];
  readonly monthlyUsd: number;
}

export type PlanSource = "codex-logs" | "claude-account";

/** A detected plan. It never changes the card until the user confirms it. */
export interface PlanSuggestion {
  readonly planId: string;
  readonly source: PlanSource;
  /** Months the plan's agent was active, sorted. */
  readonly months: readonly LocalMonth[];
  /** Months whose tier was carried over from the nearest month that recorded one. */
  readonly inferredMonths: readonly LocalMonth[];
}

export interface SubscriptionRoiPlan extends PlanEntry {
  readonly label: string;
  readonly paidUsd: number;
}

/** What confirmed plans cost next to the same usage at API list prices. */
export interface SubscriptionRoi {
  readonly paidUsd: number;
  /** The report's estimated API cost. */
  readonly apiValueUsd: number;
  /** `apiValueUsd / paidUsd`. */
  readonly multiple: number;
  readonly plans: readonly SubscriptionRoiPlan[];
  /** When the plan list prices were checked, `YYYY-MM`. */
  readonly pricesAsOf: string;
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
  /** @deprecated Use byMonth, whose totals it repeats. */
  readonly monthlyTokens: readonly number[];
  /**
   * Output tokens by the month each session started in. Usage carries no
   * per-day output split, so unlike `monthlyTokens` it does not follow dated days.
   */
  readonly monthlyOutputTokens: readonly number[];
  readonly peakMonthIndex: number | null;
  /**
   * A zero before a provider's `earliestDay` alone can mean the user simply had
   * not started yet. Missing history is flagged by `partialProviders`, from
   * `coverage[].partial` and `partialReason`.
   */
  readonly byWeek: readonly PeriodTokens[];
  readonly byMonth: readonly PeriodTokens[];
  readonly dailyAttribution: DailyAttribution;
  /** Busiest local day by dated usage; null when no usage carries a timestamp. */
  readonly dailyPeak: DailyPeakSummary | null;
  readonly peakActivityHour: PeakActivityHour | null;
  readonly peakStartHour: PeakStartHour | null;
  readonly longestSession: LongestSessionSummary | null;
  readonly longestStretch: LongestSessionSummary | null;
  readonly topTools: readonly ToolUsageSummary[];
  readonly topModel: ModelSummary | null;
  readonly models: readonly ModelSummary[];
  readonly providers: readonly ProviderSummary[];
  readonly coverage: readonly ProviderCoverage[];
  readonly persona: PersonaResult;
  /** The runner-up qualifying persona, if any. */
  readonly alternatePersona: PersonaResult | null;
  readonly personaScores: readonly PersonaScore[];
  /** Up to two qualifying personas after the winner, in rank order. */
  readonly runnersUp: readonly PersonaRunnerUp[];
  /** Every qualifying note, strongest first. */
  readonly notes: readonly Note[];
  /** The strongest note that does not restate `persona`; null when none qualifies. */
  readonly selectedNote: Note | null;
  readonly hasPartialCoverage: boolean;
  /** Detected plans for the recap year, confirmed or not. */
  readonly planSuggestions: readonly PlanSuggestion[];
  /** Null until the user confirms a paid plan and the usage has an API estimate. */
  readonly subscriptionRoi: SubscriptionRoi | null;
  /** Present only when the report was built from bundled sample data (`--demo`). */
  readonly demo?: true;
}
