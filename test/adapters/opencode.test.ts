import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { opencodeAdapter } from "../../src/adapters/opencode.js";
import { hashWorkspacePath } from "../../src/domain/normalize.js";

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

describe("opencodeAdapter", () => {
  it("scans SQLite v1 and v2 schemas plus legacy JSON storage without double-counting or leaking paths", async () => {
    const rootDir = await makeTempDir("agentyear-opencode-");
    const dbPath = path.join(rootDir, "opencode.db");

    const v1Workspace = "C:\\workspace\\alpha-service";
    const v2Workspace = "/workspace/beta-app";
    const legacyWorkspace = "/workspace/legacy-cli";

    const v1Start = Date.UTC(2026, 3, 10, 15, 0, 0);
    const v1End = Date.UTC(2026, 3, 10, 15, 12, 0);
    const v2Start = Date.UTC(2026, 4, 2, 18, 0, 0);
    const v2End = Date.UTC(2026, 4, 2, 18, 20, 0);
    const migStart = Date.UTC(2026, 4, 5, 10, 0, 0);
    const migEnd = Date.UTC(2026, 4, 5, 10, 5, 0);
    const oldStart = Date.UTC(2025, 10, 1, 12, 0, 0);
    const oldEnd = Date.UTC(2025, 10, 1, 12, 10, 0);
    const legacyStart = Date.UTC(2026, 2, 14, 16, 0, 0);
    const legacyEnd = Date.UTC(2026, 2, 14, 16, 8, 0);

    const db = new DatabaseSync(dbPath);
    try {
      db.exec(`
        CREATE TABLE session (
          id TEXT PRIMARY KEY,
          directory TEXT,
          time_created INTEGER,
          time_updated INTEGER
        );
        CREATE TABLE message (
          id TEXT PRIMARY KEY,
          session_id TEXT NOT NULL,
          time_created INTEGER,
          time_updated INTEGER,
          data TEXT NOT NULL
        );
        CREATE TABLE part (
          id TEXT PRIMARY KEY,
          message_id TEXT NOT NULL,
          session_id TEXT NOT NULL,
          data TEXT NOT NULL
        );
        CREATE TABLE session_v2 (
          id TEXT PRIMARY KEY,
          directory TEXT,
          time_created INTEGER,
          time_updated INTEGER
        );
        CREATE TABLE session_message (
          id TEXT PRIMARY KEY,
          session_id TEXT NOT NULL,
          type TEXT,
          time_created INTEGER,
          time_updated INTEGER,
          data TEXT NOT NULL
        );
        CREATE TABLE session_part (
          message_id TEXT NOT NULL,
          session_id TEXT NOT NULL,
          type TEXT,
          data TEXT NOT NULL
        );
      `);

      // v1-only session: ses_v1_alpha
      db.prepare(
        "INSERT INTO session (id, directory, time_created, time_updated) VALUES (?, ?, ?, ?)",
      ).run("ses_v1_alpha", v1Workspace, v1Start, v2End);

      db.prepare(
        "INSERT INTO message (id, session_id, time_created, time_updated, data) VALUES (?, ?, ?, ?, ?)",
      ).run(
        "msg_v1_1",
        "ses_v1_alpha",
        v1Start,
        v1Start,
        JSON.stringify({
          role: "user",
          time: { created: v1Start },
        }),
      );

      db.prepare(
        "INSERT INTO message (id, session_id, time_created, time_updated, data) VALUES (?, ?, ?, ?, ?)",
      ).run(
        "msg_v1_2",
        "ses_v1_alpha",
        v1Start + 10_000,
        v1End,
        JSON.stringify({
          role: "assistant",
          providerID: "anthropic",
          modelID: "claude-sonnet-4-5",
          tokens: {
            input: 1500,
            output: 400,
            reasoning: 250,
            cache: { read: 8000, write: 1200 },
          },
          time: { created: v1Start + 10_000, completed: v1End },
        }),
      );

      const insertPart = db.prepare(
        "INSERT INTO part (id, message_id, session_id, data) VALUES (?, ?, ?, ?)",
      );
      insertPart.run(
        "prt_1",
        "msg_v1_2",
        "ses_v1_alpha",
        JSON.stringify({ type: "tool", tool: "grep" }),
      );
      insertPart.run(
        "prt_2",
        "msg_v1_2",
        "ses_v1_alpha",
        JSON.stringify({ type: "tool", tool: "grep" }),
      );
      insertPart.run(
        "prt_3",
        "msg_v1_2",
        "ses_v1_alpha",
        JSON.stringify({ type: "tool", tool: "edit" }),
      );
      insertPart.run(
        "prt_4",
        "msg_v1_2",
        "ses_v1_alpha",
        JSON.stringify({ type: "text", text: "Completed changes." }),
      );

      // Out-of-window v1 session (2025)
      db.prepare(
        "INSERT INTO session (id, directory, time_created, time_updated) VALUES (?, ?, ?, ?)",
      ).run("ses_2025_old", v1Workspace, oldStart, oldEnd);
      db.prepare(
        "INSERT INTO message (id, session_id, time_created, time_updated, data) VALUES (?, ?, ?, ?, ?)",
      ).run(
        "msg_old_1",
        "ses_2025_old",
        oldStart,
        oldEnd,
        JSON.stringify({
          role: "assistant",
          modelID: "claude-sonnet-4-5",
          tokens: { input: 500, output: 100, reasoning: 0 },
          time: { created: oldStart, completed: oldEnd },
        }),
      );

      // v2 session: ses_v2_beta (multi-model: object model + string model)
      db.prepare(
        "INSERT INTO session_v2 (id, directory, time_created, time_updated) VALUES (?, ?, ?, ?)",
      ).run("ses_v2_beta", v2Workspace, v1Start, v2End);

      const insertV2Msg = db.prepare(
        "INSERT INTO session_message (id, session_id, type, time_created, time_updated, data) VALUES (?, ?, ?, ?, ?, ?)",
      );
      insertV2Msg.run(
        "smsg_1",
        "ses_v2_beta",
        "user",
        v2Start,
        v2Start,
        JSON.stringify({ time: { created: v2Start } }),
      );
      insertV2Msg.run(
        "smsg_2",
        "ses_v2_beta",
        "assistant",
        v2Start + 5_000,
        v2Start + 30_000,
        JSON.stringify({
          model: { providerID: "opencode", id: "deepseek-v4.1-flash-free" },
          tokens: {
            input: 2000,
            output: 300,
            reasoning: 120,
            cache: { read: 6000, write: 0 },
          },
          time: { created: v2Start + 5_000, completed: v2Start + 30_000 },
        }),
      );
      insertV2Msg.run(
        "smsg_3",
        "ses_v2_beta",
        "assistant",
        v2Start + 60_000,
        v2End,
        JSON.stringify({
          model: "gpt-5.2-codex",
          tokens: {
            input: 1000,
            output: 500,
            reasoning: 300,
            cache: { read: 2500, write: 100 },
          },
          time: { created: v2Start + 60_000, completed: v2End },
        }),
      );

      const insertV2Part = db.prepare(
        "INSERT INTO session_part (message_id, session_id, type, data) VALUES (?, ?, ?, ?)",
      );
      insertV2Part.run(
        "smsg_2",
        "ses_v2_beta",
        "tool",
        JSON.stringify({ type: "tool", name: "bash" }),
      );
      insertV2Part.run(
        "smsg_3",
        "ses_v2_beta",
        "tool",
        JSON.stringify({ type: "tool", tool: "bash" }),
      );
      insertV2Part.run(
        "smsg_3",
        "ses_v2_beta",
        "tool",
        JSON.stringify({ type: "tool", name: "read" }),
      );
      insertV2Part.run(
        "smsg_3",
        "ses_v2_beta",
        "text",
        JSON.stringify({ type: "text", text: "Done." }),
      );

      // Migrated session present in BOTH v2 and v1: v2 must win without double-counting
      db.prepare(
        "INSERT INTO session_v2 (id, directory, time_created, time_updated) VALUES (?, ?, ?, ?)",
      ).run("ses_migrated_gamma", v2Workspace, migStart, migEnd);
      insertV2Msg.run(
        "smsg_mig_1",
        "ses_migrated_gamma",
        "assistant",
        migStart,
        migEnd,
        JSON.stringify({
          model: { providerID: "openai", id: "gpt-5.2-codex" },
          tokens: { input: 900, output: 200, reasoning: 50, cache: { read: 400, write: 0 } },
          time: { created: migStart, completed: migEnd },
        }),
      );
      db.prepare(
        "INSERT INTO session (id, directory, time_created, time_updated) VALUES (?, ?, ?, ?)",
      ).run("ses_migrated_gamma", v2Workspace, migStart, migEnd);
      db.prepare(
        "INSERT INTO message (id, session_id, time_created, time_updated, data) VALUES (?, ?, ?, ?, ?)",
      ).run(
        "msg_mig_v1_dup",
        "ses_migrated_gamma",
        migStart,
        migEnd,
        JSON.stringify({
          role: "assistant",
          modelID: "gpt-5.2-codex",
          tokens: { input: 99999, output: 99999, reasoning: 0 },
          time: { created: migStart, completed: migEnd },
        }),
      );
    } finally {
      db.close();
    }

    // Add legacy JSON storage: one unique legacy session + one duplicate of ses_v1_alpha
    await mkdir(path.join(rootDir, "storage", "session", "proj_1"), {
      recursive: true,
    });
    await mkdir(path.join(rootDir, "storage", "message", "ses_legacy_delta"), {
      recursive: true,
    });
    await mkdir(path.join(rootDir, "storage", "message", "ses_v1_alpha"), {
      recursive: true,
    });
    await mkdir(path.join(rootDir, "storage", "part", "msg_leg_1"), {
      recursive: true,
    });

    await writeFile(
      path.join(rootDir, "storage", "session", "proj_1", "ses_legacy_delta.json"),
      JSON.stringify({
        id: "ses_legacy_delta",
        directory: legacyWorkspace,
        time: { created: legacyStart, updated: v2End },
      }),
      "utf8",
    );
    await writeFile(
      path.join(rootDir, "storage", "message", "ses_legacy_delta", "msg_leg_1.json"),
      JSON.stringify({
        id: "msg_leg_1",
        sessionID: "ses_legacy_delta",
        role: "assistant",
        modelID: "claude-haiku-4-5",
        tokens: { input: 800, output: 150, reasoning: 50, cache: { read: 1000, write: 0 } },
        time: { created: legacyStart, completed: legacyEnd },
      }),
      "utf8",
    );
    await writeFile(
      path.join(rootDir, "storage", "part", "msg_leg_1", "prt_leg_1.json"),
      JSON.stringify({
        id: "prt_leg_1",
        messageID: "msg_leg_1",
        type: "tool",
        tool: "glob",
      }),
      "utf8",
    );
    // Duplicate legacy message for ses_v1_alpha (must be ignored because SQLite already has ses_v1_alpha)
    await writeFile(
      path.join(rootDir, "storage", "message", "ses_v1_alpha", "msg_dup.json"),
      JSON.stringify({
        id: "msg_dup",
        sessionID: "ses_v1_alpha",
        role: "assistant",
        modelID: "claude-sonnet-4-5",
        tokens: { input: 77777, output: 77777, reasoning: 0 },
        time: { created: v1Start, completed: v1End },
      }),
      "utf8",
    );

    const result = await opencodeAdapter.scan({
      roots: [rootDir],
      sinceUtcMs: Date.UTC(2026, 0, 1, 0, 0, 0),
      untilUtcMs: Date.UTC(2026, 11, 31, 23, 59, 59),
      hostId: "host-test-01",
      hostTimeZone: "UTC",
    });

    expect(result.warnings).toEqual([]);
    expect(result.sessions.map((s) => s.sessionId)).toEqual([
      "ses_legacy_delta",
      "ses_v1_alpha",
      "ses_v2_beta",
      "ses_migrated_gamma",
    ]);

    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain("alpha-service");
    expect(serialized).not.toContain("beta-app");
    expect(serialized).not.toContain("legacy-cli");

    const v1 = result.sessions.find((s) => s.sessionId === "ses_v1_alpha")!;
    expect(v1.provider).toBe("opencode");
    expect(v1.source).toBe("opencode");
    expect(v1.tokenDefinitionApplied).toBe("anthropic-split");
    expect(v1.workspaceHash).toBe(hashWorkspacePath(v1Workspace));
    expect(v1.primaryModel).toBe("claude-sonnet-4-5");
    expect(v1.totals).toEqual({
      uncachedInputTokens: 1500,
      cachedInputTokens: 8000,
      cacheCreationTokens: 1200,
      outputTokens: 650, // 400 output + 250 reasoning
      reasoningTokens: 250,
    });
    expect(v1.activeDurationMs).toBe(12 * 60_000);
    expect(v1.behavior).toEqual({
      toolCalls: { grep: 2, edit: 1 },
      messageCount: 2,
      peakLocalHour: 15,
    });
    expect(v1.costUsd).not.toBeNull();
    expect(v1.cacheSavingsUsd).not.toBeNull();

    const v2 = result.sessions.find((s) => s.sessionId === "ses_v2_beta")!;
    expect(v2.workspaceHash).toBe(hashWorkspacePath(v2Workspace));
    expect(v2.primaryModel).toBe("deepseek-v4.1-flash-free");
    expect(v2.totals).toEqual({
      uncachedInputTokens: 3000,
      cachedInputTokens: 8500,
      cacheCreationTokens: 100,
      outputTokens: 1220, // (300 + 120) + (500 + 300)
      reasoningTokens: 420, // 120 + 300
    });
    expect(v2.models["deepseek-v4.1-flash-free"]).toEqual({
      uncachedInputTokens: 2000,
      cachedInputTokens: 6000,
      cacheCreationTokens: 0,
      outputTokens: 420,
      reasoningTokens: 120,
    });
    expect(v2.models["gpt-5.2-codex"]).toEqual({
      uncachedInputTokens: 1000,
      cachedInputTokens: 2500,
      cacheCreationTokens: 100,
      outputTokens: 800,
      reasoningTokens: 300,
    });
    expect(v2.behavior).toEqual({
      toolCalls: { bash: 2, read: 1 },
      messageCount: 3,
      peakLocalHour: 18,
    });

    const migrated = result.sessions.find(
      (s) => s.sessionId === "ses_migrated_gamma",
    )!;
    expect(migrated.totals).toEqual({
      uncachedInputTokens: 900,
      cachedInputTokens: 400,
      cacheCreationTokens: 0,
      outputTokens: 250, // 200 + 50 (from v2, NOT v1 duplicate)
      reasoningTokens: 50,
    });

    const legacy = result.sessions.find(
      (s) => s.sessionId === "ses_legacy_delta",
    )!;
    expect(legacy.workspaceHash).toBe(hashWorkspacePath(legacyWorkspace));
    expect(legacy.totals).toEqual({
      uncachedInputTokens: 800,
      cachedInputTokens: 1000,
      cacheCreationTokens: 0,
      outputTokens: 200,
      reasoningTokens: 50,
    });
    expect(legacy.activeDurationMs).toBe(8 * 60_000);
    expect(legacy.behavior).toMatchObject({
      toolCalls: { glob: 1 },
    });

    expect(result.coverage).toEqual([
      {
        provider: "opencode",
        sources: ["opencode"],
        sessionCount: 4,
        earliestDay: "2026-03-14",
        latestDay: "2026-05-05",
        partial: false,
        partialReason: null,
      },
    ]);
  });

  it("prices muse-spark and free-tier OpenCode models at their list API rates", async () => {
    const rootDir = await makeTempDir("agentyear-opencode-muse-");
    const start = Date.UTC(2026, 10, 20, 9, 0, 0);
    const end = Date.UTC(2026, 10, 20, 9, 30, 0);
    await mkdir(path.join(rootDir, "storage", "session", "proj_1"), { recursive: true });
    await mkdir(path.join(rootDir, "storage", "message", "ses_muse"), { recursive: true });
    await writeFile(
      path.join(rootDir, "storage", "session", "proj_1", "ses_muse.json"),
      JSON.stringify({ id: "ses_muse", directory: "/workspace/muse", time: { created: start, updated: end } }),
      "utf8",
    );
    const messages = [
      { id: "msg_muse_1", modelID: "muse-spark", tokens: { input: 1_000_000, output: 60_000, reasoning: 40_000, cache: { read: 2_000_000, write: 0 } } },
      { id: "msg_muse_2", modelID: "minimax-m3.1-flash-free", tokens: { input: 1_000_000, output: 1_000_000, reasoning: 0, cache: { read: 0, write: 0 } } },
    ];
    for (const message of messages) {
      await writeFile(
        path.join(rootDir, "storage", "message", "ses_muse", `${message.id}.json`),
        JSON.stringify({ ...message, sessionID: "ses_muse", role: "assistant", providerID: "opencode", time: { created: start, completed: end } }),
        "utf8",
      );
    }

    const result = await opencodeAdapter.scan({
      roots: [rootDir],
      sinceUtcMs: Date.UTC(2026, 0, 1),
      untilUtcMs: Date.UTC(2026, 11, 31, 23, 59, 59),
      hostId: "host-test-01",
      hostTimeZone: "UTC",
    });

    const [session] = result.sessions;
    expect(session?.models["muse-spark"]?.outputTokens).toBe(100_000);
    expect(session?.costUsd).toBeCloseTo(1.25 + 0.3 + 0.425 + 0.15 + 0.6, 9);
    expect(session?.pricingVersion).toBe("litellm-2026-12-09");
  });

  it("dates usage by the message's own time, never by the row's last write", async () => {
    const rootDir = await makeTempDir("agentyear-opencode-dates-");
    const db = new DatabaseSync(path.join(rootDir, "opencode.db"));
    try {
      db.exec(`
        CREATE TABLE session (id TEXT PRIMARY KEY, directory TEXT, time_created INTEGER, time_updated INTEGER);
        CREATE TABLE message (id TEXT PRIMARY KEY, session_id TEXT NOT NULL, time_created INTEGER, time_updated INTEGER, data TEXT NOT NULL);
      `);
      const day1 = Date.UTC(2026, 5, 1, 12);
      const day9 = Date.UTC(2026, 5, 9, 12);
      db.prepare("INSERT INTO session (id, directory, time_created, time_updated) VALUES (?, ?, ?, ?)")
        .run("ses_dates", "/workspace/dates", day1, day9);
      const insert = db.prepare("INSERT INTO message (id, session_id, time_created, time_updated, data) VALUES (?, ?, ?, ?, ?)");
      const tokens = (output: number) => ({ input: 0, output, reasoning: 0, cache: { read: 0, write: 0 } });
      insert.run("msg_timed", "ses_dates", day1, day1, JSON.stringify({ role: "assistant", modelID: "gpt-5", time: { created: day1 }, tokens: tokens(100) }));
      // No message time and no row creation time: only the row's write time on Jun 9.
      insert.run("msg_untimed", "ses_dates", null, day9, JSON.stringify({ role: "assistant", modelID: "gpt-5", tokens: tokens(5_000) }));
    } finally {
      db.close();
    }

    const result = await opencodeAdapter.scan({
      roots: [rootDir],
      sinceUtcMs: Date.UTC(2026, 0, 1),
      untilUtcMs: Date.UTC(2026, 11, 31, 23, 59, 59),
      hostId: "host-test-01",
      hostTimeZone: "UTC",
    });
    const [session] = result.sessions;
    expect(session?.totals.outputTokens).toBe(5_100);
    expect(session?.dailyTokens).toEqual({ "2026-06-01": 100 });
  });

  it("emits a descriptive warning and continues when opencode.db is corrupt", async () => {
    const rootDir = await makeTempDir("agentyear-opencode-corrupt-");
    await writeFile(
      path.join(rootDir, "opencode.db"),
      "not-a-valid-sqlite-database-header",
      "utf8",
    );

    const result = await opencodeAdapter.scan({
      roots: [rootDir],
      sinceUtcMs: Date.UTC(2026, 0, 1, 0, 0, 0),
      untilUtcMs: Date.UTC(2026, 11, 31, 23, 59, 59),
      hostId: "host-test-01",
      hostTimeZone: "UTC",
    });

    expect(result.sessions).toEqual([]);
    expect(result.warnings).toHaveLength(1);
    expect(result.warnings[0]).toMatch(/Failed to read OpenCode SQLite database/i);
    expect(result.coverage[0]?.sessionCount).toBe(0);
    expect(result.coverage[0]?.partial).toBe(true);
    expect(result.coverage[0]?.partialReason).toBe(
      "Skipped unreadable OpenCode data",
    );
  });

  it("detects OPENCODE_DATA_DIR override and default platform roots", async () => {
    const homeDir = await makeTempDir("agentyear-oc-home-");
    const overrideDir = await makeTempDir("agentyear-oc-override-");
    const xdgData = await makeTempDir("agentyear-oc-xdg-");
    const localAppData = await makeTempDir("agentyear-oc-localapp-");
    const appData = await makeTempDir("agentyear-oc-appdata-");

    const localShareDir = path.join(homeDir, ".local", "share", "opencode");
    const xdgOpencode = path.join(xdgData, "opencode");
    const localAppOpencode = path.join(localAppData, "opencode");
    const appDataOpencode = path.join(appData, "opencode");
    const macOpencode = path.join(
      homeDir,
      "Library",
      "Application Support",
      "opencode",
    );

    await mkdir(localShareDir, { recursive: true });
    await mkdir(xdgOpencode, { recursive: true });
    await mkdir(localAppOpencode, { recursive: true });
    await mkdir(appDataOpencode, { recursive: true });
    await mkdir(macOpencode, { recursive: true });

    const overrideRoots = await opencodeAdapter.detectRoots(
      {
        OPENCODE_DATA_DIR: overrideDir,
        XDG_DATA_HOME: xdgData,
        LOCALAPPDATA: localAppData,
        APPDATA: appData,
      },
      homeDir,
    );
    expect(overrideRoots).toEqual([overrideDir]);

    const defaultRoots = await opencodeAdapter.detectRoots(
      {
        XDG_DATA_HOME: xdgData,
        LOCALAPPDATA: localAppData,
        APPDATA: appData,
      },
      homeDir,
    );
    expect(defaultRoots).toEqual([
      localShareDir,
      xdgOpencode,
      localAppOpencode,
      appDataOpencode,
      macOpencode,
    ]);
  });

  it("counts writes still in the WAL while OpenCode has the database open", async () => {
    const rootDir = await makeTempDir("agentyear-opencode-wal-");
    const writer = new DatabaseSync(path.join(rootDir, "opencode.db"));
    try {
      const at = Date.UTC(2026, 5, 1, 12);
      writer.exec(`
        PRAGMA journal_mode = WAL;
        PRAGMA wal_autocheckpoint = 0;
        CREATE TABLE session (id TEXT PRIMARY KEY, directory TEXT, time_created INTEGER, time_updated INTEGER);
        CREATE TABLE message (id TEXT PRIMARY KEY, session_id TEXT NOT NULL, time_created INTEGER, time_updated INTEGER, data TEXT NOT NULL);
      `);
      writer.prepare("INSERT INTO session VALUES (?, ?, ?, ?)").run("ses_live", "/workspace/live", at, at);
      writer.prepare("INSERT INTO message VALUES (?, ?, ?, ?, ?)").run(
        "msg_live",
        "ses_live",
        at,
        at,
        JSON.stringify({ role: "assistant", modelID: "gpt-5", time: { created: at }, tokens: { input: 0, output: 42, reasoning: 0, cache: { read: 0, write: 0 } } }),
      );

      const result = await opencodeAdapter.scan({
        roots: [rootDir],
        sinceUtcMs: Date.UTC(2026, 0, 1),
        untilUtcMs: Date.UTC(2026, 11, 31, 23, 59, 59),
        hostId: "host-test-01",
        hostTimeZone: "UTC",
      });
      expect(result.sessions.map((session) => session.totals.outputTokens)).toEqual([42]);
    } finally {
      writer.close();
    }
  });
});
