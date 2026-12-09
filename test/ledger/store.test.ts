import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  utimes,
  writeFile,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type {
  BehavioralSignals,
  NormalizedSessionRecord,
  NormalizedTokens,
} from "../../src/domain/types.js";
import {
  getOrCreateHostId,
  readLedgerSessions,
  resolveAgentyearHome,
  upsertLedgerSessions,
  withFileLock,
} from "../../src/ledger/store.js";

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const tempDirs: string[] = [];

async function createTempDir(): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), "agentyear-ledger-store-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) {
      await rm(dir, { recursive: true, force: true });
    }
  }
});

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
    toolCalls: { Read: 2, Edit: 1 },
    messageCount: 6,
    peakLocalHour: 15,
    ...overrides,
  };
}

function makeSession(
  overrides: Partial<NormalizedSessionRecord> = {},
): NormalizedSessionRecord {
  const totals = overrides.totals ?? makeTokens();
  const primaryModel = overrides.primaryModel ?? "claude-sonnet-4-6";
  return {
    schemaVersion: 1,
    hostId: "host-alpha",
    hostTimeZone: "UTC",
    provider: "claude",
    source: "claude",
    sessionId: "sess-1",
    workspaceHash: "abcdef0123456789",
    startedAtUtc: "2026-06-15T10:00:00.000Z",
    endedAtUtc: "2026-06-15T10:15:00.000Z",
    localDay: "2026-06-15",
    primaryModel,
    models: { [primaryModel]: totals },
    totals,
    tokenDefinitionApplied: "anthropic-split",
    costUsd: 0.42,
    cacheSavingsUsd: 0.11,
    pricingVersion: "litellm-2026-01-01",
    behavior: makeBehavior(),
    ...overrides,
  };
}

describe("resolveAgentyearHome", () => {
  it("uses trimmed AGENTYEAR_HOME when set and falls back to <homeDir>/.agentyear", () => {
    const homeDir = path.join(os.tmpdir(), "fake-home");
    expect(resolveAgentyearHome({}, homeDir)).toBe(
      path.join(homeDir, ".agentyear"),
    );
    expect(resolveAgentyearHome({ AGENTYEAR_HOME: "   " }, homeDir)).toBe(
      path.join(homeDir, ".agentyear"),
    );
    const custom = path.join(homeDir, "custom-ledger");
    expect(
      resolveAgentyearHome({ AGENTYEAR_HOME: `  ${custom}  ` }, homeDir),
    ).toBe(custom);
  });
});

describe("getOrCreateHostId", () => {
  it("creates a stable UUID on disk and reuses it across calls", async () => {
    const dir = await createTempDir();
    const agentyearHome = path.join(dir, ".agentyear");

    const first = await getOrCreateHostId(agentyearHome);
    expect(first).toMatch(UUID_PATTERN);

    const onDisk = (
      await readFile(path.join(agentyearHome, "host-id"), "utf8")
    ).trim();
    expect(onDisk).toBe(first);

    const second = await getOrCreateHostId(agentyearHome);
    expect(second).toBe(first);

    const entries = await readdir(agentyearHome);
    expect(entries).toEqual(["host-id"]);
  });
});

describe("upsertLedgerSessions and readLedgerSessions", () => {
  it("keeps child ancestry when rewriting a month with duplicate rows", async () => {
    const home = await createTempDir();
    const cached = makeSession({ source: "t3-cache", sessionId: "child" });
    const native = makeSession({
      sessionId: "child",
      totals: makeTokens({
        uncachedInputTokens: 0, cachedInputTokens: 0, cacheCreationTokens: 0,
        outputTokens: 0, reasoningTokens: 0,
      }),
      models: {},
      run: { ancestorIds: ["root"] },
    });
    const dir = path.join(home, "ledger", "v1", cached.hostId);
    await mkdir(dir, { recursive: true });
    await writeFile(path.join(dir, "2026-06.jsonl"), [
      JSON.stringify(native), JSON.stringify(cached), "",
    ].join("\n"));

    await upsertLedgerSessions(home, [{ origin: "native", record: makeSession({ sessionId: "root" }) }]);
    const child = (await readLedgerSessions(home)).find((record) => record.sessionId === "child");
    expect(child).toMatchObject({
      source: "t3-cache", totals: { outputTokens: 300 }, run: { ancestorIds: ["root"] },
    });
  });

  it("writes per-host monthly JSONL files, skips identical re-runs, and preserves historical costUsd/pricingVersion", async () => {
    const agentyearHome = await createTempDir();
    const hostId = await getOrCreateHostId(agentyearHome);

    const juneLater = makeSession({
      hostId,
      sessionId: "sess-b",
      startedAtUtc: "2026-06-20T12:00:00.000Z",
      endedAtUtc: "2026-06-20T12:30:00.000Z",
      localDay: "2026-06-20",
      costUsd: 1.25,
      pricingVersion: "litellm-2026-06-01",
    });
    const juneEarlier = makeSession({
      hostId,
      sessionId: "sess-a",
      startedAtUtc: "2026-06-05T08:00:00.000Z",
      endedAtUtc: "2026-06-05T08:20:00.000Z",
      localDay: "2026-06-05",
      costUsd: 0.75,
      pricingVersion: "litellm-2026-06-01",
    });
    const prevYear = makeSession({
      hostId,
      provider: "codex",
      source: "codex",
      sessionId: "sess-2025",
      startedAtUtc: "2025-12-10T09:00:00.000Z",
      endedAtUtc: "2025-12-10T09:45:00.000Z",
      localDay: "2025-12-10",
      tokenDefinitionApplied: "openai-inclusive",
    });

    const firstResult = await upsertLedgerSessions(agentyearHome, [
      { origin: "native", record: juneLater },
      { origin: "native", record: juneEarlier },
      { origin: "native", record: prevYear },
    ]);
    expect(firstResult).toEqual({
      added: 3,
      updated: 0,
      skipped: 0,
      filesWritten: 2,
    });

    const hostDir = path.join(agentyearHome, "ledger", "v1", hostId);
    const files = (await readdir(hostDir)).sort();
    expect(files).toEqual(["2025-12.jsonl", "2026-06.jsonl"]);

    const juneRaw = await readFile(path.join(hostDir, "2026-06.jsonl"), "utf8");
    expect(juneRaw.endsWith("\n")).toBe(true);
    const juneLines = juneRaw.trim().split("\n");
    expect(juneLines).toHaveLength(2);
    expect(JSON.parse(juneLines[0]!).sessionId).toBe("sess-a");
    expect(JSON.parse(juneLines[1]!).sessionId).toBe("sess-b");

    // Re-running with identical data skips everything without rewriting files
    const secondResult = await upsertLedgerSessions(agentyearHome, [
      { origin: "native", record: juneLater },
      { origin: "native", record: juneEarlier },
    ]);
    expect(secondResult).toEqual({
      added: 0,
      updated: 0,
      skipped: 2,
      filesWritten: 0,
    });

    // Re-running with repriced identical sessions must preserve historical costUsd & pricingVersion
    const repricedResult = await upsertLedgerSessions(agentyearHome, [
      {
        origin: "native",
        record: {
          ...juneEarlier,
          costUsd: 99.99,
          pricingVersion: "litellm-2027-01-01",
        },
      },
    ]);
    expect(repricedResult).toEqual({
      added: 0,
      updated: 0,
      skipped: 1,
      filesWritten: 0,
    });

    const allRead = await readLedgerSessions(agentyearHome);
    expect(allRead).toHaveLength(3);
    expect(allRead.map((r) => r.sessionId)).toEqual([
      "sess-2025",
      "sess-a",
      "sess-b",
    ]);

    const read2026 = await readLedgerSessions(agentyearHome, { year: 2026 });
    expect(read2026.map((r) => r.sessionId)).toEqual(["sess-a", "sess-b"]);
    expect(read2026[0]?.costUsd).toBe(0.75);
    expect(read2026[0]?.pricingVersion).toBe("litellm-2026-06-01");

    const read2025 = await readLedgerSessions(agentyearHome, { year: 2025 });
    expect(read2025.map((r) => r.sessionId)).toEqual(["sess-2025"]);
  });

  it("reads v0.1.x rows that carry the elapsed durationMs without exposing it, and keeps writing it for older readers", async () => {
    const agentyearHome = await createTempDir();
    const hostId = await getOrCreateHostId(agentyearHome);
    const hostDir = path.join(agentyearHome, "ledger", "v1", hostId);
    await mkdir(hostDir, { recursive: true });
    const legacy = makeSession({ hostId, sessionId: "sess-legacy", activeDurationMs: 5 * 60_000 });
    const filePath = path.join(hostDir, "2026-06.jsonl");
    await writeFile(
      filePath,
      JSON.stringify({ ...legacy, behavior: { ...legacy.behavior, durationMs: 15 * 60_000 } }) + "\n",
    );

    const [loaded] = await readLedgerSessions(agentyearHome);
    expect(loaded).toEqual(legacy);
    expect(loaded?.behavior).not.toHaveProperty("durationMs");

    await upsertLedgerSessions(agentyearHome, [
      {
        origin: "native",
        record: makeSession({
          hostId,
          sessionId: "sess-new",
          startedAtUtc: "2026-06-20T12:00:00.000Z",
          endedAtUtc: "2026-06-20T12:30:00.000Z",
          localDay: "2026-06-20",
        }),
      },
    ]);
    const rows = (await readFile(filePath, "utf8")).trim().split("\n").map((line) => JSON.parse(line));
    expect(rows.map((row) => [row.sessionId, row.behavior.durationMs])).toEqual([
      ["sess-legacy", 15 * 60_000],
      ["sess-new", 30 * 60_000],
    ]);
  });

  it("keeps a row whose daily detail is malformed and reads its usage as undated", async () => {
    const agentyearHome = await createTempDir();
    const hostId = await getOrCreateHostId(agentyearHome);
    const hostDir = path.join(agentyearHome, "ledger", "v1", hostId);
    await mkdir(hostDir, { recursive: true });
    const sessions = [
      makeSession({ hostId, sessionId: "negative" }),
      makeSession({ hostId, sessionId: "bad-key" }),
      makeSession({ hostId, sessionId: "not-a-map" }),
    ];
    const malformed = [{ "2026-06-15": -5 }, { "June 15": 10 }, "2026-06-15"];
    await writeFile(
      path.join(hostDir, "2026-06.jsonl"),
      sessions.map((session, i) => JSON.stringify({ ...session, dailyTokens: malformed[i] })).join("\n") + "\n",
    );

    const loaded = await readLedgerSessions(agentyearHome);
    expect(loaded.map((record) => record.sessionId).sort()).toEqual(["bad-key", "negative", "not-a-map"]);
    for (const record of loaded) expect(record).not.toHaveProperty("dailyTokens");
  });

  it("refuses truncated or older overwrites and upgrades t3-cache archives when native scan arrives", async () => {
    const agentyearHome = await createTempDir();

    const completeNative = makeSession({
      sessionId: "sess-native",
      source: "claude",
      endedAtUtc: "2026-06-15T10:30:00.000Z",
      totals: makeTokens({ outputTokens: 800 }),
      behavior: makeBehavior({ messageCount: 12 }),
    });
    const archivedCache = makeSession({
      sessionId: "sess-cached",
      source: "t3-cache",
      endedAtUtc: "2026-06-15T11:30:00.000Z",
      totals: makeTokens({ outputTokens: 500 }),
      behavior: null,
    });

    await upsertLedgerSessions(agentyearHome, [
      { origin: "native", record: completeNative },
      { origin: "t3-cache", record: archivedCache },
    ]);

    // Truncated native scan and older scan must be skipped
    const regressive = await upsertLedgerSessions(agentyearHome, [
      {
        origin: "native",
        record: {
          ...completeNative,
          endedAtUtc: "2026-06-15T10:15:00.000Z",
          totals: makeTokens({ outputTokens: 200 }),
        },
      },
      {
        origin: "t3-cache",
        record: {
          ...completeNative,
          source: "t3-cache",
          endedAtUtc: "2026-06-15T12:00:00.000Z",
          totals: makeTokens({ outputTokens: 1500 }),
          behavior: null,
        },
      },
    ]);
    expect(regressive).toEqual({
      added: 0,
      updated: 0,
      skipped: 2,
      filesWritten: 0,
    });

    // Upgrading t3-cache archive with equal-or-better native scan succeeds
    const upgradedNative: NormalizedSessionRecord = {
      ...archivedCache,
      source: "claude",
      behavior: makeBehavior({ messageCount: 9 }),
    };
    const upgradeResult = await upsertLedgerSessions(agentyearHome, [
      { origin: "native", record: upgradedNative },
    ]);
    expect(upgradeResult).toEqual({
      added: 0,
      updated: 1,
      skipped: 0,
      filesWritten: 1,
    });

    const readBack = await readLedgerSessions(agentyearHome, { year: 2026 });
    const nativeItem = readBack.find((r) => r.sessionId === "sess-native");
    const cachedItem = readBack.find((r) => r.sessionId === "sess-cached");
    expect(nativeItem?.totals.outputTokens).toBe(800);
    expect(nativeItem?.source).toBe("claude");
    expect(cachedItem?.source).toBe("claude");
    expect(cachedItem?.behavior?.messageCount).toBe(9);
  });

  it("skips corrupt JSONL lines when reading and rejects path-unsafe hostIds", async () => {
    const agentyearHome = await createTempDir();
    const hostDir = path.join(agentyearHome, "ledger", "v1", "host-corrupt");
    await mkdir(hostDir, { recursive: true });

    const validRecord = makeSession({
      hostId: "host-corrupt",
      sessionId: "sess-valid",
      localDay: "2026-07-04",
      startedAtUtc: "2026-07-04T09:00:00.000Z",
      endedAtUtc: "2026-07-04T09:10:00.000Z",
    });

    const mixedContent = [
      "{not valid json",
      JSON.stringify({ schemaVersion: 2, hostId: "host-corrupt", provider: "claude", sessionId: "wrong-ver", localDay: "2026-07-04", totals: makeTokens() }),
      JSON.stringify({ schemaVersion: 1, hostId: 123, provider: "claude", sessionId: "bad-host", localDay: "2026-07-04", totals: makeTokens() }),
      JSON.stringify({ schemaVersion: 1, hostId: "host-corrupt", provider: "claude", sessionId: "missing-totals", localDay: "2026-07-04" }),
      JSON.stringify(validRecord),
      "",
    ].join("\n");

    await writeFile(path.join(hostDir, "2026-07.jsonl"), mixedContent, "utf8");
    // Stray temp file should also be ignored by readLedgerSessions
    await writeFile(
      path.join(hostDir, "2026-07.jsonl.tmp-999-abcdef"),
      JSON.stringify(makeSession({ hostId: "host-corrupt", sessionId: "stray-tmp" })),
      "utf8",
    );

    const sessions = await readLedgerSessions(agentyearHome);
    expect(sessions).toHaveLength(1);
    expect(sessions[0]?.sessionId).toBe("sess-valid");

    await expect(
      upsertLedgerSessions(agentyearHome, [
        {
          origin: "native",
          record: makeSession({ hostId: "../escape" }),
        },
      ]),
    ).rejects.toThrow(/hostId/i);

    await expect(
      upsertLedgerSessions(agentyearHome, [
        {
          origin: "native",
          record: makeSession({ localDay: "invalid-day" }),
        },
      ]),
    ).rejects.toThrow(/localDay/i);
  });

  it("keeps every record when two upserts race on the same monthly file", async () => {
    const agentyearHome = await createTempDir();
    const first = makeSession({ sessionId: "sess-race-1" });
    const second = makeSession({
      sessionId: "sess-race-2",
      startedAtUtc: "2026-06-15T11:00:00.000Z",
      endedAtUtc: "2026-06-15T11:10:00.000Z",
    });

    const results = await Promise.all([
      upsertLedgerSessions(agentyearHome, [{ origin: "native", record: first }]),
      upsertLedgerSessions(agentyearHome, [{ origin: "native", record: second }]),
    ]);
    expect(results.map((r) => r.added)).toEqual([1, 1]);

    const sessions = await readLedgerSessions(agentyearHome);
    expect(sessions.map((r) => r.sessionId).sort()).toEqual([
      "sess-race-1",
      "sess-race-2",
    ]);
    const hostDir = path.join(agentyearHome, "ledger", "v1", "host-alpha");
    expect(await readdir(hostDir)).toEqual(["2026-06.jsonl"]);
  });

  it("preserves unparsed and future-schema lines verbatim when rewriting a monthly file", async () => {
    const agentyearHome = await createTempDir();
    const hostDir = path.join(agentyearHome, "ledger", "v1", "host-alpha");
    await mkdir(hostDir, { recursive: true });

    const futureLine = JSON.stringify({
      schemaVersion: 2,
      hostId: "host-alpha",
      provider: "cursor",
      sessionId: "sess-from-v0.2",
      localDay: "2026-06-10",
    });
    const corruptLine = "{truncated";
    const existing = makeSession({ sessionId: "sess-existing" });
    const filePath = path.join(hostDir, "2026-06.jsonl");
    await writeFile(
      filePath,
      `${futureLine}\n${JSON.stringify(existing)}\n${corruptLine}\n`,
      "utf8",
    );

    const result = await upsertLedgerSessions(agentyearHome, [
      {
        origin: "native",
        record: makeSession({
          sessionId: "sess-new",
          startedAtUtc: "2026-06-16T10:00:00.000Z",
          endedAtUtc: "2026-06-16T10:05:00.000Z",
          localDay: "2026-06-16",
        }),
      },
    ]);
    expect(result).toEqual({ added: 1, updated: 0, skipped: 0, filesWritten: 1 });

    const lines = (await readFile(filePath, "utf8")).trim().split("\n");
    expect(lines).toContain(futureLine);
    expect(lines).toContain(corruptLine);
    expect(lines).toHaveLength(4);

    const sessions = await readLedgerSessions(agentyearHome);
    expect(sessions.map((r) => r.sessionId)).toEqual(["sess-existing", "sess-new"]);
  });

  it("keeps historical costUsd and pricingVersion when an update only adds behavior", async () => {
    const agentyearHome = await createTempDir();
    const archived = makeSession({
      sessionId: "sess-priced",
      behavior: null,
      costUsd: 0.42,
      cacheSavingsUsd: 0.11,
      pricingVersion: "litellm-2026-01-01",
    });
    await upsertLedgerSessions(agentyearHome, [{ origin: "native", record: archived }]);

    const result = await upsertLedgerSessions(agentyearHome, [
      {
        origin: "native",
        record: {
          ...archived,
          behavior: makeBehavior(),
          costUsd: 9.99,
          cacheSavingsUsd: 3.33,
          pricingVersion: "litellm-2027-01-01",
        },
      },
    ]);
    expect(result.updated).toBe(1);

    const [stored] = await readLedgerSessions(agentyearHome);
    expect(stored?.behavior).not.toBeNull();
    expect(stored?.costUsd).toBe(0.42);
    expect(stored?.cacheSavingsUsd).toBe(0.11);
    expect(stored?.pricingVersion).toBe("litellm-2026-01-01");

    // A real token change still takes the incoming price.
    await upsertLedgerSessions(agentyearHome, [
      {
        origin: "native",
        record: {
          ...archived,
          endedAtUtc: "2026-06-15T10:45:00.000Z",
          totals: makeTokens({ outputTokens: 900 }),
          models: { [archived.primaryModel]: makeTokens({ outputTokens: 900 }) },
          behavior: makeBehavior(),
          costUsd: 1.5,
          pricingVersion: "litellm-2027-01-01",
        },
      },
    ]);
    const [repriced] = await readLedgerSessions(agentyearHome);
    expect(repriced?.costUsd).toBe(1.5);
    expect(repriced?.pricingVersion).toBe("litellm-2027-01-01");
  });
});

describe("getOrCreateHostId under concurrency", () => {
  it("returns the same id to concurrent first-run callers", async () => {
    const agentyearHome = path.join(await createTempDir(), ".agentyear");
    const ids = await Promise.all(
      Array.from({ length: 5 }, () => getOrCreateHostId(agentyearHome)),
    );
    expect(new Set(ids).size).toBe(1);
    expect(
      (await readFile(path.join(agentyearHome, "host-id"), "utf8")).trim(),
    ).toBe(ids[0]);
  });

  it("replaces an empty host-id left by a crash with a fresh UUID", async () => {
    const agentyearHome = path.join(await createTempDir(), ".agentyear");
    await mkdir(agentyearHome, { recursive: true });
    await writeFile(path.join(agentyearHome, "host-id"), "", "utf8");

    const hostId = await getOrCreateHostId(agentyearHome);
    expect(hostId).toMatch(UUID_PATTERN);
    expect(
      (await readFile(path.join(agentyearHome, "host-id"), "utf8")).trim(),
    ).toBe(hostId);
    expect(await getOrCreateHostId(agentyearHome)).toBe(hostId);
    expect(await readdir(agentyearHome)).toEqual(["host-id"]);
  });
});

describe("withFileLock", () => {
  it("does not delete a lock that another holder took over while we held it", async () => {
    const lockPath = path.join(await createTempDir(), "2026-06.jsonl.lock");
    await withFileLock(lockPath, async () => {
      // Simulate a peer that broke our lock as stale and now owns it.
      await writeFile(lockPath, "999:peer-token", "utf8");
    });
    expect(await readFile(lockPath, "utf8")).toBe("999:peer-token");
  });

  it("breaks a stale lock, then removes only its own lock on release", async () => {
    const lockPath = path.join(await createTempDir(), "2026-06.jsonl.lock");
    await writeFile(lockPath, "1:dead-holder", "utf8");
    const longAgo = new Date(Date.now() - 60_000);
    await utimes(lockPath, longAgo, longAgo);

    const result = await withFileLock(lockPath, async () => {
      const token = await readFile(lockPath, "utf8");
      expect(token).not.toBe("1:dead-holder");
      expect(token.startsWith(`${process.pid}:`)).toBe(true);
      return "done";
    });
    expect(result).toBe("done");
    expect(await readdir(path.dirname(lockPath))).toEqual([]);
  });
});
