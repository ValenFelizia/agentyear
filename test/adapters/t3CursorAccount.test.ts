import { copyFile, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { t3CacheAdapter } from "../../src/adapters/t3Cache.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const FIXTURE_T3_HOME = path.resolve(__dirname, "../fixtures/t3-cursor-account");
const FIXTURE_USERDATA = path.join(FIXTURE_T3_HOME, "userdata");
const SCAN_CACHE_FIXTURE = path.resolve(
  __dirname,
  "../fixtures/t3-cache/userdata/usage-scan-cache-v18.json",
);

const YEAR_2026_START = Date.UTC(2026, 0, 1, 0, 0, 0, 0);
const YEAR_2026_END = Date.UTC(2026, 11, 31, 23, 59, 59, 999);

const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      await rm(dir, { recursive: true, force: true });
    }
  }
});

describe("t3CacheAdapter Cursor account cache", () => {
  it("dedupes overlapping v1/v2 records by content, splits grok-bot, uses reported costs, skips v3, and strips secrets", async () => {
    const roots = await t3CacheAdapter.detectRoots(
      { T3_HOME: FIXTURE_T3_HOME },
      os.tmpdir(),
    );
    expect(roots).toEqual([FIXTURE_USERDATA]);

    const result = await t3CacheAdapter.scan({
      roots,
      sinceUtcMs: YEAR_2026_START,
      untilUtcMs: YEAR_2026_END,
      hostId: "host-test-1",
      hostTimeZone: "UTC",
    });

    expect(result.warnings).toEqual([
      'Skipped unsupported T3 Cursor account cache version 3 in "usage-cursor-account-cache-v3.json".',
    ]);

    expect(result.sessions.map((s) => `${s.provider}:${s.sessionId}`)).toEqual([
      "grok-build:22222222-2222-4222-8222-222222222222",
      "grok-build:11111111-1111-4111-8111-111111111111",
      "grok-bot:11111111-1111-4111-8111-111111111111",
      "grok-build:33333333-3333-4333-8333-333333333333",
    ]);

    const earlyBuild = result.sessions.find(
      (s) => s.sessionId === "22222222-2222-4222-8222-222222222222",
    );
    expect(earlyBuild).toMatchObject({
      provider: "grok-build",
      source: "t3-cache",
      workspaceHash: null,
      behavior: null,
      tokenDefinitionApplied: "anthropic-split",
      localDay: "2026-08-12",
      primaryModel: "grok-4.7",
      costUsd: 0.75,
      cacheSavingsUsd: null,
      pricingVersion: "reported",
      totals: {
        uncachedInputTokens: 2000,
        cachedInputTokens: 10000,
        cacheCreationTokens: 500,
        outputTokens: 400,
        reasoningTokens: 0,
      },
    });

    const mixedBuild = result.sessions.find(
      (s) =>
        s.provider === "grok-build" &&
        s.sessionId === "11111111-1111-4111-8111-111111111111",
    );
    expect(mixedBuild).toMatchObject({
      provider: "grok-build",
      source: "t3-cache",
      localDay: "2026-09-10",
      startedAtUtc: "2026-09-10T10:00:00.000Z",
      endedAtUtc: "2026-09-10T10:02:00.000Z",
      activeDurationMs: 120_000,
      primaryModel: "grok-4.7",
      costUsd: 1.25,
      cacheSavingsUsd: null,
      pricingVersion: "reported",
      totals: {
        uncachedInputTokens: 1_020_000,
        cachedInputTokens: 50_000,
        cacheCreationTokens: 0,
        outputTokens: 105_000,
        reasoningTokens: 0,
      },
    });

    const mixedBot = result.sessions.find(
      (s) =>
        s.provider === "grok-bot" &&
        s.sessionId === "11111111-1111-4111-8111-111111111111",
    );
    expect(mixedBot).toMatchObject({
      provider: "grok-bot",
      source: "t3-cache",
      localDay: "2026-09-10",
      startedAtUtc: "2026-09-10T10:05:00.000Z",
      endedAtUtc: "2026-10-05T09:00:00.000Z",
      primaryModel: "grok-bot-default",
      cacheSavingsUsd: null,
      pricingVersion: "reported",
      totals: {
        uncachedInputTokens: 5000,
        cachedInputTokens: 10000,
        cacheCreationTokens: 0,
        outputTokens: 1500,
        reasoningTokens: 0,
      },
    });
    expect(mixedBot?.costUsd).toBeCloseTo(0.55, 10);

    const unpricedBuild = result.sessions.find(
      (s) => s.sessionId === "33333333-3333-4333-8333-333333333333",
    );
    expect(unpricedBuild).toMatchObject({
      provider: "grok-build",
      source: "t3-cache",
      costUsd: null,
      cacheSavingsUsd: null,
      pricingVersion: "reported",
      totals: {
        uncachedInputTokens: 3000,
        cachedInputTokens: 6000,
        cacheCreationTokens: 0,
        outputTokens: 900,
        reasoningTokens: 0,
      },
    });

    expect(result.coverage).toEqual([
      {
        provider: "grok-build",
        sources: ["t3-cache"],
        sessionCount: 3,
        earliestDay: "2026-08-12",
        latestDay: "2026-09-12",
        partial: true,
        partialReason:
          "T3 Cursor account cache starts 2026-08-10; Skipped T3 Cursor account cache data",
      },
      {
        provider: "grok-bot",
        sources: ["t3-cache"],
        sessionCount: 1,
        earliestDay: "2026-09-10",
        latestDay: "2026-09-10",
        partial: true,
        partialReason:
          "T3 Cursor account cache starts 2026-08-10; Skipped T3 Cursor account cache data",
      },
    ]);

    const serialized = JSON.stringify(result);
    for (const secret of [
      "synthetic-cred-alpha",
      "synthetic-cred-beta",
      "synthetic-cred-gamma",
      "synthetic-cred-future",
      "synthetic-account-key-alpha",
      "synthetic-account-key-beta",
      "synthetic-account-key-gamma",
      "synthetic-account-key-future",
      "synthetic-dedupe-v1a",
      "synthetic-dedupe-v1b",
      "synthetic-dedupe-v2",
      "synthetic-dedupe-v3",
      FIXTURE_T3_HOME,
    ]) {
      expect(serialized).not.toContain(secret);
    }
  });

  it("reports clean earliest-sinceMs coverage without skip reasons when all cache files decode cleanly", async () => {
    const dir = await makeTempDir("agentyear-cursor-clean-");
    const userdata = path.join(dir, "userdata");
    await mkdir(userdata, { recursive: true });
    await copyFile(
      path.join(FIXTURE_USERDATA, "usage-cursor-account-cache-v1.json"),
      path.join(userdata, "usage-cursor-account-cache-v1.json"),
    );
    await copyFile(
      path.join(FIXTURE_USERDATA, "usage-cursor-account-cache-v2.json"),
      path.join(userdata, "usage-cursor-account-cache-v2.json"),
    );

    const partialResult = await t3CacheAdapter.scan({
      roots: [userdata],
      sinceUtcMs: YEAR_2026_START,
      untilUtcMs: YEAR_2026_END,
      hostId: "host-test-1",
      hostTimeZone: "UTC",
    });

    expect(partialResult.warnings).toEqual([]);
    expect(partialResult.coverage).toEqual([
      expect.objectContaining({
        provider: "grok-build",
        partial: true,
        partialReason: "T3 Cursor account cache starts 2026-08-10",
      }),
      expect.objectContaining({
        provider: "grok-bot",
        partial: true,
        partialReason: "T3 Cursor account cache starts 2026-08-10",
      }),
    ]);

    const completeWindowResult = await t3CacheAdapter.scan({
      roots: [userdata],
      sinceUtcMs: Date.UTC(2026, 7, 10, 0, 0, 0, 0),
      untilUtcMs: YEAR_2026_END,
      hostId: "host-test-1",
      hostTimeZone: "UTC",
    });

    expect(completeWindowResult.coverage).toEqual([
      expect.objectContaining({
        provider: "grok-build",
        partial: false,
        partialReason: null,
      }),
      expect.objectContaining({
        provider: "grok-bot",
        partial: false,
        partialReason: null,
      }),
    ]);
  });

  it("drops malformed accounts whole, skips empty sessionId rows with warnings, handles corrupt JSON, and avoids duplicate coverage alongside usage-scan-cache", async () => {
    const dir = await makeTempDir("agentyear-cursor-malformed-");
    const userdata = path.join(dir, "userdata");
    await mkdir(userdata, { recursive: true });

    await copyFile(
      SCAN_CACHE_FIXTURE,
      path.join(userdata, "usage-scan-cache-v18.json"),
    );
    await writeFile(
      path.join(userdata, "usage-cursor-account-cache-v1.json"),
      "{ corrupt json with api-key:never-leak",
      "utf8",
    );
    await writeFile(
      path.join(userdata, "usage-cursor-account-cache-v2.json"),
      JSON.stringify({
        version: 2,
        strings: [
          "grok-4.7",
          "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
          "   ",
          "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
        ],
        accounts: {
          "api-key:good-account-secret": {
            accountKey: "good-account-key-secret",
            sinceMs: YEAR_2026_START,
            untilMs: YEAR_2026_END,
            fetchedAtMs: YEAR_2026_END,
            records: [
              [1789034400000, 0, 1, 1000, 0, 0, 200, 0.1, "good-dedupe-1"],
              [1789034500000, 0, 2, 500, 0, 0, 100, 0.05, "empty-sess-dedupe"],
            ],
          },
          "api-key:bad-account-secret": {
            accountKey: "bad-account-key-secret",
            sinceMs: YEAR_2026_START,
            untilMs: YEAR_2026_END,
            fetchedAtMs: YEAR_2026_END,
            records: [
              [1789034600000, 0, 3, 5000, 0, 0, 1000, 0.5, "should-be-dropped"],
              [1789034700000, 99, 3, 100, 0, 0, 50, 0.01, "invalid-model-idx"],
            ],
          },
        },
      }),
      "utf8",
    );

    const result = await t3CacheAdapter.scan({
      roots: [userdata],
      sinceUtcMs: YEAR_2026_START,
      untilUtcMs: YEAR_2026_END,
      hostId: "host-test-1",
      hostTimeZone: "UTC",
    });

    const grokSessions = result.sessions.filter(
      (s) => s.provider === "grok-build" || s.provider === "grok-bot",
    );
    expect(grokSessions.map((s) => `${s.provider}:${s.sessionId}`)).toEqual([
      "grok-build:aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    ]);

    expect(result.warnings).toEqual([
      'Skipped corrupt T3 Cursor account cache JSON file "usage-cursor-account-cache-v1.json".',
      'Skipped 1 malformed T3 Cursor account cache entry/entries in "usage-cursor-account-cache-v2.json".',
      'Skipped 1 T3 Cursor account cache row(s) with empty sessionId in "usage-cursor-account-cache-v2.json".',
    ]);

    const grokCoverage = result.coverage.filter(
      (c) => c.provider === "grok-build" || c.provider === "grok-bot",
    );
    expect(grokCoverage).toEqual([
      {
        provider: "grok-build",
        sources: ["t3-cache"],
        sessionCount: 1,
        earliestDay: "2026-09-10",
        latestDay: "2026-09-10",
        partial: true,
        partialReason: "Skipped T3 Cursor account cache data",
      },
    ]);

    const providersInCoverage = result.coverage.map((c) => c.provider);
    expect(new Set(providersInCoverage).size).toBe(providersInCoverage.length);

    const serialized = JSON.stringify(result);
    for (const secret of [
      "good-account-secret",
      "good-account-key-secret",
      "bad-account-secret",
      "bad-account-key-secret",
      "good-dedupe-1",
      "empty-sess-dedupe",
      "should-be-dropped",
      "invalid-model-idx",
      "never-leak",
      dir,
    ]) {
      expect(serialized).not.toContain(secret);
    }
  });
});
