import { describe, expect, it } from "vitest";
import { aggregateRecap } from "../../src/domain/aggregate.js";
import type {
  NormalizedSessionRecord,
  PersonaEvidence,
  PersonaId,
  ProviderId,
  RecapReport,
} from "../../src/domain/types.js";
import { PERSONA_IDS } from "../../src/domain/types.js";

const MINUTE = 60_000;

/** Every synthetic profile caches heavily, like modern agents do (95% of input is cache reads). */
const HEAVY_CACHE_TOTALS = {
  uncachedInputTokens: 2_000,
  cachedInputTokens: 95_000,
  cacheCreationTokens: 3_000,
  outputTokens: 4_000,
  reasoningTokens: 1_000,
};

interface Profile {
  /** Active days as offsets from Jan 1. */
  readonly days: readonly number[];
  readonly sessionsPerDay?: number;
  readonly hour?: number | ((session: number) => number);
  readonly durationMs?: number | ((session: number) => number | undefined);
  readonly messagePeakHour?: number;
  readonly asOfLocalDay?: string;
  readonly providers?: readonly ProviderId[];
  readonly providerForSession?: (session: number, dayIndex: number, sessionInDay: number) => ProviderId;
  readonly modelForSession?: (session: number, provider: ProviderId) => string;
  readonly outputForSession?: (session: number, provider: ProviderId) => number;
  readonly outputByProvider?: Readonly<Partial<Record<ProviderId, number>>>;
  readonly toolCallsForSession?: (session: number) => Readonly<Record<string, number>> | null;
  readonly directChildRunCountForSession?: (session: number, provider: ProviderId) => number | undefined;
  readonly sourceForSession?: (session: number, provider: ProviderId) => NormalizedSessionRecord["source"];
}

function dayString(offset: number): string {
  return new Date(Date.UTC(2026, 0, 1) + offset * 86_400_000).toISOString().slice(0, 10);
}

function synthesize(profile: Profile): RecapReport {
  const providers = profile.providers ?? ["claude"];
  const perDay = profile.sessionsPerDay ?? 2;
  const sessions: NormalizedSessionRecord[] = [];
  for (let dayIdx = 0; dayIdx < profile.days.length; dayIdx += 1) {
    const offset = profile.days[dayIdx]!;
    const localDay = dayString(offset);
    for (let i = 0; i < perDay; i += 1) {
      const n = sessions.length;
      const hour = typeof profile.hour === "function" ? profile.hour(n) : (profile.hour ?? 14);
      const durationMs =
        typeof profile.durationMs === "function"
          ? profile.durationMs(n)
          : (profile.durationMs ?? 30 * MINUTE);
      const provider = profile.providerForSession
        ? profile.providerForSession(n, dayIdx, i)
        : providers[n % providers.length]!;
      const model = profile.modelForSession
        ? profile.modelForSession(n, provider)
        : `${provider}-model`;
      const totals = {
        ...HEAVY_CACHE_TOTALS,
        outputTokens:
          profile.outputForSession?.(n, provider) ??
          profile.outputByProvider?.[provider] ??
          HEAVY_CACHE_TOTALS.outputTokens,
      };
      const startedAtUtc = `${localDay}T${String(hour).padStart(2, "0")}:00:00.000Z`;
      const source = profile.sourceForSession ? profile.sourceForSession(n, provider) : provider;
      const directChildRunCount = profile.directChildRunCountForSession?.(n, provider);
      const toolCalls = profile.toolCallsForSession ? profile.toolCallsForSession(n) : undefined;
      const behavior =
        toolCalls !== undefined
          ? (toolCalls === null ? null : { peakLocalHour: profile.messagePeakHour ?? hour, messageCount: 10, toolCalls })
          : profile.messagePeakHour === undefined
            ? null
            : { peakLocalHour: profile.messagePeakHour, messageCount: 10, toolCalls: {} };
      sessions.push({
        schemaVersion: 1,
        hostId: "host-1",
        hostTimeZone: "UTC",
        provider,
        source,
        sessionId: `s-${n}`,
        ...(directChildRunCount === undefined ? {} : { run: { ancestorIds: [], directChildRunCount } }),
        workspaceHash: null,
        startedAtUtc,
        endedAtUtc: startedAtUtc,
        ...(durationMs === undefined ? {} : { activeDurationMs: durationMs }),
        localDay,
        primaryModel: model,
        models: { [model]: totals },
        totals,
        tokenDefinitionApplied: "anthropic-split",
        costUsd: 1,
        cacheSavingsUsd: 0.5,
        pricingVersion: "test",
        behavior,
      });
    }
  }
  return aggregateRecap({
    year: 2026,
    hostTimeZone: "UTC",
    generatedAtUtc: "2026-12-31T12:00:00.000Z",
    asOfLocalDay: profile.asOfLocalDay,
    sessions,
  });
}

const range = (start: number, count: number, step = 1): number[] =>
  Array.from({ length: count }, (_, i) => start + i * step);

// 2026-01-03 is a Saturday.
const weekends = range(2, 20, 7).flatMap((sat) => [sat, sat + 1]);
const everyOtherWeekday = range(4, 30, 7).flatMap((mon) => [mon, mon + 2, mon + 4]);

const PROFILES: readonly {
  readonly expected: PersonaId;
  readonly evidence: PersonaEvidence["kind"];
  readonly profile: Profile;
}[] = [
  {
    expected: "multi-agent-conductor",
    evidence: "multi-agent-days",
    profile: { days: everyOtherWeekday, sessionsPerDay: 3, providers: ["claude", "codex", "opencode"] },
  },
  { expected: "night-owl", evidence: "hours", profile: { days: everyOtherWeekday, hour: 23 } },
  { expected: "early-bird", evidence: "hours", profile: { days: everyOtherWeekday, hour: 7 } },
  { expected: "relentless-shipper", evidence: "streak-grid", profile: { days: range(100, 60) } },
  { expected: "weekend-warrior", evidence: "weekdays", profile: { days: weekends } },
  {
    expected: "marathoner",
    evidence: "longest-sessions",
    profile: { days: everyOtherWeekday, durationMs: (n) => (n % 5 === 0 ? 300 : 150) * MINUTE },
  },
  {
    expected: "sprinter",
    evidence: "sessions-per-day",
    profile: { days: everyOtherWeekday, sessionsPerDay: 25, durationMs: 3 * MINUTE },
  },
  {
    expected: "pit-crew",
    evidence: "tool-calls-per-session",
    profile: {
      days: everyOtherWeekday.slice(0, 20),
      sessionsPerDay: 1,
      providers: ["claude", "codex"],
      toolCallsForSession: (n) => ({ shell: n < 15 ? 25 : 4 }),
    },
  },
  {
    expected: "the-dispatcher",
    evidence: "child-runs-per-session",
    profile: {
      days: everyOtherWeekday.slice(0, 24),
      sessionsPerDay: 1,
      providers: ["codex"],
      modelForSession: (n) => (n % 2 === 0 ? "gpt-6.2-sol" : "gpt-6-luna"),
      directChildRunCountForSession: (n) => (n < 16 ? 3 : 0),
    },
  },
  {
    expected: "the-encore",
    evidence: "return-grid",
    profile: {
      days: [0, 1, 10, 11, 20, 21, 30, 31, 40, 41, 50, 51, 60, 61],
      sessionsPerDay: 1,
      providers: ["claude", "codex"],
    },
  },
  { expected: "loyalist", evidence: "agent-models", profile: { days: everyOtherWeekday } },
  {
    expected: "daily-builder",
    evidence: "day-grid",
    profile: { days: everyOtherWeekday, sessionsPerDay: 1, providers: ["claude", "codex"] },
  },
];

describe("personas over synthetic heavy-cache profiles", () => {
  it.each(PROFILES)("$expected profile yields $expected with a $evidence chart", ({ expected, evidence, profile }) => {
    const report = synthesize(profile);
    expect(report.persona.id).toBe(expected);
    expect(report.persona.evidence.kind).toBe(evidence);
    expect(report.persona.line).toMatch(/\d/);
  });

  it("reaches every persona, so heavy caching alone does not decide it", () => {
    const reached = new Set(PROFILES.map(({ profile }) => synthesize(profile).persona.id));
    expect([...reached].sort()).toEqual([...PERSONA_IDS].sort());
  });

  it("offers the next highest score when at least three personas qualify", () => {
    const halfNight = synthesize({ days: everyOtherWeekday, hour: (n) => (n % 2 === 0 ? 23 : 14) });
    expect(halfNight.persona.id).toBe("night-owl");
    expect(halfNight.persona.line).toContain("50%");
    expect(halfNight.alternatePersona?.id).toBe("loyalist");

    const strongNight = synthesize({ days: range(0, 48), hour: 23 });
    expect(strongNight.persona.id).toBe("night-owl");
    expect(strongNight.alternatePersona?.id).toBe("relentless-shipper");
  });

  it("breaks a tie between equally strong personas by table order", () => {
    const report = synthesize({ days: range(0, 150), sessionsPerDay: 1, hour: 23, providers: ["claude", "codex"] });
    expect(report.persona.id).toBe("night-owl");
    expect(report.alternatePersona?.id).toBe("relentless-shipper");
    // A tied runner-up still lost, so it never reads as 100% of the way.
    expect(report.runnersUp[0]).toMatchObject({ id: "relentless-shipper", closenessPercent: 99 });
  });

  it("carries no alternate when only one persona qualifies, even in a short history", () => {
    const conductor = synthesize(PROFILES[0]!.profile);
    expect(conductor.alternatePersona).toBeNull();
    expect(conductor.runnersUp).toEqual([]);

    const thin = synthesize({ days: [2], sessionsPerDay: 1, hour: 23 });
    expect(thin.persona.id).toBe("loyalist");
    expect(thin.alternatePersona).toBeNull();
  });

  it.each([
    { name: "Night Owl on one busy day", profile: { days: [2], sessionsPerDay: 14, hour: 23 } },
    { name: "Night Owl on fewer than 12 starts", profile: { days: everyOtherWeekday.slice(0, 11), sessionsPerDay: 1, hour: 23 } },
    { name: "Early Bird on one busy day", profile: { days: [2], sessionsPerDay: 14, hour: 7 } },
    { name: "Weekend Warrior on two busy days", profile: { days: [2, 3], sessionsPerDay: 14 } },
    { name: "Conductor on three sessions", profile: { days: [0], sessionsPerDay: 3, providers: ["claude", "codex", "opencode"] } },
    { name: "Marathoner on one measured session", profile: {
      days: range(4, 20, 7).flatMap((mon) => [mon, mon + 1, mon + 2, mon + 3, mon + 4]),
      sessionsPerDay: 1,
      durationMs: (n: number) => n === 0 ? 270 * MINUTE : undefined,
    } },
    { name: "Sprinter on one measured session", profile: {
      days: everyOtherWeekday, sessionsPerDay: 12, durationMs: (n: number) => n === 0 ? MINUTE : undefined,
    } },
  ] satisfies { name: string; profile: Profile }[])("does not award $name", ({ profile }) => {
    const report = synthesize(profile);
    expect(report.persona.id).toBe(profile.providers ? "daily-builder" : "loyalist");
    expect(report.alternatePersona).toBeNull();
  });

  it("ranks a habit at its qualification threshold above Loyalist", () => {
    const report = synthesize({ days: range(100, 30) });
    expect(report.persona.id).toBe("relentless-shipper");
    expect(report.alternatePersona?.id).toBe("loyalist");
    // Loyalist outscores a winner at its threshold, yet stays below 100%.
    expect(report.runnersUp).toEqual([expect.objectContaining({ id: "loyalist", closenessPercent: 99 })]);
  });

  it.each([
    { start: 23, messagePeak: 22, id: "night-owl", window: "10 pm and 4 am" },
    { start: 7, messagePeak: 5, id: "early-bird", window: "5 am and 9 am" },
  ])("describes the start-hour bars for $id", ({ start, messagePeak, id, window }) => {
    const report = synthesize({
      days: everyOtherWeekday, hour: (n) => n % 2 === 0 ? start : 14, messagePeakHour: messagePeak,
    });
    expect(report.peakActivityHour).toBe(messagePeak);
    expect(report.peakStartHour).toBe(Math.min(start, 14));
    expect(report.persona).toMatchObject({
      id, line: `50% of your sessions started between ${window}.`, evidence: { kind: "hours" },
    });
    const evidence = report.persona.evidence;
    if (evidence.kind !== "hours") throw new Error("Expected session start-hour evidence");
    expect(evidence.sessionsByHour[start]).toBe(everyOtherWeekday.length);
    expect(evidence.sessionsByHour[messagePeak]).toBe(0);
  });

  it.each([
    { days: [10], sessionsPerDay: 2, expected: "day-grid" },
    { days: range(0, 31), sessionsPerDay: 1, expected: "streak-grid" },
    { days: [0, 2, 4, 6, 8, 10], sessionsPerDay: 2, expected: "multi-agent-days" },
  ])("draws recorded $expected days past the current local date", ({ days, sessionsPerDay, expected }) => {
    const report = synthesize({
      days,
      sessionsPerDay,
      providers: ["claude", "codex"],
      asOfLocalDay: dayString(9),
    });
    expect(report.persona.evidence).toMatchObject({ kind: expected, lastDayIndex: days.at(-1) });
  });

  it("distinguishes sequential agent migration from parallel multi-agent days", () => {
    // Same 50/50 claude/codex spread across 20 active days (40 sessions):
    // migrating across months has 0% multi-agent days, while orchestrating has 100%.
    const days = [...range(4, 10, 3), ...range(100, 10, 3)];
    const migrated = synthesize({
      days,
      sessionsPerDay: 2,
      providerForSession: (_n, dayIdx) => (dayIdx < 10 ? "claude" : "codex"),
    });
    expect(migrated.persona.id).toBe("daily-builder");
    expect(migrated.personaScores.find((s) => s.id === "multi-agent-conductor")).toEqual({
      id: "multi-agent-conductor",
      qualified: false,
      value: 0,
      threshold: 0.3,
      full: 0.7,
      score: 0,
    });

    const orchestrated = synthesize({
      days,
      sessionsPerDay: 2,
      providerForSession: (_n, _dayIdx, sessionInDay) => (sessionInDay === 0 ? "claude" : "codex"),
    });
    expect(orchestrated.persona).toMatchObject({
      id: "multi-agent-conductor",
      line: "You ran 2+ agents on 100% of your active days.",
      evidence: { kind: "multi-agent-days", year: 2026 },
    });
    if (orchestrated.persona.evidence.kind !== "multi-agent-days") {
      throw new Error("Expected multi-agent-days evidence");
    }
    expect(orchestrated.persona.evidence.dailyAgentCounts).toHaveLength(365);
    expect(days.every((d) => orchestrated.persona.evidence.kind === "multi-agent-days" && orchestrated.persona.evidence.dailyAgentCounts[d] === 2)).toBe(true);
    expect(orchestrated.persona.evidence.dailyAgentCounts[0]).toBe(0);
    expect(orchestrated.personaScores.find((s) => s.id === "multi-agent-conductor")).toEqual({
      id: "multi-agent-conductor",
      qualified: true,
      value: 1,
      threshold: 0.3,
      full: 0.7,
      score: 1,
    });
  });

  it("counts distinct agents per day in Conductor's multi-agent-days grid", () => {
    // 10 active days: days 0..2 have 3 distinct agents, days 3..5 have 2 distinct agents,
    // days 6..9 have 1 agent (even with 3 sessions on the same day). 6/10 = 60% multi-agent days.
    const days = [2, 5, 8, 12, 15, 18, 22, 25, 28, 32];
    const report = synthesize({
      days,
      sessionsPerDay: 3,
      asOfLocalDay: dayString(40),
      providerForSession: (_n, dayIdx, sessionInDay) => {
        if (dayIdx < 3) return (["claude", "codex", "opencode"] as const)[sessionInDay]!;
        if (dayIdx < 6) return sessionInDay === 0 ? "claude" : "codex";
        return "claude";
      },
    });
    expect(report.persona.id).toBe("multi-agent-conductor");
    expect(report.persona.line).toBe("You ran 2+ agents on 60% of your active days.");
    const ev = report.persona.evidence;
    expect(ev.kind).toBe("multi-agent-days");
    if (ev.kind !== "multi-agent-days") throw new Error("Expected multi-agent-days evidence");
    expect(ev.year).toBe(2026);
    expect(ev.lastDayIndex).toBe(40);
    expect(ev.dailyAgentCounts).toHaveLength(365);
    for (const d of [2, 5, 8]) expect(ev.dailyAgentCounts[d]).toBe(3);
    for (const d of [12, 15, 18]) expect(ev.dailyAgentCounts[d]).toBe(2);
    for (const d of [22, 25, 28, 32]) expect(ev.dailyAgentCounts[d]).toBe(1);
    for (const d of [0, 1, 3, 40, 100]) expect(ev.dailyAgentCounts[d]).toBe(0);
  });

  it("measures single-agent model loyalty and falls back when models are split", () => {
    const singleAgentLoyal = synthesize({
      days: everyOtherWeekday.slice(0, 25),
      sessionsPerDay: 1,
      providers: ["claude"],
      modelForSession: (n) => (n < 23 ? "claude-opus-5-5" : "claude-sonnet-5-5"),
    });
    expect(singleAgentLoyal.persona).toMatchObject({
      id: "loyalist",
      line: "claude-opus-5-5 wrote 92% of your output.",
      evidence: { kind: "agent-models", provider: "claude" },
    });
    expect(singleAgentLoyal.personaScores.find((s) => s.id === "loyalist")).toEqual({
      id: "loyalist",
      qualified: true,
      value: 0.92,
      threshold: 0.8,
      full: 1,
      score: expect.closeTo(0.6, 5),
    });

    const singleAgentSplit = synthesize({
      days: everyOtherWeekday.slice(0, 20),
      sessionsPerDay: 1,
      providers: ["claude"],
      modelForSession: (n) => (n % 2 === 0 ? "claude-opus-5-5" : "claude-sonnet-5-5"),
    });
    expect(singleAgentSplit.persona.id).toBe("daily-builder");
    expect(singleAgentSplit.personaScores.find((s) => s.id === "loyalist")).toMatchObject({
      id: "loyalist",
      qualified: false,
      value: 0.5,
      threshold: 0.8,
      full: 1,
      score: 0,
    });

    const multiAgentLoyal = synthesize({
      days: everyOtherWeekday.slice(0, 20),
      sessionsPerDay: 1,
      providerForSession: (_n, dayIdx) => (dayIdx < 18 ? "claude" : "codex"),
    });
    expect(multiAgentLoyal.persona).toMatchObject({
      id: "loyalist",
      line: "Claude Code wrote 90% of your output.",
      evidence: { kind: "agent-models", provider: "claude" },
    });
    expect(multiAgentLoyal.personaScores.find((s) => s.id === "loyalist")).toMatchObject({
      id: "loyalist",
      qualified: true,
      value: 0.9,
      threshold: 0.85,
      full: 1,
    });
  });

  it("requires a session longer than four hours for Marathoner", () => {
    const profile: Profile = {
      days: everyOtherWeekday,
      sessionsPerDay: 1,
      providers: ["claude", "codex"],
      durationMs: (n) => (n === 0 ? 240 * MINUTE : 90 * MINUTE),
    };
    expect(synthesize(profile).persona.id).toBe("daily-builder");
    expect(synthesize({ ...profile, durationMs: (n) => (n === 0 ? 240 * MINUTE + 1 : 90 * MINUTE) }).persona.id)
      .toBe("marathoner");
  });

  it("describes the longest session in completed minutes", () => {
    const report = synthesize({
      days: everyOtherWeekday,
      durationMs: (n) => n === 0 ? 360 * MINUTE - 1 : 90 * MINUTE,
    });
    expect(report.persona.line).toBe("Median session 1h 30m. One session logged 5h 59m of activity.");
  });

  it("enforces Pit Crew thresholds, linear scoring, missing-behavior handling, and rolled-up child tool calls", () => {
    // 19 sessions with behavior does not qualify even if 100% log 20+ calls.
    const tooFew = synthesize({
      days: everyOtherWeekday.slice(0, 19),
      sessionsPerDay: 1,
      providers: ["claude", "codex"],
      toolCallsForSession: () => ({ shell: 25 }),
    });
    expect(tooFew.persona.id).toBe("daily-builder");
    expect(tooFew.personaScores.find((s) => s.id === "pit-crew")).toEqual({ id: "pit-crew", qualified: false });

    // 20 measured sessions + 10 unmeasured (67% coverage < 70% gate) must NOT qualify even at 100%.
    const lowCoverage = synthesize({
      days: everyOtherWeekday.slice(0, 30),
      sessionsPerDay: 1,
      providers: ["claude", "codex"],
      toolCallsForSession: (n) => (n >= 20 ? null : { shell: 30 }),
    });
    expect(lowCoverage.persona.id).toBe("daily-builder");
    expect(lowCoverage.personaScores.find((s) => s.id === "pit-crew")).toEqual({ id: "pit-crew", qualified: false });

    // 20 measured sessions + 5 unmeasured (80% coverage >= 70% gate):
    // 7/20 = 35% fails (< 40%); 8/20 = 40% qualifies (score 0); 15/20 = 75% reaches score 1.
    const below = synthesize({
      days: everyOtherWeekday.slice(0, 25),
      sessionsPerDay: 1,
      providers: ["claude", "codex"],
      toolCallsForSession: (n) => (n >= 20 ? null : { shell: n < 7 ? 20 : 19 }),
    });
    expect(below.persona.id).toBe("daily-builder");
    expect(below.personaScores.find((s) => s.id === "pit-crew")).toMatchObject({
      qualified: false,
      value: 0.35,
      threshold: 0.4,
      full: 0.75,
      score: 0,
    });

    const atThreshold = synthesize({
      days: everyOtherWeekday.slice(0, 25),
      sessionsPerDay: 1,
      providers: ["claude", "codex"],
      toolCallsForSession: (n) => (n >= 20 ? null : { shell: n < 8 ? 12 : 5, read: n < 8 ? 8 : 2 }),
    });
    expect(atThreshold.persona.id).toBe("pit-crew");
    expect(atThreshold.persona.line).toBe("Your agents logged 20+ tool calls in 40% of sessions with tool counts.");
    expect(atThreshold.personaScores.find((s) => s.id === "pit-crew")).toMatchObject({
      qualified: true,
      value: 0.4,
      score: 0,
    });

    const fullScore = synthesize({
      days: everyOtherWeekday.slice(0, 20),
      sessionsPerDay: 1,
      providers: ["claude", "codex"],
      toolCallsForSession: (n) => {
        if (n === 0) return {};
        if (n === 1) return { shell: 3 };
        if (n === 2) return { shell: 8 };
        if (n < 5) return { shell: 15 };
        if (n < 10) return { shell: 30 };
        if (n < 15) return { shell: 60 };
        return { shell: 120 };
      },
    });
    expect(fullScore.persona.id).toBe("pit-crew");
    expect(fullScore.persona.line).toBe("Your agents logged 20+ tool calls in 75% of your sessions.");
    expect(fullScore.personaScores.find((s) => s.id === "pit-crew")).toMatchObject({
      qualified: true,
      value: 0.75,
      score: 1,
    });
    expect(fullScore.persona.evidence).toEqual({
      kind: "tool-calls-per-session",
      buckets: [
        { label: "0", sessions: 1 },
        { label: "1–4", sessions: 1 },
        { label: "5–9", sessions: 1 },
        { label: "10–19", sessions: 2 },
        { label: "20–49", sessions: 5 },
        { label: "50–99", sessions: 5 },
        { label: "100+", sessions: 5 },
      ],
      highlightFromIndex: 4,
      measuredSessions: 20,
    });

    // Rolled-up child tool calls count toward the parent session's 20+ total.
    const parentChildSessions: NormalizedSessionRecord[] = [];
    for (let i = 0; i < 20; i += 1) {
      const localDay = dayString(everyOtherWeekday[i]!);
      const startedAtUtc = `${localDay}T14:00:00.000Z`;
      const base: NormalizedSessionRecord = {
        schemaVersion: 1,
        hostId: "host-1",
        hostTimeZone: "UTC",
        provider: i % 2 === 0 ? "claude" : "codex",
        source: i % 2 === 0 ? "claude" : "codex",
        sessionId: `root-${i}`,
        run: { ancestorIds: [] },
        workspaceHash: null,
        startedAtUtc,
        endedAtUtc: startedAtUtc,
        activeDurationMs: 30 * MINUTE,
        localDay,
        primaryModel: "model-a",
        models: { "model-a": HEAVY_CACHE_TOTALS },
        totals: HEAVY_CACHE_TOTALS,
        tokenDefinitionApplied: "anthropic-split",
        costUsd: 1,
        cacheSavingsUsd: 0.5,
        pricingVersion: "test",
        behavior: { peakLocalHour: 14, messageCount: 5, toolCalls: { shell: 12 } },
      };
      parentChildSessions.push(base);
      if (i < 10) {
        parentChildSessions.push({
          ...base,
          sessionId: `child-${i}`,
          run: { ancestorIds: [`root-${i}`] },
          behavior: { peakLocalHour: 14, messageCount: 3, toolCalls: { read: 9 } },
        });
      }
    }
    const rolledUp = aggregateRecap({
      year: 2026,
      hostTimeZone: "UTC",
      generatedAtUtc: "2026-12-31T12:00:00.000Z",
      sessions: parentChildSessions,
    });
    expect(rolledUp.persona.id).toBe("pit-crew");
    expect(rolledUp.personaScores.find((s) => s.id === "pit-crew")).toMatchObject({
      qualified: true,
      value: 0.5,
    });
  });

  it("enforces The Encore gap boundary (7 full inactive days), min active days, and linear scoring", () => {
    // 11 active days with 5 returns fails the 12-active-day minimum.
    const tooFewDays = synthesize({
      days: [0, 1, 10, 11, 20, 21, 30, 31, 40, 41, 50],
      sessionsPerDay: 1,
      providers: ["claude", "codex"],
    });
    expect(tooFewDays.persona.id).toBe("daily-builder");
    expect(tooFewDays.personaScores.find((s) => s.id === "the-encore")).toEqual({ id: "the-encore", qualified: false });

    // Weekly cadence (every 7th day = 6 full inactive days between active days) logs 0 returns.
    const weekly = synthesize({
      days: range(4, 15, 7),
      sessionsPerDay: 1,
      providers: ["claude", "codex"],
    });
    expect(weekly.persona.id).toBe("daily-builder");
    expect(weekly.personaScores.find((s) => s.id === "the-encore")).toMatchObject({
      qualified: false,
      value: 0,
      threshold: 4,
      full: 10,
      score: 0,
    });

    // Exactly 3 returns fails (< 4); 4 returns qualifies (score 0); 10 returns hits score 1.
    const threeReturns = synthesize({
      days: [0, 1, 2, 10, 11, 12, 20, 21, 22, 30, 31, 32],
      sessionsPerDay: 1,
      providers: ["claude", "codex"],
    });
    expect(threeReturns.personaScores.find((s) => s.id === "the-encore")).toMatchObject({
      qualified: false,
      value: 3,
      score: 0,
    });

    // Day 0 -> Day 8 has 7 full inactive days (days 1..7) => return #1.
    // Day 8 -> Day 15 has 6 full inactive days (days 9..14) => NOT a return.
    const fourReturns = synthesize({
      days: [0, 8, 15, 16, 24, 25, 33, 34, 42, 43, 44, 45],
      sessionsPerDay: 1,
      providers: ["claude", "codex"],
    });
    expect(fourReturns.persona.id).toBe("the-encore");
    expect(fourReturns.persona.line).toBe("You logged 4 returns after a week or more between active days.");
    expect(fourReturns.personaScores.find((s) => s.id === "the-encore")).toMatchObject({
      qualified: true,
      value: 4,
      score: 0,
    });
    expect(fourReturns.persona.evidence).toMatchObject({
      kind: "return-grid",
      year: 2026,
      returnDayIndices: [8, 24, 33, 42],
    });

    const tenReturns = synthesize({
      days: [0, 1, 10, 20, 30, 40, 50, 60, 70, 80, 90, 100],
      sessionsPerDay: 1,
      providers: ["claude", "codex"],
    });
    expect(tenReturns.persona.id).toBe("the-encore");
    expect(tenReturns.personaScores.find((s) => s.id === "the-encore")).toMatchObject({
      qualified: true,
      value: 10,
      score: 1,
    });
  });

  it("enforces The Dispatcher thresholds, linear scoring, bucket counts, and unknown older Codex records", () => {
    // 19 measured Codex sessions + 10 older Codex sessions without directChildRunCount (unknown, NOT 0):
    // must NOT qualify and must NOT pad the 0 bucket.
    const tooFewMeasured = synthesize({
      days: everyOtherWeekday.slice(0, 29),
      sessionsPerDay: 1,
      providers: ["codex"],
      modelForSession: (n) => (n % 2 === 0 ? "gpt-6.2-sol" : "gpt-6-luna"),
      directChildRunCountForSession: (n) => (n < 19 ? 3 : undefined),
    });
    expect(tooFewMeasured.persona.id).toBe("daily-builder");
    expect(tooFewMeasured.personaScores.find((s) => s.id === "the-dispatcher")).toEqual({
      id: "the-dispatcher",
      qualified: false,
    });

    // t3-cache Codex records and non-Codex records are excluded from Dispatcher.
    const t3Only = synthesize({
      days: everyOtherWeekday.slice(0, 25),
      sessionsPerDay: 1,
      providers: ["codex"],
      modelForSession: (n) => (n % 2 === 0 ? "gpt-6.2-sol" : "gpt-6-luna"),
      sourceForSession: () => "t3-cache",
      directChildRunCountForSession: () => 4,
    });
    expect(t3Only.personaScores.find((s) => s.id === "the-dispatcher")).toEqual({
      id: "the-dispatcher",
      qualified: false,
    });

    // 20 measured Codex sessions + 10 unknown (67% coverage < 70% gate) must NOT qualify even at 100%.
    const lowCoverage = synthesize({
      days: everyOtherWeekday.slice(0, 30),
      sessionsPerDay: 1,
      providers: ["codex"],
      modelForSession: (n) => (n % 2 === 0 ? "gpt-6.2-sol" : "gpt-6-luna"),
      directChildRunCountForSession: (n) => (n >= 20 ? undefined : 4),
    });
    expect(lowCoverage.persona.id).toBe("daily-builder");
    expect(lowCoverage.personaScores.find((s) => s.id === "the-dispatcher")).toEqual({
      id: "the-dispatcher",
      qualified: false,
    });

    // 20 measured Codex sessions + 5 unknown older Codex sessions (80% coverage >= 70% gate):
    // 5/20 = 25% fails; 6/20 = 30% qualifies (score 0); 13/20 = 65% hits score 1.
    const below = synthesize({
      days: everyOtherWeekday.slice(0, 25),
      sessionsPerDay: 1,
      providers: ["codex"],
      modelForSession: (n) => (n % 2 === 0 ? "gpt-6.2-sol" : "gpt-6-luna"),
      directChildRunCountForSession: (n) => (n >= 20 ? undefined : n < 5 ? 2 : 1),
    });
    expect(below.persona.id).toBe("daily-builder");
    expect(below.personaScores.find((s) => s.id === "the-dispatcher")).toMatchObject({
      qualified: false,
      value: 0.25,
      threshold: 0.3,
      full: 0.65,
      score: 0,
    });

    const atThreshold = synthesize({
      days: everyOtherWeekday.slice(0, 25),
      sessionsPerDay: 1,
      providers: ["codex"],
      modelForSession: (n) => (n % 2 === 0 ? "gpt-6.2-sol" : "gpt-6-luna"),
      directChildRunCountForSession: (n) => (n >= 20 ? undefined : n < 6 ? 2 : 0),
    });
    expect(atThreshold.persona.id).toBe("the-dispatcher");
    expect(atThreshold.persona.line).toBe("You sent in two or more subagents in 30% of measured Codex sessions.");
    expect(atThreshold.personaScores.find((s) => s.id === "the-dispatcher")).toMatchObject({
      qualified: true,
      value: 0.3,
      score: 0,
    });

    const fullScore = synthesize({
      days: everyOtherWeekday.slice(0, 20),
      sessionsPerDay: 1,
      providers: ["codex"],
      modelForSession: (n) => (n % 2 === 0 ? "gpt-6.2-sol" : "gpt-6-luna"),
      directChildRunCountForSession: (n) => {
        if (n < 4) return 0;
        if (n < 7) return 1;
        if (n < 15) return 3;
        return 6;
      },
    });
    expect(fullScore.persona.id).toBe("the-dispatcher");
    expect(fullScore.persona.line).toBe("You sent in two or more subagents in 65% of Codex sessions.");
    expect(fullScore.personaScores.find((s) => s.id === "the-dispatcher")).toMatchObject({
      qualified: true,
      value: 0.65,
      score: 1,
    });
    expect(fullScore.persona.evidence).toEqual({
      kind: "child-runs-per-session",
      buckets: [
        { label: "0", sessions: 4 },
        { label: "1", sessions: 3 },
        { label: "2–4", sessions: 8 },
        { label: "5+", sessions: 5 },
      ],
      highlightFromIndex: 2,
      measuredSessions: 20,
    });
  });
});
