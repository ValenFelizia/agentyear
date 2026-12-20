import { priceSessionModels } from "../pricing/pricing.js";
import { aggregateRecap } from "./aggregate.js";
import type {
  NormalizedSessionRecord,
  NormalizedTokens,
  ProviderCoverage,
  ProviderId,
  RecapReport,
} from "./types.js";

/** The sample year bundled with the package and shown by `agentyear --demo` by default. */
export const DEMO_YEAR = 2026;

const DAY = 86_400_000;
const HOUR = 3_600_000;
const MINUTE = 60_000;

interface DemoAgent {
  readonly provider: ProviderId;
  readonly models: readonly [string, string];
}

const AGENTS: readonly DemoAgent[] = [
  { provider: "claude", models: ["claude-opus-5-5", "claude-sonnet-4-6"] },
  { provider: "codex", models: ["gpt-6.2-sol", "gpt-6-luna"] },
  { provider: "antigravity", models: ["gemini-4-neon", "gemini-4-argon"] },
  { provider: "opencode", models: ["deepseek-v4.1-flash", "grok-4.7"] },
];
const FIFTH_AGENT: DemoAgent = { provider: "grok-build", models: ["grok-build-1", "grok-build-1"] };
const NIGHT_HOURS = [22, 22, 22, 23, 23, 0, 1, 2, 3];
const DAY_HOURS = [4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 18, 19, 19, 20, 20, 21, 21, 21];

export function seededRandom(seed: number): (max: number) => number {
  return (max) => {
    seed = (Math.imul(seed, 1_664_525) + 1_013_904_223) >>> 0;
    return Math.floor(seed / 2 ** 32 * max);
  };
}

export interface DemoSessionOptions {
  readonly id: number;
  readonly provider: ProviderId;
  readonly model: string;
  readonly start: number;
  readonly duration: number;
  readonly totals: NormalizedTokens;
  readonly toolCalls?: Readonly<Record<string, number>>;
  readonly directChildRunCount?: number;
}

/** One priced sample session. Its whole usage counts on the day it started. */
export function demoSession({
  id,
  provider,
  model,
  start,
  duration,
  totals,
  toolCalls = {},
  directChildRunCount,
}: DemoSessionOptions): NormalizedSessionRecord {
  const startedAt = new Date(start);
  const localDay = startedAt.toISOString().slice(0, 10);
  const models = { [model]: totals };
  const { costUsd, cacheSavingsUsd, pricingVersion } = priceSessionModels(models);
  const behavior = {
    toolCalls,
    peakLocalHour: startedAt.getUTCHours(),
    messageCount: 4,
    durationMs: duration,
  };
  return {
    schemaVersion: 1,
    hostId: "demo",
    hostTimeZone: "UTC",
    provider,
    source: provider,
    sessionId: `demo-${id}`,
    ...(directChildRunCount === undefined ? {} : { run: { ancestorIds: [], directChildRunCount } }),
    workspaceHash: null,
    startedAtUtc: startedAt.toISOString(),
    endedAtUtc: new Date(start + duration).toISOString(),
    localDay,
    dailyTokens: {
      [localDay]: totals.uncachedInputTokens + totals.cachedInputTokens + totals.cacheCreationTokens + totals.outputTokens,
    },
    activeDurationMs: duration,
    primaryModel: model,
    models,
    totals,
    tokenDefinitionApplied: provider === "codex" ? "openai-inclusive" : "anthropic-split",
    costUsd,
    cacheSavingsUsd,
    pricingVersion,
    behavior,
  };
}

export interface CreateDemoReportOptions {
  /** Sample year to generate; defaults to `DEMO_YEAR`. */
  readonly year?: number | undefined;
  readonly claudeHistoryFrom?: string | undefined;
  readonly fifthAgent?: boolean | undefined;
}

// fifthAgent adds Grok Build with partial history, the longest coverage the cards must survive.
export function createDemoReport(options: CreateDemoReportOptions = {}): RecapReport {
  const { year = DEMO_YEAR, claudeHistoryFrom, fifthAgent = false } = options;
  const agents = fifthAgent ? [...AGENTS, FIFTH_AGENT] : AGENTS;
  const random = seededRandom(2026);

  const dayCount = Math.round((Date.UTC(year + 1, 0, 1) - Date.UTC(year, 0, 1)) / DAY);
  const sessions: NormalizedSessionRecord[] = [];
  for (let day = 0; day < dayCount; day += 1) {
    const yearBoundary = day === 0 || day === dayCount - 1;
    const streak = day >= 172 && day < 208;
    if (!yearBoundary && !streak && (day % 5 === 1 || day % 5 === 4)) continue;

    const date = new Date(Date.UTC(year, 0, 1) + day * DAY);
    const month = date.getUTCMonth();
    const mixCutoffs = fifthAgent
      ? [45 - month, 70 - month, 88 - month, 96 - month, 100]
      : [49 - month, 76 - month, 95 - month, 100];
    const sessionsToday = 4 + random(4);
    for (let i = 0; i < sessionsToday; i += 1) {
      const mix = random(100);
      const agentIndex = yearBoundary && i < agents.length
        ? i
        : mixCutoffs.findIndex((cutoff) => mix < cutoff);
      const { provider, models: modelNames } = agents[agentIndex]!;
      const model = modelNames[random(6) === 0 ? 1 : 0]!;
      const hours = random(100) < 40 ? NIGHT_HOURS : DAY_HOURS;
      const hour = hours[random(hours.length)]!;
      const start = date.valueOf() + hour * HOUR + random(60) * MINUTE;
      const duration = (sessions.length === 21 ? 408 : 12 + random(24) * 2) * MINUTE;
      const totals: NormalizedTokens = {
        uncachedInputTokens: 32_000 + random(6_000),
        cachedInputTokens: 950_000 + random(90_000),
        cacheCreationTokens: provider === "claude" ? 18_000 : 0,
        outputTokens: 26_000 + random(8_000),
        reasoningTokens: 400,
      };
      sessions.push(demoSession({ id: sessions.length, provider, model, start, duration, totals }));
    }
  }

  const kept = claudeHistoryFrom
    ? sessions.filter((s) => s.provider !== "claude" || s.localDay >= claudeHistoryFrom)
    : sessions;
  const coverage: ProviderCoverage[] = [];
  if (claudeHistoryFrom) {
    coverage.push({
      provider: "claude",
      sources: ["claude"],
      sessionCount: 0,
      earliestDay: null,
      latestDay: null,
      partial: true,
      partialReason: "Older transcripts were pruned",
    });
  }
  if (fifthAgent) {
    coverage.push({
      provider: "grok-build",
      sources: ["grok-build"],
      sessionCount: 0,
      earliestDay: null,
      latestDay: null,
      partial: true,
      partialReason: "Only recent sessions are cached",
    });
  }
  return aggregateRecap({
    year,
    sessions: kept,
    ...(coverage.length > 0 ? { coverage } : {}),
    hostTimeZone: "UTC",
    generatedAtUtc: `${year}-12-31T23:59:59Z`,
  });
}
