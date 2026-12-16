import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { claudeAdapter } from "../../src/adapters/claude.js";
import { hashWorkspacePath } from "../../src/domain/normalize.js";

const FIXTURE_ROOT = fileURLToPath(
  new URL("../fixtures/claude", import.meta.url),
);
const HOST_ID = "test-host-claude";
const TIME_ZONE = "America/Argentina/Buenos_Aires";

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), "agentyear-claude-test-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await rm(dir, { recursive: true, force: true });
  }
});

describe("claudeAdapter", () => {
  describe("detectRoots", () => {
    it("prefers <CLAUDE_CONFIG_DIR>/projects when present, else falls back to <CLAUDE_CONFIG_DIR>", async () => {
      const rootsWithProjects = await claudeAdapter.detectRoots(
        { CLAUDE_CONFIG_DIR: FIXTURE_ROOT },
        "/nonexistent-home",
      );
      expect(rootsWithProjects).toEqual([path.join(FIXTURE_ROOT, "projects")]);

      const flatDir = await makeTempDir();
      const rootsFlat = await claudeAdapter.detectRoots(
        { CLAUDE_CONFIG_DIR: flatDir },
        "/nonexistent-home",
      );
      expect(rootsFlat).toEqual([flatDir]);

      const missingRoots = await claudeAdapter.detectRoots(
        { CLAUDE_CONFIG_DIR: path.join(flatDir, "does-not-exist") },
        FIXTURE_ROOT,
      );
      expect(missingRoots).toEqual([]);
    });

    it("falls back to <homeDir>/.claude/projects when CLAUDE_CONFIG_DIR is unset", async () => {
      const fakeHome = await makeTempDir();
      const projectsDir = path.join(fakeHome, ".claude", "projects");
      await mkdir(projectsDir, { recursive: true });

      const roots = await claudeAdapter.detectRoots({}, fakeHome);
      expect(roots).toEqual([projectsDir]);

      const emptyHome = await makeTempDir();
      expect(await claudeAdapter.detectRoots({}, emptyHome)).toEqual([]);
    });
  });

  describe("scan", () => {
    it("deduplicates streaming chunks and tool calls, normalizes anthropic-split tokens, hashes workspace paths, and computes behavioral signals", async () => {
      const roots = await claudeAdapter.detectRoots(
        { CLAUDE_CONFIG_DIR: FIXTURE_ROOT },
        "/nonexistent-home",
      );

      const result = await claudeAdapter.scan({
        roots,
        sinceUtcMs: Date.parse("2026-01-01T00:00:00.000Z"),
        untilUtcMs: Date.parse("2026-12-31T23:59:59.999Z"),
        hostId: HOST_ID,
        hostTimeZone: TIME_ZONE,
      });

      expect(result.sessions).toHaveLength(1);
      const session = result.sessions[0]!;

      expect(session.provider).toBe("claude");
      expect(session.source).toBe("claude");
      expect(session.sessionId).toBe("claude-sess-001");
      expect(session.tokenDefinitionApplied).toBe("anthropic-split");
      expect(session.primaryModel).toBe("claude-sonnet-4-6");
      expect(session.localDay).toBe("2026-06-15");
      expect(session.startedAtUtc).toBe("2026-06-15T18:00:00.000Z");
      expect(session.endedAtUtc).toBe("2026-06-15T19:25:00.000Z");

      // Anthropic-split keeps input_tokens, cache_read, and cache_creation separate
      // and streaming chunks sharing (message.id, requestId) or requestId are never double-counted.
      expect(session.models).toEqual({
        "claude-sonnet-4-6": {
          uncachedInputTokens: 1500,
          cachedInputTokens: 10000,
          cacheCreationTokens: 500,
          outputTokens: 350,
          reasoningTokens: 60,
        },
        "claude-opus-4-6": {
          uncachedInputTokens: 450,
          cachedInputTokens: 1600,
          cacheCreationTokens: 100,
          outputTokens: 180,
          reasoningTokens: 0,
        },
      });

      expect(session.totals).toEqual({
        uncachedInputTokens: 1950,
        cachedInputTokens: 11600,
        cacheCreationTokens: 600,
        outputTokens: 530,
        reasoningTokens: 60,
      });

      expect(session.costUsd).not.toBeNull();
      expect(session.cacheSavingsUsd).not.toBeNull();

      // Behavioral signals
      expect(session.activeDurationMs).toBe(920_000);
      expect(session.behavior).toEqual({
        toolCalls: {
          Read: 1,
          Bash: 2,
          Edit: 1,
        },
        messageCount: 6,
        peakLocalHour: 16,
      });

      // Workspace path hashing and privacy invariant
      expect(session.workspaceHash).toBe(
        hashWorkspacePath("/Users/dev/repos/secret-alpha-app"),
      );
      const serialized = JSON.stringify(result);
      expect(serialized).not.toContain("/Users/dev/repos");
      expect(serialized).not.toContain("secret-alpha-app");
      expect(serialized).not.toContain("legacy-beta");

      // Coverage & warning from malformed line in the other fixture file
      expect(result.coverage).toEqual([
        {
          provider: "claude",
          sources: ["claude"],
          sessionCount: 1,
          earliestDay: "2026-06-15",
          latestDay: "2026-06-15",
          partial: true,
          partialReason: "Skipped malformed transcript data",
        },
      ]);
      expect(result.warnings.length).toBeGreaterThanOrEqual(1);
      expect(result.warnings[0]).toContain("malformed JSON");
    });

    it("filters sessions by time window and falls back to filename stem when sessionId is missing", async () => {
      const roots = await claudeAdapter.detectRoots(
        { CLAUDE_CONFIG_DIR: FIXTURE_ROOT },
        "/nonexistent-home",
      );

      const result2025 = await claudeAdapter.scan({
        roots,
        sinceUtcMs: Date.parse("2025-01-01T00:00:00.000Z"),
        untilUtcMs: Date.parse("2025-12-31T23:59:59.999Z"),
        hostId: HOST_ID,
        hostTimeZone: "UTC",
      });

      expect(result2025.sessions).toHaveLength(1);
      const oldSession = result2025.sessions[0]!;
      expect(oldSession.sessionId).toBe("fallback-stem-2025");
      expect(oldSession.localDay).toBe("2025-11-20");
      expect(oldSession.totals).toEqual({
        uncachedInputTokens: 600,
        cachedInputTokens: 0,
        cacheCreationTokens: 0,
        outputTokens: 150,
        reasoningTokens: 0,
      });
      expect(oldSession.behavior).toEqual({
        toolCalls: {},
        messageCount: 2,
        peakLocalHour: 10,
      });
      expect(result2025.warnings.some((w) => w.includes("malformed JSON"))).toBe(
        true,
      );
    });

    it("handles completely corrupt JSONL files gracefully with warnings", async () => {
      const tempDir = await makeTempDir();
      await writeFile(
        path.join(tempDir, "broken.jsonl"),
        "not json at all\n{{{bad\n",
        "utf8",
      );

      const result = await claudeAdapter.scan({
        roots: [tempDir],
        sinceUtcMs: 0,
        untilUtcMs: Date.parse("2030-01-01T00:00:00.000Z"),
        hostId: HOST_ID,
        hostTimeZone: "UTC",
      });

      expect(result.sessions).toEqual([]);
      expect(result.warnings).toHaveLength(2);
      expect(result.coverage[0]?.sessionCount).toBe(0);
    });
  });
});
