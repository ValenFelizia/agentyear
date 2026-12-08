import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { antigravityAdapter } from "../../src/adapters/antigravity.js";

const FIXTURE_ROOT = fileURLToPath(
  new URL("../fixtures/antigravity", import.meta.url),
);

const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), prefix));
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

describe("antigravityAdapter", () => {
  it("scans transcript.jsonl without double-counting transcript_full.jsonl or chunks, and respects time windows", async () => {
    const result = await antigravityAdapter.scan({
      roots: [FIXTURE_ROOT],
      sinceUtcMs: Date.UTC(2026, 0, 1, 0, 0, 0),
      untilUtcMs: Date.UTC(2026, 11, 31, 23, 59, 59),
      hostId: "host-test-01",
      hostTimeZone: "America/Argentina/Buenos_Aires",
    });

    expect(result.sessions).toHaveLength(1);
    const session = result.sessions[0]!;

    expect(session.provider).toBe("antigravity");
    expect(session.source).toBe("antigravity");
    expect(session.sessionId).toBe("11111111-aaaa-4bbb-8ccc-000000000001");
    expect(session.startedAtUtc).toBe("2026-06-15T14:00:00.000Z");
    expect(session.endedAtUtc).toBe("2026-06-15T14:10:00.000Z");
    expect(session.localDay).toBe("2026-06-15");
    expect(session.primaryModel).toBe("gemini-4-neon-high");
    expect(session.tokenDefinitionApplied).toBe("anthropic-split");
    expect(session.workspaceHash).toBeNull();

    // Exact totals prove transcript_full.jsonl and chunks/ duplicates were ignored
    // and split input_tokens + cache_read_tokens were preserved on warm turns.
    expect(session.totals).toEqual({
      uncachedInputTokens: 22_400,
      cachedInputTokens: 52_800,
      cacheCreationTokens: 0,
      outputTokens: 1_300,
      reasoningTokens: 330,
    });
    expect(session.models).toEqual({
      "gemini-4-neon-high": session.totals,
    });

    expect(session.costUsd).toBeCloseTo(0.07096, 6);
    expect(session.cacheSavingsUsd).toBeCloseTo(0.09504, 6);

    expect(session.activeDurationMs).toBe(600_000);
    expect(session.behavior).toEqual({
      toolCalls: {
        read_file: 2,
        run_command: 1,
        edit_file: 1,
      },
      messageCount: 5,
      peakLocalHour: 11,
    });

    expect(result.warnings).toHaveLength(1);
    expect(result.warnings[0]).toMatch(/corrupt JSONL line 4/i);

    expect(result.coverage).toEqual([
      {
        provider: "antigravity",
        sources: ["antigravity"],
        sessionCount: 1,
        earliestDay: "2026-06-15",
        latestDay: "2026-06-15",
        partial: true,
        partialReason: "Skipped malformed transcript data",
      },
    ]);
  });

  it("includes older sessions when the requested time window covers them", async () => {
    const result = await antigravityAdapter.scan({
      roots: [FIXTURE_ROOT],
      sinceUtcMs: Date.UTC(2025, 0, 1, 0, 0, 0),
      untilUtcMs: Date.UTC(2026, 11, 31, 23, 59, 59),
      hostId: "host-test-01",
      hostTimeZone: "UTC",
    });

    expect(result.sessions.map((s) => s.sessionId)).toEqual([
      "22222222-bbbb-4ccc-8ddd-000000000002",
      "11111111-aaaa-4bbb-8ccc-000000000001",
    ]);
    expect(result.sessions[0]?.primaryModel).toBe("gemini-4-argon");
    expect(result.sessions[0]?.behavior?.toolCalls).toEqual({
      grep_search: 1,
    });
    expect(result.coverage[0]?.earliestDay).toBe("2025-11-20");
    expect(result.coverage[0]?.latestDay).toBe("2026-06-15");
    expect(result.coverage[0]?.sessionCount).toBe(2);
  });

  it("detects ANTIGRAVITY_DATA_DIR override and default platform roots", async () => {
    const homeDir = await makeTempDir("agentyear-ag-home-");
    const overrideDir = await makeTempDir("agentyear-ag-override-");
    const t3Home = await makeTempDir("agentyear-ag-t3-");
    const appData = await makeTempDir("agentyear-ag-appdata-");

    const brainDir = path.join(homeDir, ".gemini", "antigravity", "brain");
    const t3ProviderDir = path.join(
      t3Home,
      "userdata",
      "providers",
      "antigravity",
    );
    const appDataDir = path.join(appData, "antigravity");

    await mkdir(brainDir, { recursive: true });
    await mkdir(t3ProviderDir, { recursive: true });
    await mkdir(appDataDir, { recursive: true });

    const overrideRoots = await antigravityAdapter.detectRoots(
      { ANTIGRAVITY_DATA_DIR: overrideDir, T3_HOME: t3Home, APPDATA: appData },
      homeDir,
    );
    expect(overrideRoots).toEqual([overrideDir]);

    const defaultRoots = await antigravityAdapter.detectRoots(
      { T3_HOME: t3Home, APPDATA: appData },
      homeDir,
    );
    expect(defaultRoots).toEqual([brainDir, t3ProviderDir, appDataDir]);
  });

  it("hashes session ids for transcripts outside brain/<uuid>/ so directory names never leak", async () => {
    const root = await makeTempDir("agentyear-ag-fallback-");
    const sessionDir = path.join(root, "secret-repo-do-not-leak");
    await mkdir(sessionDir, { recursive: true });
    await writeFile(
      path.join(sessionDir, "transcript.jsonl"),
      `${JSON.stringify({
        type: "PLANNER_RESPONSE",
        created_at: "2026-03-01T10:00:00.000Z",
        model: "gemini-4-neon-high",
        input_tokens: 100,
        output_tokens: 50,
      })}
`,
      "utf8",
    );

    const result = await antigravityAdapter.scan({
      roots: [root],
      sinceUtcMs: Date.UTC(2026, 0, 1),
      untilUtcMs: Date.UTC(2026, 11, 31, 23, 59, 59),
      hostId: "host-test-01",
      hostTimeZone: "UTC",
    });

    expect(result.sessions).toHaveLength(1);
    expect(result.sessions[0]?.sessionId).toMatch(/^ag-[0-9a-f]{16}$/);
    expect(JSON.stringify(result)).not.toContain("secret-repo-do-not-leak");
    expect(result.coverage[0]?.partial).toBe(false);
  });

  it("hashes session ids for non-UUID directories under brain/ so repo names never leak", async () => {
    const root = await makeTempDir("agentyear-ag-brain-");
    const brainDir = path.join(root, "brain");
    const sessionDir = path.join(brainDir, "private-repo");
    await mkdir(sessionDir, { recursive: true });
    await writeFile(
      path.join(sessionDir, "transcript.jsonl"),
      `${JSON.stringify({
        type: "PLANNER_RESPONSE",
        created_at: "2026-03-01T10:00:00.000Z",
        model: "gemini-4-neon-high",
        input_tokens: 100,
        output_tokens: 50,
      })}
`,
      "utf8",
    );

    const result = await antigravityAdapter.scan({
      roots: [brainDir],
      sinceUtcMs: Date.UTC(2026, 0, 1),
      untilUtcMs: Date.UTC(2026, 11, 31, 23, 59, 59),
      hostId: "host-test-01",
      hostTimeZone: "UTC",
    });

    expect(result.sessions).toHaveLength(1);
    expect(result.sessions[0]?.sessionId).toMatch(/^ag-[0-9a-f]{16}$/);
    expect(JSON.stringify(result)).not.toContain("private-repo");
  });
});
