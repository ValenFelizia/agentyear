import {
  copyFile,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { claudeAdapter } from "../../src/adapters/claude.js";
import { t3CacheAdapter } from "../../src/adapters/t3Cache.js";
import {
  planKeepChanges,
  runKeep,
  runKeepUninstall,
  resolveKeepHook,
  type HookLauncher,
  type KeepConfig,
  type ResolvedHook,
} from "../../src/ledger/keep.js";
import { readLedgerSessions } from "../../src/ledger/store.js";

const FIXTURES_DIR = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "fixtures",
);

const tempDirs: string[] = [];

async function createTempDir(): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), "agentyear-keep-"));
  tempDirs.push(dir);
  return dir;
}

async function installGlobalCopy(globalRoot: string): Promise<string> {
  const distDir = path.join(globalRoot, "agentyear", "dist");
  await mkdir(distDir, { recursive: true });
  await writeFile(path.join(distDir, "cli.js"), "", "utf8");
  return realpath(path.join(distDir, "cli.js"));
}

function launcherFor(root: string, globalRoot: string, overrides: Partial<HookLauncher> = {}): HookLauncher {
  return {
    runtimePath: "/opt/node 22/bin/node",
    platform: "linux",
    version: "0.1.3",
    globalRoot: async () => globalRoot,
    cwd: path.join(root, "cwd"),
    tempDir: path.join(root, "tmp"),
    ...overrides,
  };
}

/** A globally installed agentyear: the hook runs its CLI entry by absolute path, in exec form. */
async function installedLauncher(root: string): Promise<{ readonly hook: ResolvedHook; readonly entry: unknown }> {
  const globalRoot = path.join(root, "global prefix", "lib", "node_modules");
  const globalCli = await installGlobalCopy(globalRoot);
  return {
    hook: await resolveKeepHook({}, root, launcherFor(root, globalRoot)),
    entry: {
      type: "command",
      command: "/opt/node 22/bin/node",
      args: [globalCli, "snapshot", "--quiet"],
      timeout: 60,
    },
  };
}

async function exists(targetPath: string): Promise<boolean> {
  try {
    await stat(targetPath);
    return true;
  } catch {
    return false;
  }
}

async function readAllLedgerText(agentyearHome: string): Promise<string> {
  const v1Dir = path.join(agentyearHome, "ledger", "v1");
  const hosts = await readdir(v1Dir);
  const chunks: string[] = [];
  for (const host of hosts) {
    const hostDir = path.join(v1Dir, host);
    const files = await readdir(hostDir);
    for (const file of files) {
      chunks.push(await readFile(path.join(hostDir, file), "utf8"));
    }
  }
  return chunks.join("\n");
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) {
      await rm(dir, { recursive: true, force: true });
    }
  }
});

describe("planKeepChanges and runKeep --dry-run", () => {
  it("plans Claude cleanupPeriodDays, T3 retention, and optional SessionEnd hook without touching disk", async () => {
    const root = await createTempDir();
    const launcher = await installedLauncher(root);
    const homeDir = path.join(root, "home");
    const claudeDir = path.join(root, "claude-config");
    const t3Home = path.join(root, "t3-home");
    const t3Userdata = path.join(t3Home, "userdata");
    const agentyearHome = path.join(root, "agentyear-home");

    await mkdir(t3Userdata, { recursive: true });
    const t3SettingsPath = path.join(t3Userdata, "settings.json");
    const originalT3Content = `${JSON.stringify({ usageHistoryRetentionDays: 92 }, null, 2)}\n`;
    await writeFile(t3SettingsPath, originalT3Content, "utf8");

    const env: NodeJS.ProcessEnv = {
      CLAUDE_CONFIG_DIR: claudeDir,
      T3_HOME: t3Home,
      AGENTYEAR_HOME: agentyearHome,
    };

    const result = await runKeep({
      env,
      homeDir,
      hostTimeZone: "UTC",
      dryRun: true,
      installHook: true,
      hook: launcher.hook,
      raiseRetention: true,
      now: new Date("2026-10-01T12:00:00.000Z"),
      adapters: [claudeAdapter, t3CacheAdapter],
    });

    expect(result.dryRun).toBe(true);
    expect(result.appliedChanges).toEqual([]);
    expect(result.snapshot).toBeNull();
    expect(result.plannedChanges.map((c) => c.target)).toEqual([
      "claude-settings",
      "claude-hook",
      "t3-settings",
    ]);

    const claudeChange = result.plannedChanges.find(
      (c) => c.target === "claude-settings",
    );
    expect(claudeChange?.after).toBe(365);

    const t3Change = result.plannedChanges.find(
      (c) => c.target === "t3-settings",
    );
    expect(t3Change?.before).toBe(92);
    expect(t3Change?.after).toBe("unlimited");

    // Verify zero filesystem side effects
    expect(await exists(claudeDir)).toBe(false);
    expect(await exists(agentyearHome)).toBe(false);
    expect(await readFile(t3SettingsPath, "utf8")).toBe(originalT3Content);
  });

  it("skips T3 when absent, respects cleanupPeriodDays >= 365, and replaces dangerous cleanupPeriodDays: 0", async () => {
    const root = await createTempDir();
    const homeDir = path.join(root, "home");
    const claudeDir = path.join(homeDir, ".claude");
    await mkdir(claudeDir, { recursive: true });

    // cleanupPeriodDays >= 365 should not be modified, and absent T3 should not be planned
    await writeFile(
      path.join(claudeDir, "settings.json"),
      JSON.stringify({ cleanupPeriodDays: 500 }),
      "utf8",
    );
    const noChanges = await planKeepChanges({
      env: {},
      homeDir,
      installHook: false,
      raiseRetention: true,
    });
    expect(noChanges).toEqual([]);

    // cleanupPeriodDays: 0 MUST be upgraded to 365
    await writeFile(
      path.join(claudeDir, "settings.json"),
      JSON.stringify({ cleanupPeriodDays: 0 }),
      "utf8",
    );
    const fixZero = await planKeepChanges({
      env: {},
      homeDir,
      installHook: false,
      raiseRetention: true,
    });
    expect(fixZero).toHaveLength(1);
    expect(fixZero[0]?.target).toBe("claude-settings");
    expect(fixZero[0]?.before).toBe(0);
    expect(fixZero[0]?.after).toBe(365);
  });

  it("rejects a JavaScript caller that leaves installHook or raiseRetention out", async () => {
    const root = await createTempDir();
    const homeDir = path.join(root, "home");
    const untyped = planKeepChanges as (options: object) => Promise<unknown>;

    await expect(untyped({ env: {}, homeDir, installHook: true })).rejects.toThrow(
      /raiseRetention/,
    );
    await expect(untyped({ env: {}, homeDir, raiseRetention: false })).rejects.toThrow(
      /installHook/,
    );
    expect(await exists(path.join(homeDir, ".claude"))).toBe(false);
  });
});

describe("runKeep and runKeepUninstall full round-trip", () => {
  it("updates settings, installs hook alongside existing hooks, snapshots real fixtures, stays idempotent, and uninstalls without deleting the ledger", async () => {
    const root = await createTempDir();
    const launcher = await installedLauncher(root);
    const homeDir = path.join(root, "home");
    const claudeDir = path.join(root, "claude");
    const claudeProjectsDir = path.join(claudeDir, "projects", "alpha-workspace");
    const t3Home = path.join(root, "t3");
    const t3UserdataDir = path.join(t3Home, "userdata");
    const agentyearHome = path.join(root, "agentyear-home");

    await mkdir(claudeProjectsDir, { recursive: true });
    await mkdir(t3UserdataDir, { recursive: true });

    // Seed real fixture files on disk
    await copyFile(
      path.join(
        FIXTURES_DIR,
        "claude",
        "projects",
        "alpha-workspace",
        "claude-session-streaming.jsonl",
      ),
      path.join(claudeProjectsDir, "claude-session-streaming.jsonl"),
    );
    await copyFile(
      path.join(
        FIXTURES_DIR,
        "t3-cache",
        "userdata",
        "usage-scan-cache-v18.json",
      ),
      path.join(t3UserdataDir, "usage-scan-cache-v18.json"),
    );

    const existingUserStopHook = {
      matcher: "*",
      hooks: [{ type: "command", command: "echo user-stop-hook" }],
    };
    const existingPreToolHook = {
      hooks: [{ type: "command", command: "echo user-pre-tool" }],
    };

    const claudeSettingsPath = path.join(claudeDir, "settings.json");
    await writeFile(
      claudeSettingsPath,
      `${JSON.stringify(
        {
          theme: "dark",
          cleanupPeriodDays: 30,
          hooks: {
            Stop: [existingUserStopHook],
            PreToolUse: [existingPreToolHook],
          },
        },
        null,
        2,
      )}\n`,
      "utf8",
    );

    const t3SettingsPath = path.join(t3UserdataDir, "settings.json");
    await writeFile(
      t3SettingsPath,
      `${JSON.stringify(
        {
          editor: "cursor",
          usageHistoryRetentionDays: 92,
        },
        null,
        2,
      )}\n`,
      "utf8",
    );

    const env: NodeJS.ProcessEnv = {
      CLAUDE_CONFIG_DIR: claudeDir,
      T3_HOME: t3Home,
      AGENTYEAR_HOME: agentyearHome,
    };
    const fixedNow = new Date("2026-10-01T12:00:00.000Z");

    // 1. First runKeep: applies settings, installs SessionEnd hook, and snapshots real fixtures
    const firstKeep = await runKeep({
      env,
      homeDir,
      hostTimeZone: "UTC",
      installHook: true,
      hook: launcher.hook,
      raiseRetention: true,
      now: fixedNow,
      adapters: [claudeAdapter, t3CacheAdapter],
    });

    expect(firstKeep.dryRun).toBe(false);
    expect(firstKeep.appliedChanges.map((c) => c.target)).toEqual([
      "claude-settings",
      "claude-hook",
      "t3-settings",
    ]);
    expect(firstKeep.snapshot).not.toBeNull();
    expect(firstKeep.snapshot!.scannedCount).toBeGreaterThanOrEqual(2);
    expect(firstKeep.snapshot!.upsertResult.added).toBe(
      firstKeep.snapshot!.scannedCount,
    );
    expect(firstKeep.snapshot!.upsertResult.filesWritten).toBeGreaterThanOrEqual(
      1,
    );

    const claudeAfterFirst = JSON.parse(
      await readFile(claudeSettingsPath, "utf8"),
    );
    expect(claudeAfterFirst.theme).toBe("dark");
    expect(claudeAfterFirst.cleanupPeriodDays).toBe(365);
    expect(claudeAfterFirst.hooks.PreToolUse).toEqual([existingPreToolHook]);
    expect(claudeAfterFirst.hooks.Stop).toEqual([existingUserStopHook]);
    expect(claudeAfterFirst.hooks.SessionEnd).toEqual([
      {
        hooks: [
          launcher.entry,
        ],
      },
    ]);

    const t3AfterFirst = JSON.parse(await readFile(t3SettingsPath, "utf8"));
    expect(t3AfterFirst.editor).toBe("cursor");
    expect(t3AfterFirst.usageHistoryRetentionDays).toBe("unlimited");

    // Verify ledger archived real sessions, native beat t3-cache for claude-sess-001, and no raw paths leaked
    const ledgerSessions = await readLedgerSessions(agentyearHome);
    const claudeSession = ledgerSessions.find(
      (s) => s.provider === "claude" && s.sessionId === "claude-sess-001",
    );
    expect(claudeSession?.source).toBe("claude");
    expect(claudeSession?.behavior).not.toBeNull();

    const codexFromCache = ledgerSessions.find(
      (s) => s.provider === "codex" && s.sessionId === "codex-sess-001",
    );
    expect(codexFromCache?.source).toBe("t3-cache");

    const allLedgerText = await readAllLedgerText(agentyearHome);
    expect(allLedgerText).not.toContain("secret-alpha-app");
    expect(allLedgerText).not.toContain("secret-repo-do-not-leak");

    // 2. Second runKeep: completely idempotent and preserves original backups in config.json
    const secondKeep = await runKeep({
      env,
      homeDir,
      hostTimeZone: "UTC",
      installHook: true,
      hook: launcher.hook,
      raiseRetention: true,
      now: new Date("2026-10-02T12:00:00.000Z"),
      adapters: [claudeAdapter, t3CacheAdapter],
    });

    expect(secondKeep.plannedChanges).toEqual([]);
    expect(secondKeep.appliedChanges).toEqual([]);
    expect(secondKeep.snapshot?.upsertResult).toEqual({
      added: 0,
      updated: 0,
      skipped: firstKeep.snapshot!.scannedCount,
      filesWritten: 0,
    });

    const configAfterSecond = JSON.parse(
      await readFile(path.join(agentyearHome, "config.json"), "utf8"),
    ) as KeepConfig;
    expect(configAfterSecond.claudeHooks).toHaveLength(1);
    expect(configAfterSecond.settingsBackups).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          filePath: claudeSettingsPath,
          key: "cleanupPeriodDays",
          hadKey: true,
          previousValue: 30,
          fileExisted: true,
        }),
        expect.objectContaining({
          filePath: t3SettingsPath,
          key: "usageHistoryRetentionDays",
          hadKey: true,
          previousValue: 92,
          fileExisted: true,
        }),
      ]),
    );

    // 3. Uninstall --dry-run reports reversions without touching files
    const dryUninstall = await runKeepUninstall({
      env,
      homeDir,
      dryRun: true,
    });
    expect(dryUninstall.dryRun).toBe(true);
    expect(dryUninstall.hookRemoved).toBe(true);
    expect(dryUninstall.ledgerPreserved).toBe(true);
    expect(dryUninstall.revertedChanges).toHaveLength(3);

    const claudeAfterDryUninstall = JSON.parse(
      await readFile(claudeSettingsPath, "utf8"),
    );
    expect(claudeAfterDryUninstall.cleanupPeriodDays).toBe(365);
    expect(claudeAfterDryUninstall.hooks.SessionEnd).toHaveLength(1);

    // 4. Real uninstall: removes ONLY our hook, restores original settings, preserves ledger
    const uninstall = await runKeepUninstall({
      env,
      homeDir,
      now: new Date("2026-10-03T12:00:00.000Z"),
    });
    expect(uninstall.dryRun).toBe(false);
    expect(uninstall.hookRemoved).toBe(true);
    expect(uninstall.ledgerPreserved).toBe(true);
    expect(uninstall.revertedChanges).toHaveLength(3);

    const claudeAfterUninstall = JSON.parse(
      await readFile(claudeSettingsPath, "utf8"),
    );
    expect(claudeAfterUninstall).toEqual({
      theme: "dark",
      cleanupPeriodDays: 30,
      hooks: {
        Stop: [existingUserStopHook],
        PreToolUse: [existingPreToolHook],
      },
    });

    const t3AfterUninstall = JSON.parse(await readFile(t3SettingsPath, "utf8"));
    expect(t3AfterUninstall).toEqual({
      editor: "cursor",
      usageHistoryRetentionDays: 92,
    });

    const configAfterUninstall = JSON.parse(
      await readFile(path.join(agentyearHome, "config.json"), "utf8"),
    ) as KeepConfig;
    expect(configAfterUninstall.settingsBackups).toEqual([]);
    expect(configAfterUninstall.claudeHooks).toEqual([]);

    // Ledger must remain completely intact after uninstall
    const ledgerAfterUninstall = await readLedgerSessions(agentyearHome);
    expect(ledgerAfterUninstall).toEqual(ledgerSessions);
  });

  it("removes newly added keys and cleans empty hooks containers on uninstall, and respects applySettings: false", async () => {
    const root = await createTempDir();
    const launcher = await installedLauncher(root);
    const homeDir = path.join(root, "home");
    const claudeDir = path.join(root, "claude");
    const agentyearHome = path.join(root, "agentyear-home");
    await mkdir(claudeDir, { recursive: true });

    const claudeSettingsPath = path.join(claudeDir, "settings.json");
    await writeFile(
      claudeSettingsPath,
      `${JSON.stringify({ model: "claude-sonnet-4-6" }, null, 2)}\n`,
      "utf8",
    );

    const env: NodeJS.ProcessEnv = {
      CLAUDE_CONFIG_DIR: claudeDir,
      AGENTYEAR_HOME: agentyearHome,
    };

    // applySettings: false skips editing settings.json while still creating host-id/snapshot
    const snapshotOnly = await runKeep({
      env,
      homeDir,
      hostTimeZone: "UTC",
      applySettings: false,
      installHook: true,
      hook: launcher.hook,
      raiseRetention: true,
      adapters: [],
    });
    expect(snapshotOnly.appliedChanges).toEqual([]);
    expect(snapshotOnly.snapshot).not.toBeNull();
    expect(
      JSON.parse(await readFile(claudeSettingsPath, "utf8")),
    ).toEqual({ model: "claude-sonnet-4-6" });

    // Now apply settings + hook when neither cleanupPeriodDays nor hooks existed beforehand
    await runKeep({
      env,
      homeDir,
      hostTimeZone: "UTC",
      installHook: true,
      hook: launcher.hook,
      raiseRetention: true,
      adapters: [],
    });

    const appliedDoc = JSON.parse(await readFile(claudeSettingsPath, "utf8"));
    expect(appliedDoc.cleanupPeriodDays).toBe(365);
    expect(appliedDoc.hooks.SessionEnd).toHaveLength(1);

    await runKeepUninstall({ env, homeDir });

    const revertedDoc = JSON.parse(await readFile(claudeSettingsPath, "utf8"));
    expect(revertedDoc).toEqual({ model: "claude-sonnet-4-6" });
    expect("cleanupPeriodDays" in revertedDoc).toBe(false);
    expect("hooks" in revertedDoc).toBe(false);
  });

  it("leaves a user-raised cleanupPeriodDays and a pre-existing agentyear hook alone on uninstall", async () => {
    const root = await createTempDir();
    const homeDir = path.join(root, "home");
    const claudeDir = path.join(root, "claude");
    const agentyearHome = path.join(root, "agentyear-home");
    await mkdir(claudeDir, { recursive: true });

    const userHook = {
      hooks: [{ type: "command", command: "npx --yes agentyear snapshot --quiet" }],
    };
    const claudeSettingsPath = path.join(claudeDir, "settings.json");
    await writeFile(
      claudeSettingsPath,
      JSON.stringify({ cleanupPeriodDays: 30, hooks: { SessionEnd: [userHook] } }),
      "utf8",
    );
    const env: NodeJS.ProcessEnv = {
      CLAUDE_CONFIG_DIR: claudeDir,
      AGENTYEAR_HOME: agentyearHome,
    };

    // keep without the hook, raising retention: only cleanupPeriodDays changes
    const kept = await runKeep({
      env,
      homeDir,
      hostTimeZone: "UTC",
      installHook: false,
      raiseRetention: true,
      adapters: [],
    });
    expect(kept.appliedChanges.map((c) => c.target)).toEqual(["claude-settings"]);
    const config = JSON.parse(
      await readFile(path.join(agentyearHome, "config.json"), "utf8"),
    ) as KeepConfig;
    expect(config.claudeHooks).toEqual([]);
    expect(config.settingsBackups).toEqual([
      expect.objectContaining({ key: "cleanupPeriodDays", previousValue: 30, appliedValue: 365 }),
    ]);

    // The user later raises retention further by hand
    const edited = JSON.parse(await readFile(claudeSettingsPath, "utf8"));
    edited.cleanupPeriodDays = 730;
    await writeFile(claudeSettingsPath, JSON.stringify(edited), "utf8");

    const uninstall = await runKeepUninstall({ env, homeDir });
    expect(uninstall.hookRemoved).toBe(false);
    expect(uninstall.revertedChanges).toEqual([]);
    expect(JSON.parse(await readFile(claudeSettingsPath, "utf8"))).toEqual({
      cleanupPeriodDays: 730,
      hooks: { SessionEnd: [userHook] },
    });
  });

  it("keeps a user-created agentyear Stop hook when keep installed the SessionEnd hook", async () => {
    const root = await createTempDir();
    const launcher = await installedLauncher(root);
    const homeDir = path.join(root, "home");
    const claudeDir = path.join(root, "claude");
    const agentyearHome = path.join(root, "agentyear-home");
    await mkdir(claudeDir, { recursive: true });

    const userStop = {
      hooks: [{ type: "command", command: "agentyear snapshot --quiet" }],
    };
    const claudeSettingsPath = path.join(claudeDir, "settings.json");
    await writeFile(
      claudeSettingsPath,
      JSON.stringify({ cleanupPeriodDays: 400, hooks: { Stop: [userStop] } }),
      "utf8",
    );
    const env: NodeJS.ProcessEnv = {
      CLAUDE_CONFIG_DIR: claudeDir,
      AGENTYEAR_HOME: agentyearHome,
    };

    await runKeep({ env, homeDir, hostTimeZone: "UTC", installHook: true, hook: launcher.hook, raiseRetention: true, adapters: [] });
    const installed = JSON.parse(await readFile(claudeSettingsPath, "utf8"));
    expect(installed.hooks.SessionEnd).toEqual([
      { hooks: [launcher.entry] },
    ]);
    const config = JSON.parse(
      await readFile(path.join(agentyearHome, "config.json"), "utf8"),
    ) as KeepConfig;
    expect(config.claudeHooks.map((record) => record.event)).toEqual(["SessionEnd"]);

    const uninstall = await runKeepUninstall({ env, homeDir });
    expect(uninstall.hookRemoved).toBe(true);
    expect(JSON.parse(await readFile(claudeSettingsPath, "utf8"))).toEqual({
      cleanupPeriodDays: 400,
      hooks: { Stop: [userStop] },
    });
  });

  it("removes both SessionEnd and legacy Stop hooks for configs from earlier builds", async () => {
    const root = await createTempDir();
    const homeDir = path.join(root, "home");
    const claudeDir = path.join(root, "claude");
    const agentyearHome = path.join(root, "agentyear-home");
    await mkdir(claudeDir, { recursive: true });
    await mkdir(agentyearHome, { recursive: true });

    const userStop = { hooks: [{ type: "command", command: "echo keep-me" }] };
    const agentyearHook = {
      hooks: [{ type: "command", command: "agentyear snapshot --quiet" }],
    };
    const claudeSettingsPath = path.join(claudeDir, "settings.json");
    await writeFile(
      claudeSettingsPath,
      JSON.stringify({
        hooks: {
          Stop: [userStop, agentyearHook],
          SessionEnd: [{ hooks: [{ type: "command", command: "npx --yes agentyear snapshot --quiet" }] }],
        },
      }),
      "utf8",
    );
    // Legacy config.json: no claudeHookEvent recorded.
    await writeFile(
      path.join(agentyearHome, "config.json"),
      JSON.stringify({
        schemaVersion: 1,
        updatedAtUtc: "2026-01-01T00:00:00.000Z",
        settingsBackups: [],
        claudeHookInstalled: true,
        claudeSettingsPath,
      }),
      "utf8",
    );
    const env: NodeJS.ProcessEnv = {
      CLAUDE_CONFIG_DIR: claudeDir,
      AGENTYEAR_HOME: agentyearHome,
    };

    const uninstall = await runKeepUninstall({ env, homeDir });
    expect(uninstall.hookRemoved).toBe(true);
    expect(JSON.parse(await readFile(claudeSettingsPath, "utf8"))).toEqual({
      hooks: { Stop: [userStop] },
    });
  });
  it("removes an exec-form agentyear hook that config.json has no record of, and leaves another tool's", async () => {
    const root = await createTempDir();
    const homeDir = path.join(root, "home");
    const claudeDir = path.join(root, "claude");
    const agentyearHome = path.join(root, "agentyear-home");
    await mkdir(claudeDir, { recursive: true });
    const execHook = (tool: string) => ({
      hooks: [{
        type: "command",
        command: "/usr/local/bin/node",
        args: [`/usr/local/lib/node_modules/${tool}/dist/cli.js`, "snapshot", "--quiet"],
        timeout: 60,
      }],
    });
    const claudeSettingsPath = path.join(claudeDir, "settings.json");
    const settingsWithExecHooks = JSON.stringify({
      cleanupPeriodDays: 400,
      hooks: { SessionEnd: [execHook("othertool"), execHook("agentyear")] },
    });
    await writeFile(claudeSettingsPath, settingsWithExecHooks, "utf8");
    const env: NodeJS.ProcessEnv = { CLAUDE_CONFIG_DIR: claudeDir, AGENTYEAR_HOME: agentyearHome };

    const launcher = await installedLauncher(root);
    await runKeep({ env, homeDir, hostTimeZone: "UTC", installHook: true, hook: launcher.hook, raiseRetention: true, adapters: [] });
    expect(JSON.parse(await readFile(claudeSettingsPath, "utf8")).hooks.SessionEnd).toEqual([
      execHook("othertool"),
      { hooks: [launcher.entry] },
    ]);

    await writeFile(claudeSettingsPath, settingsWithExecHooks, "utf8");
    await writeFile(
      path.join(agentyearHome, "config.json"),
      JSON.stringify({
        schemaVersion: 1,
        updatedAtUtc: "2026-01-01T00:00:00.000Z",
        settingsBackups: [],
        claudeHookInstalled: true,
        claudeHookEvent: "SessionEnd",
        claudeSettingsPath,
      }),
      "utf8",
    );
    const uninstall = await runKeepUninstall({ env, homeDir });
    expect(uninstall.hookRemoved).toBe(true);
    expect(JSON.parse(await readFile(claudeSettingsPath, "utf8"))).toEqual({
      cleanupPeriodDays: 400,
      hooks: { SessionEnd: [execHook("othertool")] },
    });

    await rm(path.join(agentyearHome, "config.json"));
    await writeFile(claudeSettingsPath, settingsWithExecHooks, "utf8");
    expect((await runKeepUninstall({ env, homeDir })).hookRemoved).toBe(true);
    expect(JSON.parse(await readFile(claudeSettingsPath, "utf8"))).toEqual({
      cleanupPeriodDays: 400,
      hooks: { SessionEnd: [execHook("othertool")] },
    });
  });
});

describe("resolveKeepHook trusts only a global install outside the project and temp folders", () => {
  const isPinnedNpx = (resolved: ResolvedHook) =>
    resolved.hook.args === undefined && resolved.hook.command.includes("agentyear@0.1.3");

  it("falls back to pinned npx when the global root sits in the working folder, the temp folder or an _npx cache", async () => {
    const root = await createTempDir();
    const inCwd = path.join(root, "cwd", "node_modules");
    const inTemp = path.join(root, "tmp", "prefix", "lib", "node_modules");
    const inNpx = path.join(root, "cache", "_npx", "abc", "node_modules");
    const trusted = path.join(root, "user prefix", "lib", "node_modules");
    for (const globalRoot of [inCwd, inTemp, inNpx, trusted]) await installGlobalCopy(globalRoot);

    for (const globalRoot of [inCwd, inTemp, inNpx]) {
      expect(isPinnedNpx(await resolveKeepHook({}, root, launcherFor(root, globalRoot)))).toBe(true);
    }
    expect(isPinnedNpx(await resolveKeepHook({}, root, launcherFor(root, trusted)))).toBe(false);
    // Run from home (or above it), a global install under home, as with nvm, stays trusted.
    expect(isPinnedNpx(await resolveKeepHook({}, root, launcherFor(root, trusted, { cwd: root })))).toBe(false);
    expect(
      isPinnedNpx(await resolveKeepHook({}, root, launcherFor(root, trusted, { cwd: path.dirname(root) }))),
    ).toBe(false);
  });

  it("falls back to pinned npx for a linked checkout whose folder is not named agentyear", async () => {
    const root = await createTempDir();
    const checkout = path.join(root, "renamed checkout");
    await mkdir(path.join(checkout, "dist"), { recursive: true });
    await writeFile(path.join(checkout, "dist", "cli.js"), "", "utf8");
    const globalRoot = path.join(root, "user prefix", "lib", "node_modules");
    await mkdir(globalRoot, { recursive: true });
    // npm link: the global package is a link to the checkout (a junction needs no privileges on Windows).
    await symlink(checkout, path.join(globalRoot, "agentyear"), "junction");

    // Uninstall could not recognize an exec hook into "renamed checkout" without config.json.
    expect(isPinnedNpx(await resolveKeepHook({}, root, launcherFor(root, globalRoot)))).toBe(true);
  });

  it("classifies the runtime by its real path, and writes that real path", async () => {
    const root = await createTempDir();
    const globalRoot = path.join(root, "user prefix", "lib", "node_modules");
    await installGlobalCopy(globalRoot);

    const siblingOfDots = await resolveKeepHook({}, root, launcherFor(root, globalRoot, {
      runtimePath: path.join(root, "tmp", "..fnm", "bin", "node"),
    }));
    expect(isPinnedNpx(siblingOfDots)).toBe(true);

    const realTemp = path.join(root, "real temp");
    const realRuntime = path.join(realTemp, "node", "bin", "node");
    await mkdir(path.dirname(realRuntime), { recursive: true });
    await writeFile(realRuntime, "", "utf8");
    // A junction needs no privilege on Windows, so this runs everywhere.
    await symlink(realTemp, path.join(root, "temp link"), "junction");
    const viaLinkedTemp = await resolveKeepHook({}, root, launcherFor(root, globalRoot, {
      runtimePath: realRuntime,
      tempDir: path.join(root, "temp link"),
    }));
    expect(isPinnedNpx(viaLinkedTemp)).toBe(true);

    const viaLinkedRuntime = await resolveKeepHook({}, root, launcherFor(root, globalRoot, {
      runtimePath: path.join(root, "temp link", "node", "bin", "node"),
    }));
    expect(viaLinkedRuntime.hook.command).toBe(await realpath(realRuntime));
  });
});
