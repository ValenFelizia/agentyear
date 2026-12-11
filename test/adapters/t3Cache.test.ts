import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { t3CacheAdapter } from "../../src/adapters/t3Cache.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const FIXTURE_T3_HOME = path.resolve(__dirname, "../fixtures/t3-cache");
const FIXTURE_USERDATA = path.join(FIXTURE_T3_HOME, "userdata");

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

describe("t3CacheAdapter.detectRoots", () => {
  it("honors T3_HOME (preferring <T3_HOME>/userdata, falling back to <T3_HOME>) and default ~/.t3/userdata", async () => {
    // 1. T3_HOME containing userdata/
    const rootsWithUserdata = await t3CacheAdapter.detectRoots(
      { T3_HOME: FIXTURE_T3_HOME },
      os.tmpdir(),
    );
    expect(rootsWithUserdata).toEqual([FIXTURE_USERDATA]);

    // 2. T3_HOME pointing directly at a directory without nested userdata/
    const rootsDirect = await t3CacheAdapter.detectRoots(
      { T3_HOME: FIXTURE_USERDATA },
      os.tmpdir(),
    );
    expect(rootsDirect).toEqual([FIXTURE_USERDATA]);

    // 3. T3_HOME pointing at nonexistent path returns [] rather than leaking default homeDir
    const fakeHome = await makeTempDir("agentyear-t3-home-");
    const defaultUserdata = path.join(fakeHome, ".t3", "userdata");
    await mkdir(defaultUserdata, { recursive: true });

    const missingOverride = await t3CacheAdapter.detectRoots(
      { T3_HOME: path.join(fakeHome, "does-not-exist") },
      fakeHome,
    );
    expect(missingOverride).toEqual([]);

    // 4. Default ~/.t3/userdata when T3_HOME is unset
    const defaultRoots = await t3CacheAdapter.detectRoots({}, fakeHome);
    expect(defaultRoots).toEqual([defaultUserdata]);
  });
});

describe("t3CacheAdapter.scan", () => {
  it("selects highest numeric cache version (v18 > v9), resolves interned tables, dedupes streaming rows, ignores non-v0.1 providers, strips paths, and reports honest coverage", async () => {
    const roots = await t3CacheAdapter.detectRoots(
      { T3_HOME: FIXTURE_T3_HOME },
      os.tmpdir(),
    );

    const result = await t3CacheAdapter.scan({
      roots,
      sinceUtcMs: YEAR_2026_START,
      untilUtcMs: YEAR_2026_END,
      hostId: "host-test-1",
      hostTimeZone: "UTC",
    });

    expect(result.warnings).toEqual([]);

    // v18 picked over v9; 2025 session filtered out; grok ignored (not a provider),
    // pi rows now counted by the pi adapter's own scan plus t3's pi-tagged rows
    expect(result.sessions.map((s) => `${s.provider}:${s.sessionId}`)).toEqual([
      "claude:claude-sess-001",
      "codex:codex-sess-001",
      "opencode:opencode-sess-001",
      "pi:pi-sess-001",
    ]);

    // Claude session: dedupeKey "msg_01:req_01" kept outputTokens=269 (not 40+269+110),
    // plus distinct turn "msg_02:req_02" on claude-haiku-4-5-20251001
    const claudeSession = result.sessions.find(
      (s) => s.provider === "claude" && s.sessionId === "claude-sess-001",
    );
    expect(claudeSession).toBeDefined();
    expect(claudeSession).toMatchObject({
      source: "t3-cache",
      workspaceHash: null,
      behavior: null,
      tokenDefinitionApplied: "anthropic-split",
      localDay: "2026-09-10",
      startedAtUtc: "2026-09-10T10:00:05.000Z",
      endedAtUtc: "2026-09-10T10:01:40.000Z",
      activeDurationMs: 95_000,
      primaryModel: "claude-sonnet-4-5-20250929",
      totals: {
        uncachedInputTokens: 17,
        cachedInputTokens: 34380,
        cacheCreationTokens: 33947,
        outputTokens: 389,
        reasoningTokens: 0,
      },
      models: {
        "claude-sonnet-4-5-20250929": {
          uncachedInputTokens: 2,
          cachedInputTokens: 30380,
          cacheCreationTokens: 33947,
          outputTokens: 269,
          reasoningTokens: 0,
        },
        "claude-haiku-4-5-20251001": {
          uncachedInputTokens: 15,
          cachedInputTokens: 4000,
          cacheCreationTokens: 0,
          outputTokens: 120,
          reasoningTokens: 0,
        },
      },
    });
    expect(claudeSession?.costUsd).not.toBeNull();
    expect((claudeSession?.costUsd ?? 0) > 0).toBe(true);

    // Codex session: unkeyed + empty-string dedupeKey rows summed with anthropic-split semantics
    const codexSession = result.sessions.find(
      (s) => s.provider === "codex" && s.sessionId === "codex-sess-001",
    );
    expect(codexSession).toMatchObject({
      source: "t3-cache",
      workspaceHash: null,
      behavior: null,
      tokenDefinitionApplied: "anthropic-split",
      primaryModel: "gpt-5-codex",
      totals: {
        uncachedInputTokens: 800,
        cachedInputTokens: 20000,
        cacheCreationTokens: 0,
        outputTokens: 1300,
        reasoningTokens: 450,
      },
    });

    // OpenCode session: null dedupeKey and extra trailing column tolerated
    const opencodeSession = result.sessions.find(
      (s) => s.provider === "opencode" && s.sessionId === "opencode-sess-001",
    );
    expect(opencodeSession).toMatchObject({
      source: "t3-cache",
      workspaceHash: null,
      behavior: null,
      primaryModel: "claude-opus-4-5",
      totals: {
        uncachedInputTokens: 1200,
        cachedInputTokens: 5000,
        cacheCreationTokens: 250,
        outputTokens: 600,
        reasoningTokens: 150,
      },
    });
    expect(opencodeSession?.activeDurationMs).toBeUndefined();

    // Hard privacy invariant: zero raw paths or repo names from cache file keys leak anywhere
    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain("example-user");
    expect(serialized).not.toContain("secret-repo-do-not-leak");
    expect(serialized).not.toContain(".claude");
    expect(serialized).not.toContain("opencode.db");

    // Coverage reflects both scanned sessions and coveredSince entries (ignoring non-v0.1 grok)
    expect(result.coverage).toEqual([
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
        sessionCount: 1,
        earliestDay: "2026-09-11",
        latestDay: "2026-09-11",
        partial: false,
        partialReason: null,
      },
      {
        provider: "opencode",
        sources: ["t3-cache"],
        sessionCount: 1,
        earliestDay: "2026-09-12",
        latestDay: "2026-09-12",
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
      {
        provider: "pi",
        sources: ["t3-cache"],
        sessionCount: 1,
        earliestDay: "2026-09-12",
        latestDay: "2026-09-12",
        partial: false,
        partialReason: null,
      },
    ]);
  });

  it("supports scanning a direct usage-scan-cache-v*.json file root", async () => {
    const directFile = path.join(FIXTURE_USERDATA, "usage-scan-cache-v9.json");
    const result = await t3CacheAdapter.scan({
      roots: [directFile],
      sinceUtcMs: YEAR_2026_START,
      untilUtcMs: YEAR_2026_END,
      hostId: "host-test-1",
      hostTimeZone: "UTC",
    });

    expect(result.warnings).toEqual([]);
    expect(result.sessions).toHaveLength(1);
    expect(result.sessions[0]?.sessionId).toBe("legacy-v9-should-not-be-loaded");
  });

  it("warns gracefully on corrupt JSON and malformed cache entries/rows without leaking raw path keys", async () => {
    const dir = await makeTempDir("agentyear-t3-corrupt-");
    const corruptFile = path.join(dir, "usage-scan-cache-v20.json");
    await writeFile(corruptFile, "{ not valid json", "utf8");

    const corruptResult = await t3CacheAdapter.scan({
      roots: [dir],
      sinceUtcMs: YEAR_2026_START,
      untilUtcMs: YEAR_2026_END,
      hostId: "host-test-1",
      hostTimeZone: "UTC",
    });

    expect(corruptResult.sessions).toEqual([]);
    expect(corruptResult.coverage).toEqual([]);
    expect(corruptResult.warnings).toHaveLength(1);
    expect(corruptResult.warnings).toEqual([
      'Skipped corrupt T3 cache JSON file "usage-scan-cache-v20.json".',
    ]);

    // Partial corruption inside an otherwise valid JSON cache
    const partialDir = await makeTempDir("agentyear-t3-partial-");
    const partialFile = path.join(partialDir, "usage-scan-cache-v18.json");
    await writeFile(
      partialFile,
      JSON.stringify({
        version: 18,
        models: ["claude-sonnet-4-5"],
        sessions: ["valid-sess"],
        files: {
          "C:\\Users\\private-name\\bad-entry.jsonl": "not-an-object",
          "C:\\Users\\private-name\\mixed-rows.jsonl": {
            p: "claude",
            r: [
              [1789034400000, 0, 0, 10, 20, 0, 50, 0],
              [1789034400000, 99, 0, 10, 20, 0, 50, 0], // out-of-range modelIdx
              ["bad-ts", 0, 0, 10, 20, 0, 50, 0], // invalid timestamp
              [1789034400000, 0, 0, 10], // too short
            ],
          },
        },
      }),
      "utf8",
    );

    const partialResult = await t3CacheAdapter.scan({
      roots: [partialDir],
      sinceUtcMs: YEAR_2026_START,
      untilUtcMs: YEAR_2026_END,
      hostId: "host-test-1",
      hostTimeZone: "UTC",
    });

    expect(partialResult.sessions).toHaveLength(1);
    expect(partialResult.sessions[0]?.sessionId).toBe("valid-sess");
    expect(partialResult.warnings).toHaveLength(2);
    expect(partialResult.coverage).toEqual([
      expect.objectContaining({
        provider: "claude",
        partial: true,
        partialReason: "Skipped malformed T3 cache data",
      }),
    ]);
    expect(JSON.stringify(partialResult)).not.toContain("private-name");
  });

  it("does not report phantom coverage for providers whose cache coverage starts after the window", async () => {
    const result = await t3CacheAdapter.scan({
      roots: [FIXTURE_USERDATA],
      sinceUtcMs: Date.UTC(2025, 0, 1, 0, 0, 0, 0),
      untilUtcMs: Date.UTC(2025, 11, 31, 23, 59, 59, 999),
      hostId: "host-test-1",
      hostTimeZone: "UTC",
    });

    // Only providers with sessions in the 2025 window get coverage; the
    // antigravity coveredSince (2026-10-01) must not surface as a phantom entry.
    const providersWithSessions = [...new Set(result.sessions.map((s) => s.provider))];
    expect(providersWithSessions).not.toContain("antigravity");
    expect(result.coverage.map((c) => c.provider)).toEqual(providersWithSessions);
    expect(result.coverage.every((c) => c.sessionCount > 0)).toBe(true);
  });
});
