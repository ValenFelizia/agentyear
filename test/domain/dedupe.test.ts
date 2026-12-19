import { describe, expect, it } from "vitest";
import {
  mergeSessionRecords,
  sessionDedupeKey,
  shouldReplaceSession,
  shouldUpsertLedgerSession,
} from "../../src/domain/dedupe.js";
import { yearPieceSessionId } from "../../src/domain/sessionRuns.js";
import { EMPTY_TOKENS } from "../../src/domain/tokens.js";
import type {
  BehavioralSignals,
  NormalizedSessionRecord,
  NormalizedTokens,
} from "../../src/domain/types.js";

function makeTokens(
  overrides: Partial<NormalizedTokens> = {},
): NormalizedTokens {
  return {
    uncachedInputTokens: 100,
    cachedInputTokens: 200,
    cacheCreationTokens: 50,
    outputTokens: 300,
    reasoningTokens: 40,
    ...overrides,
  };
}

function makeBehavior(
  overrides: Partial<BehavioralSignals> = {},
): BehavioralSignals {
  return {
    toolCalls: { Read: 3 },
    messageCount: 10,
    peakLocalHour: 14,
    ...overrides,
  };
}

function makeSession(
  overrides: Partial<NormalizedSessionRecord> = {},
): NormalizedSessionRecord {
  const totals = overrides.totals ?? makeTokens();
  const primaryModel = overrides.primaryModel ?? "claude-sonnet-4-5";
  return {
    schemaVersion: 1,
    hostId: "host-1",
    hostTimeZone: "UTC",
    provider: "claude",
    source: "claude",
    sessionId: "sess-1",
    workspaceHash: "0123456789abcdef",
    startedAtUtc: "2026-04-10T10:00:00.000Z",
    endedAtUtc: "2026-04-10T10:15:00.000Z",
    localDay: "2026-04-10",
    primaryModel,
    models: { [primaryModel]: totals },
    totals,
    tokenDefinitionApplied: "anthropic-split",
    costUsd: 0.25,
    cacheSavingsUsd: 0.05,
    pricingVersion: "litellm-2026-12-06",
    behavior: makeBehavior(),
    ...overrides,
  };
}

describe("sessionDedupeKey", () => {
  it("generates matching keys for identical identity tuples and distinct keys otherwise", () => {
    const base = { hostId: "h1", provider: "claude", sessionId: "s1", localDay: "2027-01-02" } as const;
    expect(sessionDedupeKey(base)).toBe(sessionDedupeKey({ ...base }));
    expect(sessionDedupeKey(base)).not.toBe(
      sessionDedupeKey({ ...base, hostId: "h2" }),
    );
    expect(sessionDedupeKey(base)).not.toBe(
      sessionDedupeKey({ ...base, provider: "codex" }),
    );
    expect(sessionDedupeKey(base)).not.toBe(
      sessionDedupeKey({ ...base, sessionId: "s2" }),
    );
    expect(sessionDedupeKey(base)).not.toBe(
      sessionDedupeKey({ ...base, localDay: "2026-12-30" }),
    );
    expect(sessionDedupeKey(base)).toBe(
      sessionDedupeKey({ ...base, sessionId: yearPieceSessionId("s1", "2027"), localDay: "2027-03-01" }),
    );
  });

  it("avoids collisions when IDs contain delimiters like colons or slashes", () => {
    expect(
      sessionDedupeKey({ hostId: "a:b", provider: "claude", sessionId: "c", localDay: "2026-01-01" }),
    ).not.toBe(
      sessionDedupeKey({ hostId: "a", provider: "claude", sessionId: "b:c", localDay: "2026-01-01" }),
    );

    expect(
      sessionDedupeKey({
        hostId: "host/1",
        provider: "codex",
        sessionId: "sess",
        localDay: "2026-01-01",
      }),
    ).not.toBe(
      sessionDedupeKey({
        hostId: "host",
        provider: "codex",
        sessionId: "1/sess",
        localDay: "2026-01-01",
      }),
    );
  });
});

describe("shouldReplaceSession", () => {
  it("enforces strict 3-tier origin precedence native > ledger > t3-cache", () => {
    const lowerButRicher = makeSession({
      endedAtUtc: "2026-04-10T12:00:00.000Z",
      totals: makeTokens({ outputTokens: 9_999 }),
      behavior: makeBehavior(),
    });
    const higherButMinimal = makeSession({
      endedAtUtc: "2026-04-10T10:05:00.000Z",
      totals: makeTokens({ outputTokens: 10 }),
      behavior: null,
    });

    expect(
      shouldReplaceSession(
        { origin: "ledger", record: lowerButRicher },
        { origin: "native", record: higherButMinimal },
      ),
    ).toBe(true);
    expect(
      shouldReplaceSession(
        { origin: "t3-cache", record: lowerButRicher },
        { origin: "native", record: higherButMinimal },
      ),
    ).toBe(true);
    expect(
      shouldReplaceSession(
        { origin: "t3-cache", record: lowerButRicher },
        { origin: "ledger", record: higherButMinimal },
      ),
    ).toBe(true);

    expect(
      shouldReplaceSession(
        { origin: "native", record: higherButMinimal },
        { origin: "ledger", record: lowerButRicher },
      ),
    ).toBe(false);
    expect(
      shouldReplaceSession(
        { origin: "native", record: higherButMinimal },
        { origin: "t3-cache", record: lowerButRicher },
      ),
    ).toBe(false);
    expect(
      shouldReplaceSession(
        { origin: "ledger", record: higherButMinimal },
        { origin: "t3-cache", record: lowerButRicher },
      ),
    ).toBe(false);
  });

  it("breaks equal-origin ties by newer endedAtUtc, then higher outputTokens, then non-null behavior", () => {
    const older = makeSession({
      endedAtUtc: "2026-04-10T10:10:00.000Z",
      totals: makeTokens({ outputTokens: 1000 }),
      behavior: makeBehavior(),
    });
    const newer = makeSession({
      endedAtUtc: "2026-04-10T10:20:00.000Z",
      totals: makeTokens({ outputTokens: 100 }),
      behavior: null,
    });

    expect(
      shouldReplaceSession(
        { origin: "ledger", record: older },
        { origin: "ledger", record: newer },
      ),
    ).toBe(true);
    expect(
      shouldReplaceSession(
        { origin: "ledger", record: newer },
        { origin: "ledger", record: older },
      ),
    ).toBe(false);

    const sameEndLowerOutput = makeSession({
      endedAtUtc: "2026-04-10T10:15:00Z",
      totals: makeTokens({ outputTokens: 200 }),
      behavior: makeBehavior(),
    });
    const sameEndHigherOutput = makeSession({
      endedAtUtc: "2026-04-10T10:15:00.000Z",
      totals: makeTokens({ outputTokens: 400 }),
      behavior: null,
    });

    expect(
      shouldReplaceSession(
        { origin: "native", record: sameEndLowerOutput },
        { origin: "native", record: sameEndHigherOutput },
      ),
    ).toBe(true);
    expect(
      shouldReplaceSession(
        { origin: "native", record: sameEndHigherOutput },
        { origin: "native", record: sameEndLowerOutput },
      ),
    ).toBe(false);

    const withoutBehavior = makeSession({ behavior: null });
    const withBehavior = makeSession({ behavior: makeBehavior() });

    expect(
      shouldReplaceSession(
        { origin: "ledger", record: withoutBehavior },
        { origin: "ledger", record: withBehavior },
      ),
    ).toBe(true);
    expect(
      shouldReplaceSession(
        { origin: "ledger", record: withBehavior },
        { origin: "ledger", record: withoutBehavior },
      ),
    ).toBe(false);
    expect(
      shouldReplaceSession(
        { origin: "ledger", record: withBehavior },
        { origin: "ledger", record: makeSession({ behavior: makeBehavior() }) },
      ),
    ).toBe(false);
    expect(
      shouldReplaceSession(
        { origin: "ledger", record: withoutBehavior },
        { origin: "ledger", record: makeSession({ behavior: null }) },
      ),
    ).toBe(false);
  });
});

describe("mergeSessionRecords", () => {
  it("only drops Cursor metadata for the same host and local year, keeping both T3 billing streams", () => {
    const cursor = makeSession({
      provider: "cursor", source: "cursor", usageUnavailable: true,
      totals: EMPTY_TOKENS, costUsd: null,
    });
    const otherHost = { ...cursor, hostId: "host-2" };
    const otherYear = { ...cursor, localDay: "2025-12-31" };
    const build = makeSession({ provider: "grok-build", source: "t3-cache", sessionId: "sess-1@2026" });
    const bot = makeSession({ provider: "grok-bot", source: "t3-cache" });
    const merged = mergeSessionRecords([
      { origin: "ledger", sessions: [build, bot] },
      { origin: "native", sessions: [cursor, otherHost, otherYear] },
    ]);
    expect(merged).toHaveLength(4);
    expect(merged).toEqual(expect.arrayContaining([otherHost, otherYear, build, bot]));
  });

  it("merges across all three tiers without double counting regardless of batch order", () => {
    const cacheCopy = makeSession({
      sessionId: "shared-1",
      source: "t3-cache",
      totals: makeTokens({ outputTokens: 900 }),
      behavior: null,
    });
    const ledgerCopy = makeSession({
      sessionId: "shared-1",
      source: "claude",
      totals: makeTokens({ outputTokens: 800 }),
      behavior: null,
    });
    const nativeCopy = makeSession({
      sessionId: "shared-1",
      source: "claude",
      totals: makeTokens({ outputTokens: 500 }),
      behavior: makeBehavior({ messageCount: 22 }),
    });

    const ledgerOnly = makeSession({
      sessionId: "ledger-only",
      startedAtUtc: "2026-03-01T08:00:00.000Z",
      endedAtUtc: "2026-03-01T08:30:00.000Z",
      localDay: "2026-03-01",
      totals: makeTokens({ outputTokens: 700 }),
    });
    const cacheOnly = makeSession({
      sessionId: "cache-only",
      source: "t3-cache",
      startedAtUtc: "2026-02-01T08:00:00.000Z",
      endedAtUtc: "2026-02-01T08:30:00.000Z",
      localDay: "2026-02-01",
      totals: makeTokens({ outputTokens: 400 }),
      behavior: null,
    });

    const forward = mergeSessionRecords([
      { origin: "t3-cache", sessions: [cacheCopy, cacheOnly] },
      { origin: "ledger", sessions: [ledgerCopy, ledgerOnly] },
      { origin: "native", sessions: [nativeCopy] },
    ]);

    const reversed = mergeSessionRecords([
      { origin: "native", sessions: [nativeCopy] },
      { origin: "ledger", sessions: [ledgerCopy, ledgerOnly] },
      { origin: "t3-cache", sessions: [cacheCopy, cacheOnly] },
    ]);

    expect(forward).toEqual(reversed);
    expect(forward).toHaveLength(3);

    const shared = forward.find((record) => record.sessionId === "shared-1");
    expect(shared?.totals.outputTokens).toBe(500);
    expect(shared?.behavior?.messageCount).toBe(22);
    expect(
      forward.reduce((sum, record) => sum + record.totals.outputTokens, 0),
    ).toBe(1600);
  });

  it("keeps distinct sessions that share sessionId across different hosts or providers", () => {
    const merged = mergeSessionRecords([
      {
        origin: "native",
        sessions: [
          makeSession({ hostId: "host-a", provider: "claude", sessionId: "s1" }),
          makeSession({ hostId: "host-b", provider: "claude", sessionId: "s1" }),
          makeSession({
            hostId: "host-a",
            provider: "codex",
            source: "codex",
            sessionId: "s1",
          }),
        ],
      },
    ]);

    expect(merged).toHaveLength(3);
  });

  it("sorts merged records deterministically by startedAtUtc, provider, sessionId, then hostId", () => {
    const records = [
      makeSession({
        startedAtUtc: "2026-05-01T10:00:00.500Z",
        provider: "claude",
        sessionId: "later",
        hostId: "host-1",
      }),
      makeSession({
        startedAtUtc: "2026-05-01T10:00:00Z",
        provider: "codex",
        source: "codex",
        sessionId: "a",
        hostId: "host-1",
      }),
      makeSession({
        startedAtUtc: "2026-05-01T10:00:00Z",
        provider: "claude",
        sessionId: "b",
        hostId: "host-1",
      }),
      makeSession({
        startedAtUtc: "2026-05-01T10:00:00Z",
        provider: "claude",
        sessionId: "a",
        hostId: "host-2",
      }),
      makeSession({
        startedAtUtc: "2026-05-01T10:00:00Z",
        provider: "claude",
        sessionId: "a",
        hostId: "host-1",
      }),
    ];

    const merged = mergeSessionRecords([{ origin: "native", sessions: records }]);

    expect(
      merged.map((r) => [r.startedAtUtc, r.provider, r.sessionId, r.hostId]),
    ).toEqual([
      ["2026-05-01T10:00:00Z", "claude", "a", "host-1"],
      ["2026-05-01T10:00:00Z", "claude", "a", "host-2"],
      ["2026-05-01T10:00:00Z", "claude", "b", "host-1"],
      ["2026-05-01T10:00:00Z", "codex", "a", "host-1"],
      ["2026-05-01T10:00:00.500Z", "claude", "later", "host-1"],
    ]);
  });

  it("treats equivalent UTC instant formats as equal before provider tie-breaking", () => {
    const merged = mergeSessionRecords([
      {
        origin: "native",
        sessions: [
          makeSession({
            startedAtUtc: "2026-05-01T10:00:00.000Z",
            provider: "codex",
            source: "codex",
            sessionId: "s1",
          }),
          makeSession({
            startedAtUtc: "2026-05-01T10:00:00Z",
            provider: "claude",
            source: "claude",
            sessionId: "s1",
          }),
        ],
      },
    ]);

    expect(merged.map((r) => r.provider)).toEqual(["claude", "codex"]);
  });

  it("does not promote t3-cache-sourced ledger records above fresher live t3-cache scans", () => {
    const archivedCache = makeSession({
      sessionId: "cached-1",
      source: "t3-cache",
      endedAtUtc: "2026-04-10T10:05:00.000Z",
      totals: makeTokens({ outputTokens: 100 }),
      behavior: null,
    });
    const fresherLiveCache = makeSession({
      sessionId: "cached-1",
      source: "t3-cache",
      endedAtUtc: "2026-04-10T10:25:00.000Z",
      totals: makeTokens({ outputTokens: 350 }),
      behavior: null,
    });

    const merged = mergeSessionRecords([
      { origin: "ledger", sessions: [archivedCache] },
      { origin: "t3-cache", sessions: [fresherLiveCache] },
    ]);

    expect(merged).toHaveLength(1);
    expect(merged[0]?.totals.outputTokens).toBe(350);
  });

  it("refuses regressive overwrites in shouldUpsertLedgerSession", () => {
    const completeArchive = makeSession({
      sessionId: "s-archive",
      source: "claude",
      endedAtUtc: "2026-04-10T10:30:00.000Z",
      totals: makeTokens({ outputTokens: 900 }),
    });
    const truncatedNative = makeSession({
      sessionId: "s-archive",
      source: "claude",
      endedAtUtc: "2026-04-10T10:15:00.000Z",
      totals: makeTokens({ outputTokens: 200 }),
    });
    const extendedNative = makeSession({
      sessionId: "s-archive",
      source: "claude",
      endedAtUtc: "2026-04-10T10:45:00.000Z",
      totals: makeTokens({ outputTokens: 1200 }),
    });

    expect(
      shouldUpsertLedgerSession(
        { origin: "ledger", record: completeArchive },
        { origin: "native", record: truncatedNative },
      ),
    ).toBe(false);
    expect(
      shouldUpsertLedgerSession(
        { origin: "ledger", record: completeArchive },
        { origin: "native", record: extendedNative },
      ),
    ).toBe(true);
    expect(
      shouldUpsertLedgerSession(
        { origin: "ledger", record: completeArchive },
        { origin: "t3-cache", record: extendedNative },
      ),
    ).toBe(false);

    // Idempotent: unchanged native re-scan must not rewrite an archived native record
    expect(
      shouldUpsertLedgerSession(
        { origin: "ledger", record: completeArchive },
        { origin: "native", record: { ...completeArchive } },
      ),
    ).toBe(false);

    // Must not drop archived behavior or replace valid timestamp with invalid one
    expect(
      shouldUpsertLedgerSession(
        { origin: "ledger", record: completeArchive },
        { origin: "native", record: { ...completeArchive, behavior: null } },
      ),
    ).toBe(false);
    expect(
      shouldUpsertLedgerSession(
        { origin: "ledger", record: completeArchive },
        {
          origin: "native",
          record: {
            ...completeArchive,
            endedAtUtc: "not-a-date",
            totals: makeTokens({ outputTokens: 1500 }),
          },
        },
      ),
    ).toBe(false);

    // An earlier end is accepted only as the stale-end correction that adds
    // active time, and never when it costs output tokens or precedence.
    const correctedEnd = {
      ...completeArchive,
      endedAtUtc: "2026-04-10T10:20:00.000Z",
      activeDurationMs: 20 * 60_000,
    };
    expect(
      shouldUpsertLedgerSession(
        { origin: "ledger", record: completeArchive },
        { origin: "native", record: correctedEnd },
      ),
    ).toBe(true);
    expect(
      shouldUpsertLedgerSession(
        { origin: "ledger", record: correctedEnd },
        { origin: "native", record: { ...correctedEnd } },
      ),
    ).toBe(false);
    expect(
      shouldUpsertLedgerSession(
        { origin: "ledger", record: completeArchive },
        { origin: "native", record: { ...truncatedNative, activeDurationMs: 60_000 } },
      ),
    ).toBe(false);
    expect(
      shouldUpsertLedgerSession(
        { origin: "ledger", record: completeArchive },
        { origin: "t3-cache", record: correctedEnd },
      ),
    ).toBe(false);

    // Must not regress a complete t3-cache archive, but should upgrade on equal/better native scan
    const cachedArchive = makeSession({
      sessionId: "s-cache-archive",
      source: "t3-cache",
      endedAtUtc: "2026-04-10T10:30:00.000Z",
      totals: makeTokens({ outputTokens: 900 }),
      behavior: null,
    });
    expect(
      shouldUpsertLedgerSession(
        { origin: "ledger", record: cachedArchive },
        { origin: "native", record: truncatedNative },
      ),
    ).toBe(false);
    expect(
      shouldUpsertLedgerSession(
        { origin: "ledger", record: cachedArchive },
        { origin: "native", record: completeArchive },
      ),
    ).toBe(true);
  });

  it("deduplicates duplicate records within the same batch using equal-origin tie-breakers", () => {
    const merged = mergeSessionRecords([
      {
        origin: "ledger",
        sessions: [
          makeSession({
            sessionId: "dup",
            endedAtUtc: "2026-04-10T10:10:00.000Z",
            totals: makeTokens({ outputTokens: 100 }),
          }),
          makeSession({
            sessionId: "dup",
            endedAtUtc: "2026-04-10T10:30:00.000Z",
            totals: makeTokens({ outputTokens: 250 }),
          }),
        ],
      },
    ]);

    expect(merged).toHaveLength(1);
    expect(merged[0]?.endedAtUtc).toBe("2026-04-10T10:30:00.000Z");
    expect(merged[0]?.totals.outputTokens).toBe(250);
  });

  it("returns an empty array when given no batches or empty batches", () => {
    expect(mergeSessionRecords([])).toEqual([]);
    expect(mergeSessionRecords([{ origin: "native", sessions: [] }])).toEqual(
      [],
    );
  });
});
