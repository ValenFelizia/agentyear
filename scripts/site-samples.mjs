// The sample years behind the landing page's playable card, one per persona.
// Each is a set of made-up sessions run through the real aggregation.
import { aggregateRecap } from "../dist/domain/aggregate.js";
import { PERSONA_IDS } from "../dist/domain/types.js";
import { createDemoReport, demoSession, seededRandom } from "../test/fixtures/demo-history.mjs";

const YEAR = 2026;
const DAY = 86_400_000;
const MINUTE = 60_000;
const SATURDAY = 5;

const CLAUDE = { provider: "claude", models: ["claude-opus-5-5", "claude-sonnet-4-6"] };
const CODEX = { provider: "codex", models: ["gpt-6.2-sol", "gpt-6-luna"] };
const ANTIGRAVITY = { provider: "antigravity", models: ["gemini-4-neon", "gemini-4-argon"] };
const OPENCODE = { provider: "opencode", models: ["deepseek-v4.1-flash", "grok-4.7"] };
const PI = { provider: "pi", models: ["claude-sonnet-5-5", "gpt-6.2-sol"] };

/**
 * One habit per persona. `agents` pairs an agent with its percent of the active
 * days; a day belongs to one agent, except that `mixed` percent of days add a
 * second one. `active` says out of 100 how likely a day is to have sessions.
 * `hours`, `sessions` and `minutes` are drawn from evenly. `rush` fills one day
 * and gives it `times` the usual usage. `long` spreads a few longer sessions, in
 * minutes, over the year.
 */
const HABITS = {
  "night-owl": {
    seed: 22,
    agents: [[CODEX, 46], [CLAUDE, 32], [PI, 22]],
    active: () => 58,
    sessions: [3, 6],
    hours: [22, 22, 23, 23, 23, 0, 0, 1, 2, 14, 16, 18, 20, 21],
    minutes: [14, 70],
    output: [22_000, 40_000],
    rush: { day: 291, times: 6 },
  },
  "early-bird": {
    seed: 5,
    agents: [[CLAUDE, 72], [ANTIGRAVITY, 28]],
    active: (_day, weekday) => (weekday < SATURDAY ? 74 : 22),
    sessions: [2, 5],
    hours: [5, 6, 6, 6, 7, 7, 7, 8, 8, 10, 11, 14, 15],
    minutes: [10, 55],
    output: [18_000, 34_000],
    rush: { day: 75, times: 4 },
  },
  "relentless-shipper": {
    seed: 96,
    agents: [[CLAUDE, 55], [CODEX, 45]],
    active: (day) => (day >= 118 && day < 229 ? 100 : 72),
    sessions: [3, 8],
    hours: [9, 10, 11, 13, 14, 15, 16, 17, 18, 20],
    minutes: [12, 58],
    output: [24_000, 46_000],
    rush: { day: 203, times: 6 },
  },
  "weekend-warrior": {
    seed: 67,
    agents: [[ANTIGRAVITY, 58], [CLAUDE, 42]],
    active: (_day, weekday) => (weekday < SATURDAY ? 13 : 84),
    sessions: [2, 6],
    hours: [10, 11, 12, 14, 15, 16, 17, 19, 21],
    minutes: [18, 74],
    output: [20_000, 38_000],
    mixed: 24,
  },
  marathoner: {
    seed: 42,
    agents: [[CLAUDE, 61], [CODEX, 39]],
    active: (_day, weekday) => (weekday < SATURDAY ? 62 : 30),
    sessions: [1, 2],
    hours: [9, 10, 11, 13, 14, 15],
    minutes: [52, 178],
    output: [70_000, 150_000],
    rush: { day: 138, times: 5 },
    long: [341, 566, 262, 377, 431, 251, 318, 296, 408],
  },
  sprinter: {
    seed: 10,
    agents: [[OPENCODE, 38], [CODEX, 34], [ANTIGRAVITY, 28]],
    active: (_day, weekday) => (weekday < SATURDAY ? 66 : 24),
    sessions: [5, 18],
    hours: [9, 10, 11, 12, 14, 15, 16, 17, 18],
    minutes: [2, 11],
    output: [3_000, 9_000],
  },
  "pit-crew": {
    seed: 31,
    agents: [[CLAUDE, 58], [CODEX, 42]],
    active: (_day, weekday) => (weekday < SATURDAY ? 68 : 28),
    sessions: [2, 5],
    hours: [9, 10, 11, 13, 14, 15, 16, 17, 19],
    minutes: [18, 52],
    output: [22_000, 42_000],
    toolCounts: [0, 3, 7, 14, 16, 24, 32, 41, 58, 76, 118],
    rush: { day: 164, times: 5 },
  },
  "the-dispatcher": {
    seed: 53,
    agents: [[CODEX, 74], [CLAUDE, 26]],
    active: (_day, weekday) => (weekday < SATURDAY ? 64 : 26),
    sessions: [2, 5],
    hours: [9, 10, 11, 13, 14, 15, 16, 17, 18],
    minutes: [16, 56],
    output: [26_000, 48_000],
    codexChildren: [0, 0, 1, 1, 2, 2, 3, 4, 6, 8],
    rush: { day: 245, times: 5 },
  },
  "the-encore": {
    seed: 79,
    agents: [[CLAUDE, 54], [CODEX, 46]],
    active: (day) => (
      [
        [0, 4], [28, 33], [62, 67], [101, 106], [140, 146],
        [184, 189], [226, 231], [268, 273], [312, 317], [359, 364],
      ].some(([start, end]) => day >= start && day <= end)
        ? 100
        : 0
    ),
    sessions: [2, 5],
    hours: [10, 11, 13, 14, 15, 16, 17, 19],
    minutes: [18, 54],
    output: [24_000, 44_000],
  },
  loyalist: {
    seed: 1,
    agents: [[CLAUDE, 95], [CODEX, 5]],
    active: (_day, weekday) => (weekday < SATURDAY ? 63 : 31),
    sessions: [2, 6],
    hours: [9, 10, 11, 13, 14, 15, 16, 17, 20, 22],
    minutes: [12, 64],
    output: [24_000, 44_000],
  },
  "daily-builder": {
    seed: 7,
    agents: [[CODEX, 52], [CLAUDE, 48]],
    active: (_day, weekday) => (weekday < SATURDAY ? 70 : 38),
    sessions: [2, 5],
    hours: [9, 10, 11, 13, 14, 15, 16, 17, 19, 21],
    minutes: [14, 62],
    output: [20_000, 38_000],
    mixed: 26,
  },
};

function sampleSessions({
  seed, agents, active, sessions: perDay, hours, minutes, output,
  mixed = 0, rush, long = [], toolCounts, codexChildren,
}) {
  const random = seededRandom(seed);
  const between = ([low, high]) => low + random(high - low + 1);
  const sessions = [];
  for (let day = 0; day < 365; day += 1) {
    const midnight = Date.UTC(YEAR, 0, 1) + day * DAY;
    const weekday = (new Date(midnight).getUTCDay() + 6) % 7;
    // Every sample covers the whole year, so its first and last day always count.
    const rushing = day === rush?.day;
    if (day > 0 && day < 364 && !rushing && random(100) >= active(day, weekday)) continue;
    let pick = random(100);
    const main = agents.findIndex(([, percent]) => (pick -= percent) < 0);
    const isMixed = random(100) < mixed;
    const times = rushing ? rush.times : 1;
    const today = rushing ? perDay[1] : between(perDay);
    for (let i = 0; i < today; i += 1) {
      const [{ provider, models }] = agents[isMixed && i === 1 ? (main + 1) % agents.length : main];
      const longMinutes = long[(sessions.length - 20) / 30];
      const outputTokens = between(output) * times;
      const calls = toolCounts ? toolCounts[random(toolCounts.length)] : 0;
      const toolCalls = calls > 0
        ? { shell: Math.ceil(calls * 0.4), read: Math.floor(calls * 0.35), edit: Math.max(0, calls - Math.ceil(calls * 0.4) - Math.floor(calls * 0.35)) }
        : {};
      const directChildRunCount = codexChildren && provider === "codex"
        ? codexChildren[random(codexChildren.length)]
        : undefined;
      sessions.push(demoSession({
        id: sessions.length,
        provider,
        model: models[random(9) === 0 ? 1 : 0],
        start: midnight + hours[random(hours.length)] * 60 * MINUTE + random(60) * MINUTE,
        duration: (longMinutes ?? between(minutes)) * MINUTE + random(60) * 1000,
        totals: {
          uncachedInputTokens: outputTokens + random(6_000),
          cachedInputTokens: outputTokens * (24 + random(12)),
          cacheCreationTokens: provider === "claude" ? Math.round(outputTokens * 0.6) : 0,
          outputTokens,
          reasoningTokens: 400,
        },
        toolCalls,
        directChildRunCount,
      }));
    }
  }
  return sessions;
}

function sampleReport(id) {
  // The README and the hero show this one, so it stays the demo report itself.
  if (id === "multi-agent-conductor") return createDemoReport();
  return aggregateRecap({
    year: YEAR,
    sessions: sampleSessions(HABITS[id]),
    hostTimeZone: "UTC",
    generatedAtUtc: `${YEAR}-12-31T23:59:59Z`,
  });
}

/** What the persona cards and the Wrapped beats read, and nothing else. */
function trimReport(report) {
  return {
    year: report.year,
    dateSpan: report.dateSpan,
    totals: { outputTokens: report.totals.outputTokens },
    totalTokens: report.totalTokens,
    sessionCount: report.sessionCount,
    activeDays: report.activeDays,
    longestStreakDays: report.longestStreakDays,
    peakActivityHour: report.peakActivityHour,
    longestStretch: { durationMs: report.longestStretch.durationMs },
    topModel: { model: report.topModel.model, share: report.topModel.share },
    costUsd: report.costUsd,
    cacheSavingsUsd: report.cacheSavingsUsd,
    providers: report.providers.map(({ provider, share, tokens, totalTokens, costUsd, cacheSavingsUsd }) =>
      ({ provider, share, tokens: { outputTokens: tokens.outputTokens }, totalTokens, costUsd, cacheSavingsUsd })),
    models: report.models.slice(0, 3).map(({ model, share }) => ({ model, share })),
    coverage: report.coverage.map(({ provider, earliestDay, latestDay, partial }) =>
      ({ provider, earliestDay, latestDay, partial })),
    notes: report.notes,
    persona: report.persona,
    // The peak hour chart reads its hourly counts from either persona.
    alternatePersona: report.alternatePersona,
  };
}

/**
 * One trimmed report per persona, in `PERSONA_IDS` order. Throws when the
 * sessions earn another persona, or when trimming changed what a card or a
 * Wrapped beat says.
 */
export function createPersonaSamples(CardRenderer, WrappedFlow) {
  return PERSONA_IDS.map((id) => {
    const report = sampleReport(id);
    if (report.persona.id !== id) {
      throw new Error(`The ${id} sample earns ${report.persona.id}. Adjust its habit in scripts/site-samples.mjs.`);
    }
    const trimmed = trimReport(report);
    for (const format of Object.keys(CardRenderer.FORMATS)) {
      const [full, kept] = [report, trimmed].map((r) =>
        JSON.stringify(CardRenderer.buildCard(r, r.persona, false, format, null)));
      if (full !== kept) throw new Error(`Trimming the ${id} sample changed its ${format} card.`);
    }
    const [full, kept] = [report, trimmed].map((r) =>
      JSON.stringify(WrappedFlow.buildWrappedBeats(r, { persona: r.persona, helpers: CardRenderer })));
    if (full !== kept) throw new Error(`Trimming the ${id} sample changed its Wrapped beats.`);
    return trimmed;
  });
}
