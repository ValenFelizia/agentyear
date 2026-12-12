import { describe, expect, it } from "vitest";
import {
  aggregateRecap,
  computeStreaks,
  MIN_COMPARABLE_DAYS,
} from "../../src/domain/aggregate.js";
import { displayModelName } from "../../src/domain/modelName.js";
import { dailyTokensByLocalDay, EMPTY_TOKENS } from "../../src/domain/tokens.js";
import type {
  BehavioralSignals,
  NormalizedSessionRecord,
  NormalizedTokens,
  ProviderCoverage,
  ProviderId,
  SourceId,
} from "../../src/domain/types.js";

function makeTokens(
  overrides: Partial<NormalizedTokens> = {},
): NormalizedTokens {
  return {
    ...EMPTY_TOKENS,
    ...overrides,
  };
}

interface SessionOverrides {
  readonly hostId?: string;
  readonly hostTimeZone?: string;
  readonly provider?: ProviderId;
  readonly source?: SourceId;
  readonly sessionId?: string;
  readonly startedAtUtc?: string;
  readonly localDay?: string;
  readonly primaryModel?: string;
  readonly models?: Readonly<Record<string, NormalizedTokens>>;
  readonly totals?: NormalizedTokens;
  readonly costUsd?: number | null;
  readonly cacheSavingsUsd?: number | null;
  readonly activeDurationMs?: number;
  readonly dailyTokens?: Readonly<Record<string, number>>;
  readonly behavior?: BehavioralSignals | null;
}

function makeSession(overrides: SessionOverrides = {}): NormalizedSessionRecord {
  const provider = overrides.provider ?? "claude";
  const primaryModel = overrides.primaryModel ?? "claude-sonnet-4-5";
  const totals =
    overrides.totals ??
    makeTokens({
      uncachedInputTokens: 1_000,
      cachedInputTokens: 500,
      cacheCreationTokens: 100,
      outputTokens: 400,
      reasoningTokens: 100,
    });
  const localDay = overrides.localDay ?? "2026-06-15";

  return {
    schemaVersion: 1,
    hostId: overrides.hostId ?? "host-1",
    hostTimeZone: overrides.hostTimeZone ?? "America/Argentina/Buenos_Aires",
    provider,
    source: overrides.source ?? provider,
    sessionId: overrides.sessionId ?? "sess-1",
    workspaceHash: "abc123",
    startedAtUtc: overrides.startedAtUtc ?? `${localDay}T12:00:00.000Z`,
    endedAtUtc: `${localDay}T12:30:00.000Z`,
    ...(overrides.activeDurationMs === undefined
      ? {}
      : { activeDurationMs: overrides.activeDurationMs }),
    localDay,
    ...(overrides.dailyTokens === undefined ? {} : { dailyTokens: overrides.dailyTokens }),
    primaryModel,
    models: overrides.models ?? { [primaryModel]: totals },
    totals,
    tokenDefinitionApplied:
      provider === "codex" ? "openai-inclusive" : "anthropic-split",
    costUsd: overrides.costUsd === undefined ? 1.25 : overrides.costUsd,
    cacheSavingsUsd:
      overrides.cacheSavingsUsd === undefined ? 0.35 : overrides.cacheSavingsUsd,
    pricingVersion: "litellm-2026-12-06",
    behavior:
      overrides.behavior === undefined
        ? {
            toolCalls: { Read: 3, Edit: 1 },
            messageCount: 10,
            peakLocalHour: 14,
          }
        : overrides.behavior,
  };
}

describe("computeStreaks", () => {
  it("returns zeros for an empty list", () => {
    expect(computeStreaks([])).toEqual({
      longestStreakDays: 0,
      currentStreakDays: 0,
    });
  });

  it("handles a single active day", () => {
    expect(computeStreaks(["2026-07-04"])).toEqual({
      longestStreakDays: 1,
      currentStreakDays: 1,
    });
  });

  it("distinguishes longestStreakDays from currentStreakDays across gaps", () => {
    expect(
      computeStreaks([
        "2026-03-01",
        "2026-03-02",
        "2026-03-03",
        "2026-03-04",
        "2026-03-10",
        "2026-03-11",
      ]),
    ).toEqual({
      longestStreakDays: 4,
      currentStreakDays: 2,
    });
  });

  it("handles leap year Feb 28 -> Feb 29 -> Mar 1 and non-leap Feb 28 -> Mar 1", () => {
    expect(
      computeStreaks(["2024-02-28", "2024-02-29", "2024-03-01"]),
    ).toEqual({
      longestStreakDays: 3,
      currentStreakDays: 3,
    });

    expect(computeStreaks(["2025-02-28", "2025-03-01"])).toEqual({
      longestStreakDays: 2,
      currentStreakDays: 2,
    });
  });

  it("handles month, year, and DST boundary transitions without off-by-one errors", () => {
    expect(
      computeStreaks([
        "2025-12-30",
        "2025-12-31",
        "2026-01-01",
        "2026-01-02",
      ]),
    ).toEqual({
      longestStreakDays: 4,
      currentStreakDays: 4,
    });

    // US DST spring-forward (2026-03-08) and fall-back (2026-11-01)
    expect(
      computeStreaks([
        "2026-03-07",
        "2026-03-08",
        "2026-03-09",
        "2026-10-31",
        "2026-11-01",
        "2026-11-02",
        "2026-11-03",
      ]),
    ).toEqual({
      longestStreakDays: 4,
      currentStreakDays: 4,
    });
  });
});

describe("aggregateRecap", () => {
  it.each([
    { year: 2027, count: 53, first: "2026-W53", last: "2027-W52" },
    { year: 2025, count: 53, first: "2025-W01", last: "2026-W01" },
    { year: 2026, count: 53, first: "2026-W01", last: "2026-W53" },
  ])("labels $year ISO weeks from $first to $last", ({ year, count, first, last }) => {
    const { byWeek } = aggregateRecap({
      year,
      hostTimeZone: "UTC",
      sessions: [],
      generatedAtUtc: `${year}-12-31T20:00:00.000Z`,
    });
    expect(byWeek).toHaveLength(count);
    expect(byWeek[0]).toMatchObject({ period: first, startDay: `${year}-01-01` });
    expect(byWeek.at(-1)).toMatchObject({ period: last, endDay: `${year}-12-31` });
  });

  it("produces an empty year report with all nulls, zeros, and the fallback persona", () => {
    const report = aggregateRecap({
      year: 2026,
      hostTimeZone: "UTC",
      sessions: [],
      generatedAtUtc: "2026-12-06T20:00:00.000Z",
    });

    const { persona, byWeek, byMonth, ...rest } = report;
    expect(byWeek).toHaveLength(53);
    expect(byMonth).toHaveLength(12);
    expect([...byWeek, ...byMonth].every((b) => b.totalTokens === 0)).toBe(true);
    expect(persona).toMatchObject({
      id: "daily-builder",
      line: "No sessions recorded in 2026 yet.",
      evidence: { kind: "day-grid", lastDayIndex: 339 },
    });
    expect(rest).toEqual({
      year: 2026,
      generatedAtUtc: "2026-12-06T20:00:00.000Z",
      hostTimeZone: "UTC",
      dateSpan: { earliestDay: null, latestDay: null },
      totals: EMPTY_TOKENS,
      totalTokens: 0,
      costUsd: null,
      cacheSavingsUsd: null,
      unpricedSessionCount: 0,
      topUnpricedModels: [],
      sessionCount: 0,
      activeDays: 0,
      longestStreakDays: 0,
      currentStreakDays: 0,
      monthlyTokens: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
      monthlyOutputTokens: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
      peakMonthIndex: null,
      dailyAttribution: { attributedTokens: 0, unattributedTokens: 0, attributedDays: 0 },
      dailyPeak: null,
      peakActivityHour: null,
      peakStartHour: null,
      longestSession: null,
      longestStretch: null,
      topTools: [],
      topModel: null,
      models: [],
      providers: [],
      coverage: [],
      alternatePersona: null,
      personaScores: [
        { id: "multi-agent-conductor", qualified: false },
        { id: "night-owl", qualified: false },
        { id: "early-bird", qualified: false },
        {
          id: "relentless-shipper",
          qualified: false,
          value: 0,
          threshold: 30,
          full: 120,
          score: 0,
        },
        { id: "weekend-warrior", qualified: false },
        { id: "marathoner", qualified: false },
        { id: "sprinter", qualified: false },
        { id: "loyalist", qualified: false },
      ],
      runnersUp: [],
      notes: [],
      selectedNote: null,
      hasPartialCoverage: false,
      planSuggestions: [],
      subscriptionRoi: null,
    });
  });

  it("anchors currentStreakDays to asOfLocalDay and ignores malformed localDay records", () => {
    const activeReport = aggregateRecap({
      year: 2026,
      hostTimeZone: "UTC",
      generatedAtUtc: "2026-05-03T12:00:00.000Z",
      sessions: [
        makeSession({ sessionId: "d1", localDay: "2026-05-01" }),
        makeSession({ sessionId: "d2", localDay: "2026-05-02" }),
        makeSession({ sessionId: "bad", localDay: "2026-02-30" }),
      ],
    });

    expect(activeReport.sessionCount).toBe(2);
    expect(activeReport.activeDays).toBe(2);
    expect(activeReport.longestStreakDays).toBe(2);
    expect(activeReport.currentStreakDays).toBe(2);

    const staleReport = aggregateRecap({
      year: 2026,
      hostTimeZone: "UTC",
      generatedAtUtc: "2026-12-06T12:00:00.000Z",
      sessions: [
        makeSession({ sessionId: "d1", localDay: "2026-05-01" }),
        makeSession({ sessionId: "d2", localDay: "2026-05-02" }),
      ],
    });

    expect(staleReport.longestStreakDays).toBe(2);
    expect(staleReport.currentStreakDays).toBe(0);

    const midStreak = computeStreaks(
      [
        "2026-05-01",
        "2026-05-02",
        "2026-05-03",
        "2026-05-04",
        "2026-05-05",
        "2026-05-06",
        "2026-05-07",
        "2026-05-08",
        "2026-05-09",
        "2026-05-10",
      ],
      "2026-05-05",
    );
    expect(midStreak).toEqual({
      longestStreakDays: 10,
      currentStreakDays: 5,
    });

    const invalidAsOfReport = aggregateRecap({
      year: 2026,
      hostTimeZone: "UTC",
      asOfLocalDay: "not-a-date",
      sessions: [
        makeSession({ sessionId: "dec30", localDay: "2026-12-30" }),
        makeSession({ sessionId: "dec31", localDay: "2026-12-31" }),
      ],
    });
    expect(invalidAsOfReport.longestStreakDays).toBe(2);
    expect(invalidAsOfReport.currentStreakDays).toBe(0);
  });

  it("filters out sessions from other years", () => {
    const report = aggregateRecap({
      year: 2026,
      hostTimeZone: "UTC",
      generatedAtUtc: "2026-12-06T20:00:00.000Z",
      sessions: [
        makeSession({
          sessionId: "old-2025",
          localDay: "2025-12-31",
          totals: makeTokens({ uncachedInputTokens: 99_000, outputTokens: 1_000 }),
          costUsd: 50,
        }),
        makeSession({
          sessionId: "in-2026",
          localDay: "2026-04-10",
          totals: makeTokens({ uncachedInputTokens: 1_000, outputTokens: 500 }),
          costUsd: 2.5,
          cacheSavingsUsd: 0.5,
        }),
        makeSession({
          sessionId: "future-2027",
          localDay: "2027-01-01",
          totals: makeTokens({ uncachedInputTokens: 88_000, outputTokens: 2_000 }),
          costUsd: 40,
        }),
      ],
    });

    expect(report.sessionCount).toBe(1);
    expect(report.totalTokens).toBe(1_500);
    expect(report.costUsd).toBe(2.5);
    expect(report.cacheSavingsUsd).toBe(0.5);
    expect(report.dateSpan).toEqual({
      earliestDay: "2026-04-10",
      latestDay: "2026-04-10",
    });
    expect(report.peakMonthIndex).toBe(3); // April -> index 3
  });

  it("aggregates multi-provider totals without double-counting reasoningTokens, costs, months, peakDay, models, and providers", () => {
    const claudeModelA = makeTokens({
      uncachedInputTokens: 2_000,
      cachedInputTokens: 1_000,
      cacheCreationTokens: 500,
      outputTokens: 1_500,
      reasoningTokens: 700, // subset of outputTokens
    });
    const sharedModelClaude = makeTokens({
      uncachedInputTokens: 1_000,
      outputTokens: 500,
    });
    const sharedModelCodex = makeTokens({
      uncachedInputTokens: 1_000,
      outputTokens: 500,
    });
    const codexModelB = makeTokens({
      uncachedInputTokens: 3_000,
      cachedInputTokens: 2_000,
      cacheCreationTokens: 0,
      outputTokens: 1_000,
      reasoningTokens: 600, // subset of outputTokens
    });

    const report = aggregateRecap({
      year: 2026,
      hostTimeZone: "America/Argentina/Buenos_Aires",
      generatedAtUtc: "2026-12-06T20:00:00.000Z",
      sessions: [
        makeSession({
          provider: "claude",
          sessionId: "c1",
          localDay: "2026-02-10",
          primaryModel: "claude-sonnet-4-5",
          models: {
            "claude-sonnet-4-5": claudeModelA,
            "shared-model": sharedModelClaude,
          },
          totals: makeTokens({
            uncachedInputTokens: 3_000,
            cachedInputTokens: 1_000,
            cacheCreationTokens: 500,
            outputTokens: 2_000,
            reasoningTokens: 700,
          }),
          costUsd: 4.5,
          cacheSavingsUsd: 1.2,
        }),
        makeSession({
          provider: "codex",
          sessionId: "x1",
          localDay: "2026-05-01",
          primaryModel: "gpt-5-codex",
          models: {
            "gpt-5-codex": codexModelB,
          },
          totals: codexModelB,
          costUsd: null,
          cacheSavingsUsd: null,
        }),
        makeSession({
          provider: "codex",
          sessionId: "x2",
          localDay: "2026-05-02",
          primaryModel: "shared-model",
          models: {
            "shared-model": sharedModelCodex,
          },
          totals: sharedModelCodex,
          costUsd: 1.5,
          cacheSavingsUsd: 0.3,
        }),
      ],
    });

    // Total tokens: (3000+1000+500+2000) + (3000+2000+0+1000) + (1000+0+0+500) = 6500 + 6000 + 1500 = 14000
    // reasoningTokens = 700 + 600 = 1300 must NOT be added to totalTokens
    expect(report.totals).toEqual({
      uncachedInputTokens: 7_000,
      cachedInputTokens: 3_000,
      cacheCreationTokens: 500,
      outputTokens: 3_500,
      reasoningTokens: 1_300,
    });
    expect(report.totalTokens).toBe(14_000);
    expect(report.costUsd).toBeCloseTo(6.0);
    expect(report.cacheSavingsUsd).toBeCloseTo(1.5);
    expect(report.unpricedSessionCount).toBe(1);
    expect(report.sessionCount).toBe(3);
    expect(report.activeDays).toBe(3);
    expect(report.longestStreakDays).toBe(2);
    expect(report.currentStreakDays).toBe(0);

    // Monthly buckets: Feb (index 1) = 6500 (output 2000), May (index 4) = 7500 (output 1500)
    expect(report.monthlyTokens[1]).toBe(6_500);
    expect(report.monthlyOutputTokens[1]).toBe(2_000);
    expect(report.monthlyTokens[4]).toBe(7_500);
    expect(report.monthlyOutputTokens[4]).toBe(1_500);
    expect(report.peakMonthIndex).toBe(4);

    // No session dates its usage, so there is no daily peak to show.
    expect(report.dailyAttribution).toEqual({ attributedTokens: 0, unattributedTokens: 14_000, attributedDays: 0 });
    expect(report.dailyPeak).toBeNull();

    // Total tokens favor codex (7500 vs 6500) but output favors claude (2000 vs
    // 1500). Rankings follow output because `share` is output share.
    expect(report.providers.map((p) => [p.provider, p.share])).toEqual([
      ["claude", 2_000 / 3_500],
      ["codex", 1_500 / 3_500],
    ]);
    expect(report.providers[0]).toMatchObject({
      provider: "claude",
      totalTokens: 6_500,
      sessionCount: 1,
      costUsd: 4.5,
      cacheSavingsUsd: 1.2,
    });
    expect(report.providers[1]).toMatchObject({
      provider: "codex",
      totalTokens: 7_500,
      sessionCount: 2,
      costUsd: 1.5,
      cacheSavingsUsd: 0.3,
    });

    // gpt-5-codex has the most total tokens (6000) but claude-sonnet-4-5 has the
    // most output (1500), so it is the top model. gpt-5-codex and shared-model
    // tie on output (1000) and break on total tokens (6000 vs 3000).
    // shared-model is tied at 1500 tokens between claude and codex, so the
    // alphabetical tie-break picks "claude" as its primary provider.
    expect(report.topModel?.model).toBe("claude-sonnet-4-5");
    expect(report.models).toEqual([
      {
        model: "claude-sonnet-4-5",
        primaryProvider: "claude",
        tokens: claudeModelA,
        totalTokens: 5_000,
        share: 1_500 / 3_500,
        sessionCount: 1,
      },
      {
        model: "gpt-5-codex",
        primaryProvider: "codex",
        tokens: codexModelB,
        totalTokens: 6_000,
        share: 1_000 / 3_500,
        sessionCount: 1,
      },
      {
        model: "shared-model",
        primaryProvider: "claude",
        tokens: makeTokens({
          uncachedInputTokens: 2_000,
          outputTokens: 1_000,
        }),
        totalTokens: 3_000,
        share: 1_000 / 3_500,
        sessionCount: 2,
      },
    ]);
  });

  it("compares the dated peak with the median day once enough days have dated usage", () => {
    const day = (n: number) => `2026-08-${String(n).padStart(2, "0")}`;
    const tokens = (total: number) => makeTokens({ uncachedInputTokens: total - 100, outputTokens: 100 });
    const sessionsOver = (days: number) => Array.from({ length: days }, (_, i) => makeSession({
      sessionId: `d${i}`,
      hostTimeZone: "UTC",
      localDay: day(i + 1),
      totals: tokens(i === 2 ? 6_000 : 1_000 + i),
      dailyTokens: { [day(i + 1)]: i === 2 ? 6_000 : 1_000 + i },
    }));

    expect(MIN_COMPARABLE_DAYS).toBe(7);
    const sparse = aggregateRecap({ year: 2026, hostTimeZone: "UTC", sessions: sessionsOver(6) });
    expect(sparse.dailyPeak).toEqual({
      localDay: "2026-08-03", totalTokens: 6_000, typicalDayTokens: null, ratio: null,
      comparableDays: 6, qualifier: "record",
    });

    // Seven days: 1000, 1001, 6000, 1003..1006 -> median 1004.
    const seven = aggregateRecap({ year: 2026, hostTimeZone: "UTC", sessions: sessionsOver(7) });
    expect(seven.dailyPeak).toEqual({
      localDay: "2026-08-03", totalTokens: 6_000, typicalDayTokens: 1_004, ratio: 6_000 / 1_004,
      comparableDays: 7, qualifier: "record",
    });

    // Eight days: 1000, 1001, 6000, 1003..1007 -> median of 1004 and 1005.
    const full = aggregateRecap({ year: 2026, hostTimeZone: "UTC", sessions: sessionsOver(8) });
    expect(full.dailyPeak).toMatchObject({ typicalDayTokens: 1_004.5, ratio: 6_000 / 1_004.5, comparableDays: 8 });
  });

  it("splits a session across the days its usage happened and leaves undated usage on its start day", () => {
    const report = aggregateRecap({
      year: 2026,
      hostTimeZone: "UTC",
      sessions: [makeSession({
        sessionId: "overnight",
        localDay: "2026-08-01",
        totals: makeTokens({ uncachedInputTokens: 1_190_000, outputTokens: 10_000 }),
        // 90k has no timestamp; the busiest day, 2025-12-31, falls outside the recap year.
        dailyTokens: { "2026-08-01": 10_000, "2026-08-02": 500_000, "2025-12-31": 600_000 },
      })],
    });

    expect(report.dailyAttribution).toEqual({ attributedTokens: 510_000, unattributedTokens: 690_000, attributedDays: 2 });
    expect(report.dailyPeak).toMatchObject({ localDay: "2026-08-02", totalTokens: 500_000, qualifier: "highest-observed" });
    const daily = report.providers[0]!.dailyTokens;
    expect([daily[212], daily[213]]).toEqual([700_000, 500_000]); // Aug 1 holds its 10k plus the 690k without a day in 2026
  });

  it("puts monthlyTokens and the peak month on the dated days, matching byMonth", () => {
    const report = aggregateRecap({
      year: 2026,
      hostTimeZone: "UTC",
      sessions: [makeSession({
        sessionId: "month-end",
        localDay: "2026-07-31",
        totals: makeTokens({ uncachedInputTokens: 90_000, outputTokens: 10_000 }),
        dailyTokens: { "2026-07-31": 10_000, "2026-08-01": 90_000 },
      })],
    });

    expect(report.monthlyTokens).toEqual(report.byMonth.map((month) => month.totalTokens));
    expect([report.monthlyTokens[6], report.monthlyTokens[7]]).toEqual([10_000, 90_000]);
    expect(report.peakMonthIndex).toBe(7);
    expect(report.monthlyOutputTokens[6]).toBe(10_000); // output stays on the start month
  });

  it("treats a session whose dated days claim more than its total as unattributed", () => {
    const report = aggregateRecap({
      year: 2026,
      hostTimeZone: "UTC",
      sessions: [makeSession({
        sessionId: "overclaimed",
        localDay: "2026-08-01",
        totals: makeTokens({ uncachedInputTokens: 90_000, outputTokens: 10_000 }),
        dailyTokens: { "2026-08-01": 80_000, "2026-08-02": 40_000 },
      })],
    });

    expect(report.dailyAttribution).toEqual({ attributedTokens: 0, unattributedTokens: 100_000, attributedDays: 0 });
    expect(report.dailyPeak).toBeNull();
    const daily = report.providers[0]!.dailyTokens;
    expect([daily[212], daily[213]]).toEqual([100_000, 0]);
  });

  it("computes weighted peakActivityHour, peakStartHour, longestSession with tie-breaking, and topTools", () => {
    const report = aggregateRecap({
      year: 2026,
      hostTimeZone: "UTC",
      topToolsLimit: 3,
      sessions: [
        makeSession({
          sessionId: "s-b",
          hostTimeZone: "UTC",
          localDay: "2026-03-01",
          startedAtUtc: "2026-03-01T20:00:00.000Z",
          totals: makeTokens({ outputTokens: 500 }),
          activeDurationMs: 60_000,
          behavior: {
            toolCalls: { Bash: 5, Read: 4, Edit: 2, Grep: 4 },
            messageCount: 10,
            peakLocalHour: 22,
          },
        }),
        makeSession({
          sessionId: "s-a",
          hostTimeZone: "UTC",
          localDay: "2026-03-02",
          startedAtUtc: "2026-03-02T20:15:00.000Z",
          totals: makeTokens({ outputTokens: 500 }),
          activeDurationMs: 60_000,
          behavior: {
            toolCalls: { Read: 1, Write: 5, ZeroTool: 0 },
            messageCount: 10,
            peakLocalHour: 9,
          },
        }),
        makeSession({
          sessionId: "s-zero-dur",
          hostTimeZone: "UTC",
          localDay: "2026-03-03",
          startedAtUtc: "2026-03-03T07:00:00.000Z",
          totals: makeTokens({ outputTokens: 9_999 }),
          activeDurationMs: 0,
          behavior: {
            toolCalls: { Glob: 1 },
            messageCount: 0, // contributes weight Math.max(1, 0) = 1
            peakLocalHour: 9,
          },
        }),
      ],
    });

    // Hour 9 has activity weight 10 + 1 = 11 vs hour 22 weight 10 -> peakActivityHour = 9
    expect(report.peakActivityHour).toBe(9);
    // Two sessions started at 20:xx vs one at 07:xx -> peakStartHour = 20
    expect(report.peakStartHour).toBe(20);

    // s-a and s-b tie on active duration (60_000) and outputTokens (500) -> sessionId asc picks "s-a"
    expect(report.longestSession).toEqual({
      sessionId: "s-a",
      provider: "claude",
      primaryModel: "claude-sonnet-4-5",
      localDay: "2026-03-02",
      durationMs: 60_000,
      outputTokens: 500,
    });

    expect(report.topTools).toEqual([
      { name: "read", calls: 5 },
      { name: "search", calls: 5 },
      { name: "shell", calls: 5 },
    ]);
  });

  it("tie-breaks peakActivityHour and peakStartHour by lowest hour 0..23", () => {
    const report = aggregateRecap({
      year: 2026,
      hostTimeZone: "UTC",
      sessions: [
        makeSession({
          sessionId: "late",
          hostTimeZone: "UTC",
          startedAtUtc: "2026-06-15T21:00:00.000Z",
          behavior: {
            toolCalls: {},
            messageCount: 5,
            peakLocalHour: 23,
          },
        }),
        makeSession({
          sessionId: "early",
          hostTimeZone: "UTC",
          startedAtUtc: "2026-06-15T04:00:00.000Z",
          behavior: {
            toolCalls: {},
            messageCount: 5,
            peakLocalHour: 2,
          },
        }),
      ],
    });

    expect(report.peakActivityHour).toBe(2);
    expect(report.peakStartHour).toBe(4);
  });

  it("handles token-only t3-cache sessions (behavior: null) gracefully", () => {
    const report = aggregateRecap({
      year: 2026,
      hostTimeZone: "UTC",
      sessions: [
        makeSession({
          provider: "claude",
          source: "t3-cache",
          sessionId: "cache-1",
          localDay: "2026-09-10",
          costUsd: null,
          cacheSavingsUsd: null,
          behavior: null,
        }),
        makeSession({
          provider: "claude",
          source: "t3-cache",
          sessionId: "cache-2",
          localDay: "2026-09-11",
          costUsd: null,
          cacheSavingsUsd: null,
          behavior: null,
        }),
      ],
    });

    expect(report.sessionCount).toBe(2);
    expect(report.peakActivityHour).toBeNull();
    expect(report.peakStartHour).toBe(9);
    expect(report.longestSession).toBeNull();
    expect(report.topTools).toEqual([]);
    expect(report.costUsd).toBeNull();
    expect(report.cacheSavingsUsd).toBeNull();
    expect(report.unpricedSessionCount).toBe(2);
    expect(report.coverage).toEqual([
      {
        provider: "claude",
        sources: ["t3-cache"],
        sessionCount: 2,
        earliestDay: "2026-09-10",
        latestDay: "2026-09-11",
        partial: false,
        partialReason: null,
      },
    ]);
  });

  it("merges adapter-supplied partial coverage with derived per-provider session stats", () => {
    const adapterCoverage: ProviderCoverage[] = [
      {
        provider: "claude",
        sources: ["claude"],
        sessionCount: 99, // includes other years; should be overridden by filtered session stats
        earliestDay: "2025-11-01",
        latestDay: "2026-12-01",
        partial: true,
        partialReason: "Claude Code deletes raw transcripts after 30 days",
      },
      {
        provider: "opencode",
        sources: ["opencode"],
        sessionCount: 0,
        earliestDay: null,
        latestDay: null,
        partial: true,
        partialReason: "Database unreadable",
      },
    ];

    const report = aggregateRecap({
      year: 2026,
      hostTimeZone: "UTC",
      coverage: adapterCoverage,
      sessions: [
        makeSession({
          provider: "claude",
          source: "t3-cache",
          sessionId: "c-cache",
          localDay: "2026-10-01",
          behavior: null,
        }),
        makeSession({
          provider: "claude",
          source: "claude",
          sessionId: "c-native",
          localDay: "2026-11-20",
        }),
        makeSession({
          provider: "codex",
          source: "codex",
          sessionId: "x-1",
          localDay: "2026-06-05",
          totals: makeTokens({ uncachedInputTokens: 500, outputTokens: 100 }),
        }),
      ],
    });

    expect(report.hasPartialCoverage).toBe(true);

    const claudeCov = report.coverage.find((c) => c.provider === "claude");
    expect(claudeCov).toEqual({
      provider: "claude",
      sources: ["claude", "t3-cache"],
      sessionCount: 2,
      earliestDay: "2026-10-01",
      latestDay: "2026-11-20",
      partial: true,
      partialReason: "Claude Code deletes raw transcripts after 30 days",
    });

    const codexCov = report.coverage.find((c) => c.provider === "codex");
    expect(codexCov).toEqual({
      provider: "codex",
      sources: ["codex"],
      sessionCount: 1,
      earliestDay: "2026-06-05",
      latestDay: "2026-06-05",
      partial: false,
      partialReason: null,
    });

    const opencodeCov = report.coverage.find((c) => c.provider === "opencode");
    expect(opencodeCov).toEqual({
      provider: "opencode",
      sources: ["opencode"],
      sessionCount: 0,
      earliestDay: null,
      latestDay: null,
      partial: true,
      partialReason: "Database unreadable",
    });

    // ProviderSummary.coverage matches merged coverage
    const claudeSummary = report.providers.find((p) => p.provider === "claude");
    expect(claudeSummary?.coverage).toEqual(claudeCov);
  });

  it("only applies T3-cache partial flags to providers the cache actually contributed sessions to", () => {
    const report = aggregateRecap({
      year: 2026,
      hostTimeZone: "UTC",
      coverage: [
        {
          provider: "claude",
          sources: ["t3-cache"],
          sessionCount: 1,
          earliestDay: "2026-09-10",
          latestDay: "2026-09-10",
          partial: true,
          partialReason: "T3 cache coverage starts 2026-09-05",
        },
        {
          provider: "codex",
          sources: ["t3-cache"],
          sessionCount: 0,
          earliestDay: null,
          latestDay: null,
          partial: true,
          partialReason: "T3 cache coverage starts 2026-10-01",
        },
        {
          provider: "codex",
          sources: ["codex"],
          sessionCount: 1,
          earliestDay: "2026-06-05",
          latestDay: "2026-06-05",
          partial: false,
          partialReason: null,
        },
        {
          provider: "antigravity",
          sources: ["t3-cache"],
          sessionCount: 0,
          earliestDay: null,
          latestDay: null,
          partial: true,
          partialReason: "T3 cache coverage starts 2026-10-01",
        },
      ],
      sessions: [
        makeSession({
          provider: "claude",
          source: "t3-cache",
          sessionId: "c-cache",
          localDay: "2026-09-10",
          behavior: null,
        }),
        makeSession({
          provider: "codex",
          source: "codex",
          sessionId: "x-native",
          localDay: "2026-06-05",
        }),
      ],
    });

    // Cache contributed claude sessions, so its partial flag stands.
    expect(report.coverage.find((c) => c.provider === "claude")).toMatchObject({
      partial: true,
      partialReason: "T3 cache coverage starts 2026-09-05",
    });
    // Codex sessions came only from the native adapter: no false partial.
    expect(report.coverage.find((c) => c.provider === "codex")).toMatchObject({
      sources: ["codex"],
      partial: false,
      partialReason: null,
    });
    // A cache-only, session-less provider does not appear at all.
    expect(report.coverage.find((c) => c.provider === "antigravity")).toBeUndefined();
    expect(report.hasPartialCoverage).toBe(true);
  });

  it("accumulates processed dailyTokens per provider on the right day index without double-counting reasoning", () => {
    const report = aggregateRecap({
      year: 2026,
      hostTimeZone: "UTC",
      sessions: [
        makeSession({
          provider: "claude",
          sessionId: "c-jan1",
          localDay: "2026-01-01",
          totals: makeTokens({
            uncachedInputTokens: 1_000,
            cachedInputTokens: 4_000,
            cacheCreationTokens: 500,
            outputTokens: 600,
            reasoningTokens: 200,
          }),
        }),
        makeSession({
          provider: "claude",
          sessionId: "c-jan1-b",
          localDay: "2026-01-01",
          totals: makeTokens({
            uncachedInputTokens: 200,
            cachedInputTokens: 300,
            outputTokens: 100,
            reasoningTokens: 50,
          }),
        }),
        makeSession({
          provider: "claude",
          sessionId: "c-dec31",
          localDay: "2026-12-31",
          totals: makeTokens({
            uncachedInputTokens: 300,
            outputTokens: 200,
          }),
        }),
        makeSession({
          provider: "codex",
          sessionId: "x-mar1",
          localDay: "2026-03-01",
          totals: makeTokens({
            uncachedInputTokens: 500,
            cachedInputTokens: 2_000,
            outputTokens: 400,
            reasoningTokens: 150,
          }),
        }),
      ],
    });

    const claude = report.providers.find((p) => p.provider === "claude")!;
    const codex = report.providers.find((p) => p.provider === "codex")!;

    expect(claude.dailyTokens).toHaveLength(365);
    expect(claude.dailyTokens[0]).toBe(6_700); // 6,100 + 600 (reasoning not added)
    expect(claude.dailyTokens[1]).toBe(0);
    expect(claude.dailyTokens[364]).toBe(500);
    expect(claude.dailyTokens.reduce((sum, n) => sum + n, 0)).toBe(claude.totalTokens);

    expect(codex.dailyTokens).toHaveLength(365);
    expect(codex.dailyTokens[59]).toBe(2_900); // Jan (31) + Feb (28) = 59
    expect(codex.dailyTokens.reduce((sum, n) => sum + n, 0)).toBe(codex.totalTokens);

    // Leap year produces 366 entries and places Dec 31 at index 365.
    const leapReport = aggregateRecap({
      year: 2024,
      hostTimeZone: "UTC",
      sessions: [
        makeSession({
          provider: "claude",
          sessionId: "c-leap",
          localDay: "2024-12-31",
          totals: makeTokens({ uncachedInputTokens: 100, outputTokens: 50 }),
        }),
      ],
    });
    const leapClaude = leapReport.providers[0]!;
    expect(leapClaude.dailyTokens).toHaveLength(366);
    expect(leapClaude.dailyTokens[365]).toBe(150);
    expect(leapClaude.dailyTokens.reduce((sum, n) => sum + n, 0)).toBe(leapClaude.totalTokens);
  });

  it("counts effort levels of one model once, including in the longest session", () => {
    const out = (outputTokens: number) => makeTokens({ outputTokens });
    const report = aggregateRecap({
      year: 2026,
      hostTimeZone: "UTC",
      generatedAtUtc: "2026-12-06T20:00:00.000Z",
      sessions: [
        makeSession({
          provider: "opencode",
          sessionId: "variants",
          localDay: "2026-06-02",
          primaryModel: "grok-4.7-high",
          activeDurationMs: 50_000,
          costUsd: null,
          models: {
            "grok-4.7-high": out(500),
            "grok-4.7-medium": out(400),
          },
          totals: out(900),
        }),
        makeSession({
          provider: "opencode",
          sessionId: "again",
          localDay: "2026-06-03",
          primaryModel: "grok-4.7-xhigh",
          activeDurationMs: 10_000,
          costUsd: null,
          models: { "grok-4.7-xhigh": out(100) },
          totals: out(100),
        }),
      ],
    });

    expect(report.models.map((model) => model.model)).toEqual(["grok-4.7"]);
    expect(report.topModel?.model).toBe("grok-4.7");
    expect(report.models[0]).toMatchObject({ sessionCount: 2, share: 1, tokens: out(1_000) });
    expect(report.longestSession?.primaryModel).toBe("grok-4.7");
    expect(report.longestStretch?.primaryModel).toBe("grok-4.7");
    expect(report.topUnpricedModels).toEqual([
      "grok-4.7-high",
      "grok-4.7-medium",
      "grok-4.7-xhigh",
    ]);
    expect(report.persona).toMatchObject({
      id: "loyalist",
      line: "grok-4.7 wrote 100% of your output.",
      evidence: { kind: "agent-models", models: [{ model: "grok-4.7" }] },
    });
  });

  it("leaves unknown and default out of the model list", () => {
    const out = (outputTokens: number) => makeTokens({ outputTokens });
    const report = aggregateRecap({
      year: 2026,
      hostTimeZone: "UTC",
      sessions: [
        makeSession({
          provider: "opencode",
          sessionId: "unnamed",
          primaryModel: "unknown",
          activeDurationMs: 80_000,
          models: {
            unknown: out(600),
            default: out(40),
            "claude-sonnet-4-5": out(360),
          },
          totals: out(1_000),
        }),
      ],
    });

    expect(report.models.map((model) => model.model)).toEqual(["claude-sonnet-4-5"]);
    expect(report.topModel?.model).toBe("claude-sonnet-4-5");
    expect(report.longestSession?.primaryModel).toBe("unknown");
    expect(report.models[0]?.share).toBeCloseTo(0.36);
  });
});

describe("displayModelName", () => {
  // Folding the wrong pairs is the bug: effort levels counted apart, or a
  // version, tier, or private id collapsed into a public model.
  const folds: readonly (readonly [string, string])[] = [
    ["grok-4.7-medium", "grok-4.7"],
    ["grok-4.7-high", "grok-4.7"],
    ["grok-4.7-xhigh", "grok-4.7"],
    ["grok-4.7-high-fast", "grok-4.7"],
    ["grok-4.7-xhigh-fast", "grok-4.7"],
    ["cursor-grok-4.6-high", "grok-4.6"],
    ["cursor-grok-4.6-high-fast", "grok-4.6"],
    ["cursor-grok-4.6-xhigh", "grok-4.6"],
    ["cursor-grok-4.5-high", "grok-4.5"],
    ["cursor-grok-4.5-high-fast", "grok-4.5"],
    ["cursor-grok-4.5-low-fast", "grok-4.5"],
    ["claude-opus-5-5-medium", "claude-opus-5-5"],
    ["claude-opus-5-5-high", "claude-opus-5-5"],
    ["claude-opus-5-5-xhigh", "claude-opus-5-5"],
    ["claude-opus-5-5-high-fast", "claude-opus-5-5"],
    ["claude-opus-4-6-thinking", "claude-opus-4-6"],
    ["claude-opus-4-8-thinking-high", "claude-opus-4-8"],
    ["claude-fable-5-1-thinking-high", "claude-fable-5-1"],
    ["claude-4.5-sonnet", "claude-sonnet-4-5"],
    ["gemini-4-neon-low", "gemini-4-neon"],
    ["gemini-4-neon-medium", "gemini-4-neon"],
    ["gemini-4-neon-high", "gemini-4-neon"],
    ["gemini-4-hydrogen-high", "gemini-4-hydrogen"],
    ["gemini-4-hydrogen-xhigh", "gemini-4-hydrogen"],
    ["gemini-4-hydrogen-tiered-xhigh", "gemini-4-hydrogen"],
    ["gemini-3.5-flash-high", "gemini-3.5-flash"],
    ["gpt-5.6-luna-high", "gpt-5.6-luna"],
    ["kimi-k3-max", "kimi-k3"],
    ["composer-2.5-fast", "composer-2.5"],
    ["deepseek-v4.1-flash-free", "deepseek-v4.1-flash"],
    ["deepseek-v4-1-flash-1017", "deepseek-v4.1-flash"],
    ["deepseek-v4-flash-free", "deepseek-v4-flash"],
    ["hy4-flash-free", "hy4-flash"],
    ["minimax-m3.1-flash-free", "minimax-m3.1-flash"],
    ["claude-sonnet-4-5-20250929", "claude-sonnet-4-5"],
    ["gpt-5-2025-08-07", "gpt-5"],
  ];

  const stays: readonly string[] = [
    "gpt-6.1-sol",
    "gpt-6.2-sol",
    "gemini-3.5-flash",
    "gemini-3.5-flash-lite",
    "gpt-5.1-codex",
    "gpt-5.1-codex-max",
    "gpt-5.1-codex-mini",
    "qwen4-max",
    "deepseek-v4-flash",
    "deepseek-v4.1-flash",
    "minimax-m3",
    "minimax-m3.1-flash",
    "hy4",
    "hy4-flash",
    "acme-internal-fast",
    "grok-4.7-acmecorp-high",
    "unknown",
    "default",
    "grok-bot-default",
    "grok-bot-automation",
    "codex-auto-review",
    "claude-3-5-sonnet",
  ];

  it.each(folds)("folds %s into %s", (raw, display) => {
    expect(displayModelName(raw)).toBe(display);
  });

  it.each(stays)("leaves %s as its own model", (raw) => {
    expect(displayModelName(raw)).toBe(raw);
  });
});

describe("dailyTokensByLocalDay", () => {
  const usage = (iso: string | null, outputTokens: number) => ({
    atMs: iso === null ? null : Date.parse(iso),
    tokens: makeTokens({ outputTokens, reasoningTokens: outputTokens }),
  });

  it("buckets usage by the host-local day, across a midnight and a DST change", () => {
    const events = [
      usage("2026-03-08T04:59:59Z", 1), // Mar 7, 23:59:59 EST
      usage("2026-03-08T05:00:00Z", 10), // Mar 8, 00:00 EST
      usage("2026-03-09T03:59:59Z", 100), // Mar 8, 23:59:59 EDT (clocks sprang forward)
      usage("2026-03-09T04:00:00Z", 1_000), // Mar 9, 00:00 EDT
    ];
    expect(dailyTokensByLocalDay(events, "America/New_York")).toEqual({
      "2026-03-07": 1, "2026-03-08": 110, "2026-03-09": 1_000,
    });
    expect(dailyTokensByLocalDay(events, "UTC")).toEqual({
      "2026-03-08": 11, "2026-03-09": 1_100,
    });
  });

  it("leaves undated and empty usage unattributed", () => {
    expect(dailyTokensByLocalDay([usage(null, 5), usage("2026-03-08T12:00:00Z", 0)], "UTC")).toBeUndefined();
  });
});
