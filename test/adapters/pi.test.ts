import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { piAdapter } from "../../src/adapters/pi.js";
import { hashWorkspacePath } from "../../src/domain/normalize.js";

const FIXTURE_ROOT = fileURLToPath(new URL("../fixtures/pi", import.meta.url));
const HOST_ID = "test-host-pi";
const TIME_ZONE = "America/Argentina/Buenos_Aires";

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
    it("prefers <PI_CONFIG_DIR>/sessions when present, else falls back to <PI_CONFIG_DIR>", async () => {
      const withSessions = await piAdapter.detectRoots(
        { PI_CONFIG_DIR: FIXTURE_ROOT },
        "/nonexistent-home",
      );
      expect(withSessions).toEqual([path.join(FIXTURE_ROOT, "sessions")]);

      const flatDir = await makeTempDir();
      await mkdir(path.join(flatDir, "sessions"), { recursive: true });
      expect(
        await piAdapter.detectRoots({ PI_CONFIG_DIR: flatDir }, "/nonexistent-home"),
      ).toEqual([path.join(flatDir, "sessions")]);

      const missing = await makeTempDir();
      expect(
        await piAdapter.detectRoots(
          { PI_CONFIG_DIR: path.join(missing, "nope") },
          FIXTURE_ROOT,
        ),
      ).toEqual([]);
    });

    it("falls back to <homeDir>/.pi/agent/sessions when PI_CONFIG_DIR is unset", async () => {
      const fakeHome = await makeTempDir();
      const sessionsDir = path.join(fakeHome, ".pi", "agent", "sessions");
      await mkdir(sessionsDir, { recursive: true });

      expect(await piAdapter.detectRoots({}, fakeHome)).toEqual([sessionsDir]);

      const emptyHome = await makeTempDir();
      expect(await piAdapter.detectRoots({}, emptyHome)).toEqual([]);
    });
  });

  describe("scan", () => {
    it("normalizes anthropic-split usage, dedupes tool calls, hashes workspace paths, and reports behavioral signals", async () => {
      const roots = await piAdapter.detectRoots(
        { PI_CONFIG_DIR: FIXTURE_ROOT },
        "/nonexistent-home",
      );

      const result = await piAdapter.scan({
        roots,
        sinceUtcMs: Date.parse("2026-06-01T00:00:00.000Z"),
        untilUtcMs: Date.parse("2026-06-30T23:59:59.999Z"),
        hostId: HOST_ID,
        hostTimeZone: TIME_ZONE,
      });

      // alpha carries usage; the malformed line belongs to the broken session and
      // yields a warning rather than dropping it.
      const ids = result.sessions.map((s) => s.sessionId).sort();
      expect(ids).toEqual(["pi-sess-alpha", "pi-sess-broken"]);

      const alpha = result.sessions.find((s) => s.sessionId === "pi-sess-alpha")!;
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

      const broken = result.sessions.find((s) => s.sessionId === "pi-sess-broken")!;
      expect(broken.totals.outputTokens).toBe(0);

      // Privacy invariant: the raw cwd never leaves the adapter.
      const serialized = JSON.stringify(result);
      expect(serialized).not.toContain("alpha-workspace");
      expect(serialized).not.toContain("secret-repo");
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

    it("filters sessions outside the time window", async () => {
      const roots = await piAdapter.detectRoots(
        { PI_CONFIG_DIR: FIXTURE_ROOT },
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
      expect(session.totals).toEqual({
        uncachedInputTokens: 0,
        cachedInputTokens: 0,
        cacheCreationTokens: 0,
        outputTokens: 0,
        reasoningTokens: 0,
      });
      expect(session.behavior?.messageCount).toBe(1);
      // Usage-less sessions are dropped by buildSessionRecord unless run tracking
      // is requested; Pi keeps them as behavior-only activity.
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