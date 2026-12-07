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
  readonly outputByProvider?: Readonly<Partial<Record<ProviderId, number>>>;
}

function dayString(offset: number): string {
  return new Date(Date.UTC(2026, 0, 1) + offset * 86_400_000).toISOString().slice(0, 10);
}

function synthesize(profile: Profile): RecapReport {
  const providers = profile.providers ?? ["claude"];
  const perDay = profile.sessionsPerDay ?? 2;
  const sessions: NormalizedSessionRecord[] = [];
  for (const offset of profile.days) {
    const localDay = dayString(offset);
    for (let i = 0; i < perDay; i += 1) {
      const n = sessions.length;
      const hour = typeof profile.hour === "function" ? profile.hour(n) : (profile.hour ?? 14);
      const durationMs =
        typeof profile.durationMs === "function"
          ? profile.durationMs(n)
          : (profile.durationMs ?? 30 * MINUTE);
      const provider = providers[n % providers.length]!;
      const totals = {
        ...HEAVY_CACHE_TOTALS,
        outputTokens: profile.outputByProvider?.[provider] ?? HEAVY_CACHE_TOTALS.outputTokens,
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
        primaryModel: `${provider}-model`,
        models: { [`${provider}-model`]: totals },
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
    evidence: "agent-months",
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
    profile: { days: everyOtherWeekday, providers: ["claude", "codex"] },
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
  });

  it("carries no alternate when only one persona qualifies, even in a short history", () => {
    const conductor = synthesize(PROFILES[0]!.profile);
    expect(conductor.alternatePersona).toBeNull();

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
  });

  it.each([
    { start: 23, messagePeak: 22, id: "night-owl", window: "10 pm and 4 am" },
    { start: 7, messagePeak: 5, id: "early-bird", window: "5 am and 9 am" },
  ])("describes the start-hour bars for $id", ({ start, messagePeak, id, window }) => {
    const report = synthesize({
      days: everyOtherWeekday, hour: (n) => n % 2 === 0 ? start : 14, messagePeakHour: messagePeak,
    });
    expect(report.peakLocalHour).toBe(messagePeak);
    expect(report.persona).toMatchObject({
      id, line: `50% of your sessions started between ${window}.`, evidence: { kind: "hours" },
    });
    const evidence = report.persona.evidence;
    if (evidence.kind !== "hours") throw new Error("Expected session start-hour evidence");
    expect(evidence.sessionsByHour[start]).toBe(everyOtherWeekday.length);
    expect(evidence.sessionsByHour[messagePeak]).toBe(0);
  });

  it.each([
    { days: [10], expected: "day-grid" },
    { days: range(0, 31), expected: "streak-grid" },
  ])("draws recorded $expected days past the current local date", ({ days, expected }) => {
    const report = synthesize({ days, providers: ["claude", "codex"], asOfLocalDay: dayString(9) });
    expect(report.persona.evidence).toMatchObject({ kind: expected, lastDayIndex: days.at(-1) });
  });

  it("uses output share for Conductor qualification and its monthly evidence", () => {
    const profile: Profile = {
      days: everyOtherWeekday,
      sessionsPerDay: 3,
      providers: ["claude", "codex", "opencode"],
    };
    const conductor = synthesize({
      ...profile,
      outputByProvider: { claude: 5_000, codex: 3_500, opencode: 1_500 },
    });
    expect(conductor.persona.id).toBe("multi-agent-conductor");
    expect(conductor.persona.evidence).toMatchObject({
      kind: "agent-months",
      providers: ["claude", "codex", "opencode"],
    });
    const evidence = conductor.persona.evidence;
    if (evidence.kind === "agent-months") {
      expect(evidence.monthlyOutputTokens[0]).toEqual([60_000, 42_000, 18_000]);
    }
    const belowThreshold = synthesize({
      ...profile,
      outputByProvider: { claude: 5_001, codex: 3_500, opencode: 1_499 },
    });
    expect(belowThreshold.persona.id).toBe("daily-builder");
  });

  it("requires a session longer than four hours for Marathoner", () => {
    const profile: Profile = {
      days: everyOtherWeekday,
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
    expect(report.persona.line).toBe("Median session 1h 30m, and your longest ran 5h 59m.");
  });
});
