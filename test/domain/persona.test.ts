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
      sessions.push({
        schemaVersion: 1,
        hostId: "host-1",
        hostTimeZone: "UTC",
        provider,
        source: provider,
        sessionId: `s-${n}`,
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
        behavior: profile.messagePeakHour === undefined
          ? null
          : { peakLocalHour: profile.messagePeakHour, messageCount: 10, toolCalls: {}, durationMs: 0 },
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
    expect(report.persona.line).toBe("Median session 1h 30m, and one session added up to 5h 59m of active time.");
  });
});
