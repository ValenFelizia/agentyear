import { copyFile, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { opaquePiSessionId, piAdapter } from "../../src/adapters/pi.js";
import { hashWorkspacePath } from "../../src/domain/normalize.js";

const FIXTURE_ROOT = fileURLToPath(new URL("../fixtures/pi", import.meta.url));
const FIXTURE_SESSIONS_DIR = path.join(FIXTURE_ROOT, "sessions");
const HOST_ID = "test-host-pi";
const TIME_ZONE = "America/Argentina/Buenos_Aires";

const PARENT_UUID = "11111111-1111-4111-8111-111111111111";
const FORK_UUID = "22222222-2222-4222-8222-222222222222";

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), "agentyear-pi-test-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await rm(dir, { recursive: true, force: true });
  }
});

describe("piAdapter", () => {
  describe("detectRoots", () => {
    it("discovers Pi sessions in official order: PI_CODING_AGENT_SESSION_DIR, settings.json sessionDir, <agentDir>/sessions", async () => {
      const fakeHome = await makeTempDir();
      const defaultAgentDir = path.join(fakeHome, ".pi", "agent");
      const defaultSessions = path.join(defaultAgentDir, "sessions");
      const settingsSessions = path.join(fakeHome, "from-settings");
      const envSessions = path.join(fakeHome, "from-env");
      await mkdir(defaultSessions, { recursive: true });
      await mkdir(settingsSessions, { recursive: true });
      await mkdir(envSessions, { recursive: true });
      await writeFile(
        path.join(defaultAgentDir, "settings.json"),
        JSON.stringify({ sessionDir: "~/from-settings" }),
        "utf8",
      );

      // 1. PI_CODING_AGENT_SESSION_DIR wins over settings.json and default sessions.
      expect(
        await piAdapter.detectRoots(
          { PI_CODING_AGENT_SESSION_DIR: envSessions },
          fakeHome,
        ),
      ).toEqual([envSessions]);

      // Missing PI_CODING_AGENT_SESSION_DIR returns [] rather than leaking default home.
      expect(
        await piAdapter.detectRoots(
          { PI_CODING_AGENT_SESSION_DIR: path.join(fakeHome, "does-not-exist") },
          fakeHome,
        ),
      ).toEqual([]);

      // 2. settings.json sessionDir wins over <agentDir>/sessions when PI_CODING_AGENT_SESSION_DIR is unset.
      expect(await piAdapter.detectRoots({}, fakeHome)).toEqual([settingsSessions]);

      // 3. Relative sessionDir in <PI_CODING_AGENT_DIR>/settings.json resolves against agentDir.
      const customAgentDir = path.join(fakeHome, "custom-agent");
      const relativeSessions = path.join(customAgentDir, "alt-sessions");
      await mkdir(relativeSessions, { recursive: true });
      await writeFile(
        path.join(customAgentDir, "settings.json"),
        JSON.stringify({ sessionDir: "alt-sessions" }),
        "utf8",
      );
      expect(
        await piAdapter.detectRoots(
          { PI_CODING_AGENT_DIR: customAgentDir },
          fakeHome,
        ),
      ).toEqual([relativeSessions]);

      // 4. Falls back to <PI_CODING_AGENT_DIR>/sessions when settings.json has no existing sessionDir.
      const customAgentFallback = path.join(fakeHome, "custom-agent-fallback");
      const customAgentSessions = path.join(customAgentFallback, "sessions");
      await mkdir(customAgentSessions, { recursive: true });
      expect(
        await piAdapter.detectRoots(
          { PI_CODING_AGENT_DIR: customAgentFallback },
          fakeHome,
        ),
      ).toEqual([customAgentSessions]);
    });

    it("falls back to <homeDir>/.pi/agent/sessions when no overrides or settings exist", async () => {
      const fakeHome = await makeTempDir();
      const sessionsDir = path.join(fakeHome, ".pi", "agent", "sessions");
      await mkdir(sessionsDir, { recursive: true });

      expect(await piAdapter.detectRoots({}, fakeHome)).toEqual([sessionsDir]);

      const emptyHome = await makeTempDir();
      expect(await piAdapter.detectRoots({}, emptyHome)).toEqual([]);
    });
  });

  describe("scan", () => {
    it("normalizes usage across assistant/non-assistant entries, dedupes forked & repeated entries, hashes non-UUID IDs and workspace paths", async () => {
      const roots = await piAdapter.detectRoots(
        { PI_CODING_AGENT_SESSION_DIR: FIXTURE_SESSIONS_DIR },
        "/nonexistent-home",
      );

      const result = await piAdapter.scan({
        roots,
        sinceUtcMs: Date.parse("2026-06-01T00:00:00.000Z"),
        untilUtcMs: Date.parse("2026-06-30T23:59:59.999Z"),
        hostId: HOST_ID,
        hostTimeZone: TIME_ZONE,
      });

      const hashedAlphaId = opaquePiSessionId("pi-sess-alpha");
      const hashedBrokenId = opaquePiSessionId("pi-sess-broken");
      expect(hashedAlphaId).toMatch(/^pi-[0-9a-f]{16}$/);
      expect(hashedBrokenId).toMatch(/^pi-[0-9a-f]{16}$/);

      const ids = result.sessions.map((s) => s.sessionId).sort();
      expect(ids).toEqual(
        [hashedAlphaId, hashedBrokenId, PARENT_UUID, FORK_UUID].sort(),
      );

      const alpha = result.sessions.find((s) => s.sessionId === hashedAlphaId)!;
      expect(alpha.provider).toBe("pi");
      expect(alpha.source).toBe("pi");
      expect(alpha.tokenDefinitionApplied).toBe("anthropic-split");
      expect(alpha.startedAtUtc).toBe("2026-06-15T18:00:00.000Z");
      expect(alpha.localDay).toBe("2026-06-15");

      // Pi reports input as uncached input, with cacheRead/cacheWrite separate.
      expect(alpha.totals).toEqual({
        uncachedInputTokens: 600,
        cachedInputTokens: 6000,
        cacheCreationTokens: 300,
        outputTokens: 300,
        reasoningTokens: 30,
      });
      expect(alpha.behavior?.toolCalls).toEqual({ Read: 1, Bash: 2 });
      expect(alpha.behavior?.messageCount).toBe(6);

      // Parent session: duplicate assistant entry p_a0 counted once; plus toolResult.usage,
      // type:"usage", compaction.usage (claude-haiku-4-5), and branch_summary.usage (inherited model).
      const parent = result.sessions.find((s) => s.sessionId === PARENT_UUID)!;
      expect(parent.totals).toEqual({
        uncachedInputTokens: 240,
        cachedInputTokens: 2000,
        cacheCreationTokens: 75,
        outputTokens: 120,
        reasoningTokens: 5,
      });
      expect(parent.models).toEqual({
        "claude-sonnet-4-6": {
          uncachedInputTokens: 200,
          cachedInputTokens: 1700,
          cacheCreationTokens: 75,
          outputTokens: 100,
          reasoningTokens: 5,
        },
        "claude-haiku-4-5": {
          uncachedInputTokens: 40,
          cachedInputTokens: 300,
          cacheCreationTokens: 0,
          outputTokens: 20,
          reasoningTokens: 0,
        },
      });
      expect(parent.behavior?.messageCount).toBe(2);
      expect(parent.behavior?.toolCalls).toEqual({ Read: 1 });

      // Fork session with parent present: copied entries are dropped, fork-only turn is kept.
      const fork = result.sessions.find((s) => s.sessionId === FORK_UUID)!;
      expect(fork.startedAtUtc).toBe("2026-06-17T11:00:00.000Z");
      expect(fork.endedAtUtc).toBe("2026-06-17T11:00:20.000Z");
      expect(fork.totals).toEqual({
        uncachedInputTokens: 80,
        cachedInputTokens: 500,
        cacheCreationTokens: 20,
        outputTokens: 40,
        reasoningTokens: 4,
      });
      expect(fork.behavior?.messageCount).toBe(2);
      expect(fork.behavior?.toolCalls).toEqual({ Edit: 1 });

      const broken = result.sessions.find((s) => s.sessionId === hashedBrokenId)!;
      expect(broken.totals.outputTokens).toBe(0);

      // Privacy invariant: raw cwd, repo names, and non-UUID session IDs never reach records.
      const serializedSessions = JSON.stringify(result.sessions);
      expect(serializedSessions).not.toContain("alpha-workspace");
      expect(serializedSessions).not.toContain("secret-repo");
      expect(serializedSessions).not.toContain("secret-parent-repo");
      expect(serializedSessions).not.toContain("secret-fork-repo");
      expect(serializedSessions).not.toContain("pi-sess-alpha");
      expect(serializedSessions).not.toContain("pi-sess-broken");
      expect(alpha.workspaceHash).toBe(
        hashWorkspacePath("/Users/dev/repos/alpha-workspace"),
      );

      expect(result.coverage[0]).toMatchObject({
        provider: "pi",
        sources: ["pi"],
        partial: true,
      });
      expect(result.warnings.some((w) => w.includes("malformed JSON"))).toBe(true);
    });

    it("retains copied entries on a forked session when its parentSession file is missing", async () => {
      const dir = await makeTempDir();
      const forkFixture = path.join(
        FIXTURE_SESSIONS_DIR,
        "fixture-workspace",
        `2026-06-17T11-00-00-000Z_${FORK_UUID}.jsonl`,
      );
      await copyFile(
        forkFixture,
        path.join(dir, `2026-06-17T11-00-00-000Z_${FORK_UUID}.jsonl`),
      );

      const result = await piAdapter.scan({
        roots: [dir],
        sinceUtcMs: Date.parse("2026-06-01T00:00:00.000Z"),
        untilUtcMs: Date.parse("2026-06-30T23:59:59.999Z"),
        hostId: HOST_ID,
        hostTimeZone: "UTC",
      });

      expect(result.warnings).toEqual([]);
      expect(result.sessions).toHaveLength(1);
      const fork = result.sessions[0]!;
      expect(fork.sessionId).toBe(FORK_UUID);
      // Includes copied p_a0 + p_tr0 + p_usg0 + p_cmp0 plus fork-only f_a1.
      expect(fork.totals).toEqual({
        uncachedInputTokens: 270,
        cachedInputTokens: 2100,
        cacheCreationTokens: 80,
        outputTokens: 135,
        reasoningTokens: 9,
      });
      expect(fork.behavior?.messageCount).toBe(4);
      expect(fork.behavior?.toolCalls).toEqual({ Read: 1, Edit: 1 });
    });

    it("hashes custom session IDs and file-stem fallbacks, and dedupes non-assistant usage by entry id", async () => {
      const dir = await makeTempDir();
      await writeFile(
        path.join(dir, "2026-06-18T10-00-00-000Z_secret-custom-repo.jsonl"),
        [
          JSON.stringify({
            type: "session",
            id: "secret-custom-repo-sprint",
            timestamp: "2026-06-18T10:00:00.000Z",
            cwd: "/Users/dev/repos/secret-custom-repo",
          }),
          JSON.stringify({
            type: "usage",
            id: "u-dup",
            timestamp: "2026-06-18T10:01:00.000Z",
            model: "claude-sonnet-4-6",
            input: 50,
            output: 25,
            cacheRead: 100,
            cacheWrite: 0,
          }),
          JSON.stringify({
            type: "usage",
            id: "u-dup",
            timestamp: "2026-06-18T10:01:00.000Z",
            model: "claude-sonnet-4-6",
            input: 50,
            output: 25,
            cacheRead: 100,
            cacheWrite: 0,
          }),
          JSON.stringify({
            type: "toolResult",
            id: "tr-top",
            timestamp: "2026-06-18T10:02:00.000Z",
            model: "claude-sonnet-4-6",
            usage: { input: 10, output: 5, cacheRead: 20, cacheWrite: 0 },
          }),
        ].join("\n") + "\n",
        "utf8",
      );

      // Headerless file falls back to file stem, which must also be hashed.
      await writeFile(
        path.join(dir, "2026-06-18T12-00-00-000Z_headerless-secret-repo.jsonl"),
        JSON.stringify({
          type: "message",
          id: "a-only",
          timestamp: "2026-06-18T12:00:10.000Z",
          message: {
            role: "assistant",
            model: "claude-sonnet-4-6",
            usage: { input: 15, output: 10, cacheRead: 0, cacheWrite: 0 },
          },
        }) + "\n",
        "utf8",
      );

      const result = await piAdapter.scan({
        roots: [dir],
        sinceUtcMs: Date.parse("2026-06-01T00:00:00.000Z"),
        untilUtcMs: Date.parse("2026-06-30T23:59:59.999Z"),
        hostId: HOST_ID,
        hostTimeZone: "UTC",
      });

      expect(result.sessions).toHaveLength(2);
      const custom = result.sessions.find(
        (s) => s.sessionId === opaquePiSessionId("secret-custom-repo-sprint"),
      )!;
      expect(custom.totals).toEqual({
        uncachedInputTokens: 60,
        cachedInputTokens: 120,
        cacheCreationTokens: 0,
        outputTokens: 30,
        reasoningTokens: 0,
      });

      const headerless = result.sessions.find(
        (s) =>
          s.sessionId ===
          opaquePiSessionId("2026-06-18T12-00-00-000Z_headerless-secret-repo"),
      )!;
      expect(headerless.totals.outputTokens).toBe(10);

      const serialized = JSON.stringify(result);
      expect(serialized).not.toContain("secret-custom-repo");
      expect(serialized).not.toContain("headerless-secret-repo");
    });

    it("filters sessions outside the time window", async () => {
      const roots = await piAdapter.detectRoots(
        { PI_CODING_AGENT_SESSION_DIR: FIXTURE_SESSIONS_DIR },
        "/nonexistent-home",
      );

      const result = await piAdapter.scan({
        roots,
        sinceUtcMs: Date.parse("2025-01-01T00:00:00.000Z"),
        untilUtcMs: Date.parse("2025-12-31T23:59:59.999Z"),
        hostId: HOST_ID,
        hostTimeZone: "UTC",
      });

      expect(result.sessions).toHaveLength(0);
    });

    it("keeps behavior-only sessions without inventing token counts", async () => {
      const dir = await makeTempDir();
      const sessionDir = path.join(dir, "encoded-workspace");
      await mkdir(sessionDir, { recursive: true });
      await writeFile(
        path.join(sessionDir, "2026-06-20T10-00-00-000Z_pi-sess-nousage.jsonl"),
        [
          JSON.stringify({
            type: "session",
            id: "pi-sess-nousage",
            timestamp: "2026-06-20T10:00:00.000Z",
            cwd: "/Users/dev/repos/unpriced",
          }),
          JSON.stringify({
            type: "message",
            timestamp: "2026-06-20T10:00:05.000Z",
            message: { role: "user", content: "fixture turn without usage" },
          }),
        ].join("\n") + "\n",
        "utf8",
      );

      const result = await piAdapter.scan({
        roots: [dir],
        sinceUtcMs: Date.parse("2026-06-01T00:00:00.000Z"),
        untilUtcMs: Date.parse("2026-06-30T23:59:59.999Z"),
        hostId: HOST_ID,
        hostTimeZone: "UTC",
      });

      expect(result.sessions).toHaveLength(1);
      const session = result.sessions[0]!;
      expect(session.sessionId).toBe(opaquePiSessionId("pi-sess-nousage"));
      expect(session.totals).toEqual({
        uncachedInputTokens: 0,
        cachedInputTokens: 0,
        cacheCreationTokens: 0,
        outputTokens: 0,
        reasoningTokens: 0,
      });
      expect(session.behavior?.messageCount).toBe(1);
      expect(session.costUsd).toBeNull();
    });

    it("handles completely corrupt JSONL files gracefully with warnings", async () => {
      const dir = await makeTempDir();
      await writeFile(path.join(dir, "broken.jsonl"), "{{{ not json", "utf8");

      const result = await piAdapter.scan({
        roots: [dir],
        sinceUtcMs: Date.parse("2026-01-01T00:00:00.000Z"),
        untilUtcMs: Date.parse("2026-12-31T23:59:59.999Z"),
        hostId: HOST_ID,
        hostTimeZone: "UTC",
      });

      expect(result.sessions).toHaveLength(0);
      expect(result.warnings.length).toBeGreaterThanOrEqual(1);
    });
  });
});
