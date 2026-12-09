import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import {
  chmod,
  copyFile,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readlink,
  rename,
  rm,
  stat,
  symlink,
  unlink,
  writeFile,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { runKeep } from "../../src/ledger/keep.js";

const BUILT_CLI = fileURLToPath(new URL("../../dist/cli.js", import.meta.url));
const FIXTURES_DIR = fileURLToPath(new URL("../fixtures", import.meta.url));
const IS_WINDOWS = process.platform === "win32";
const IS_ROOT = process.getuid?.() === 0;
/** Appears only in link targets, never in a configured path. */
const PRIVATE_FOLDER = "private-dotfiles-q7w3";

const tempDirs: string[] = [];

afterEach(async () => {
  for (const dir of tempDirs.splice(0)) {
    await rm(dir, { recursive: true, force: true });
  }
});

interface Sandbox {
  readonly root: string;
  readonly env: NodeJS.ProcessEnv;
  readonly claudeDir: string;
  readonly claudeSettings: string;
  readonly t3Settings: string;
  readonly dotfiles: string;
  readonly agentyearHome: string;
}

async function createSandbox(): Promise<Sandbox> {
  const root = await mkdtemp(path.join(os.tmpdir(), "agentyear-links-"));
  tempDirs.push(root);
  const claudeDir = path.join(root, "claude");
  const t3Home = path.join(root, "t3");
  const t3Userdata = path.join(t3Home, "userdata");
  const dotfiles = path.join(root, PRIVATE_FOLDER);
  const agentyearHome = path.join(root, "agentyear-home");
  const projectDir = path.join(claudeDir, "projects", "alpha-workspace");
  await mkdir(projectDir, { recursive: true });
  await mkdir(t3Userdata, { recursive: true });
  await mkdir(dotfiles, { recursive: true });
  await copyFile(
    path.join(FIXTURES_DIR, "claude", "projects", "alpha-workspace", "claude-session-streaming.jsonl"),
    path.join(projectDir, "claude-session-streaming.jsonl"),
  );
  return {
    root,
    claudeDir,
    claudeSettings: path.join(claudeDir, "settings.json"),
    t3Settings: path.join(t3Userdata, "settings.json"),
    dotfiles,
    agentyearHome,
    env: {
      ...process.env,
      HOME: root,
      USERPROFILE: root,
      AGENTYEAR_HOME: agentyearHome,
      CLAUDE_CONFIG_DIR: claudeDir,
      T3_HOME: t3Home,
      CODEX_HOME: path.join(root, "missing-codex"),
      OPENCODE_DATA_DIR: path.join(root, "missing-opencode"),
      ANTIGRAVITY_DATA_DIR: path.join(root, "missing-antigravity"),
    },
  };
}

function runCli(sandbox: Sandbox, args: readonly string[]): { status: number | null; stderr: string } {
  const result = spawnSync(process.execPath, [BUILT_CLI, ...args], {
    encoding: "utf8",
    env: sandbox.env,
  });
  return { status: result.status, stderr: result.stderr };
}

/** False where the OS refuses to create the link (Windows without the symlink privilege). */
async function tryLink(target: string, linkPath: string, type?: "junction"): Promise<boolean> {
  try {
    await symlink(target, linkPath, type);
    return true;
  } catch (error) {
    if (IS_WINDOWS && (error as NodeJS.ErrnoException).code === "EPERM") {
      return false;
    }
    throw error;
  }
}

async function writeJson(filePath: string, content: object): Promise<void> {
  await writeFile(filePath, `${JSON.stringify(content, null, 2)}\n`);
}

async function linkSettings(linkPath: string, target: string, content: object): Promise<boolean> {
  await writeJson(target, content);
  await chmod(target, 0o640);
  return tryLink(target, linkPath);
}

async function expectLinkTo(linkPath: string, target: string): Promise<void> {
  expect((await lstat(linkPath)).isSymbolicLink()).toBe(true);
  expect(await readlink(linkPath)).toBe(target);
}

async function readJson(filePath: string): Promise<Record<string, unknown>> {
  return JSON.parse(await readFile(filePath, "utf8")) as Record<string, unknown>;
}

async function readBackupKeys(sandbox: Sandbox): Promise<string[]> {
  const config = await readJson(path.join(sandbox.agentyearHome, "config.json"));
  return (config["settingsBackups"] as { filePath: string; key: string }[]).map(
    (backup) => `${path.basename(path.dirname(backup.filePath))}:${backup.key}`,
  );
}

async function keepErrorMessage(sandbox: Sandbox): Promise<string> {
  const error = await runKeep({
    env: sandbox.env,
    homeDir: sandbox.root,
    hostTimeZone: "UTC",
    installHook: false,
    raiseRetention: true,
    adapters: [],
  }).then(
    () => undefined,
    (thrown: unknown) => thrown,
  );
  expect(error).toBeInstanceOf(Error);
  return (error as Error).message;
}

describe.skipIf(!existsSync(BUILT_CLI))("symlinked settings", () => {
  it("edits the dotfiles target through keep and keep --uninstall and keeps both links", async (ctx) => {
    const sandbox = await createSandbox();
    const claudeTarget = path.join(sandbox.dotfiles, "claude-settings.json");
    const t3Target = path.join(sandbox.dotfiles, "t3-settings.json");
    const linked =
      (await linkSettings(sandbox.claudeSettings, claudeTarget, {
        cleanupPeriodDays: 30,
        permissions: { deny: ["Bash(curl:*)"] },
      })) &&
      (await linkSettings(sandbox.t3Settings, t3Target, { usageHistoryRetentionDays: 92 }));
    if (!linked) return ctx.skip();

    expect(runCli(sandbox, ["keep", "--yes", "--raise-retention"]).status).toBe(0);
    await expectLinkTo(sandbox.claudeSettings, claudeTarget);
    await expectLinkTo(sandbox.t3Settings, t3Target);
    const claudeKept = await readJson(claudeTarget);
    expect(claudeKept["cleanupPeriodDays"]).not.toBe(30);
    expect(claudeKept["permissions"]).toEqual({ deny: ["Bash(curl:*)"] });
    expect(claudeKept["hooks"]).toBeDefined();
    expect((await readJson(t3Target))["usageHistoryRetentionDays"]).not.toBe(92);
    if (!IS_WINDOWS) {
      expect(((await stat(claudeTarget)).mode & 0o777).toString(8)).toBe("640");
      expect(((await stat(t3Target)).mode & 0o777).toString(8)).toBe("640");
    }

    expect(runCli(sandbox, ["keep", "--uninstall"]).status).toBe(0);
    await expectLinkTo(sandbox.claudeSettings, claudeTarget);
    await expectLinkTo(sandbox.t3Settings, t3Target);
    expect(await readJson(claudeTarget)).toEqual({
      cleanupPeriodDays: 30,
      permissions: { deny: ["Bash(curl:*)"] },
    });
    expect(await readJson(t3Target)).toEqual({ usageHistoryRetentionDays: 92 });
    expect(await readBackupKeys(sandbox)).toEqual([]);
    if (!IS_WINDOWS) {
      expect(((await stat(claudeTarget)).mode & 0o777).toString(8)).toBe("640");
    }
  });

  it("keeps a relative link's text when editing through it", async (ctx) => {
    const sandbox = await createSandbox();
    const target = path.join(sandbox.dotfiles, "claude-settings.json");
    const relative = path.relative(sandbox.claudeDir, target);
    await writeJson(target, { cleanupPeriodDays: 30 });
    if (!(await tryLink(relative, sandbox.claudeSettings))) return ctx.skip();

    expect(runCli(sandbox, ["keep", "--yes", "--raise-retention"]).status).toBe(0);
    expect(await readlink(sandbox.claudeSettings)).toBe(relative);
    expect((await readJson(target))["cleanupPeriodDays"]).toBe(365);
  });

  it("edits through a linked settings folder and keeps the folder link", async (ctx) => {
    const sandbox = await createSandbox();
    const realDir = path.join(sandbox.dotfiles, "claude");
    await rename(sandbox.claudeDir, realDir);
    if (!(await tryLink(realDir, sandbox.claudeDir, "junction"))) return ctx.skip();
    await writeJson(sandbox.claudeSettings, { cleanupPeriodDays: 30 });

    expect(runCli(sandbox, ["keep", "--yes", "--raise-retention"]).status).toBe(0);
    expect((await lstat(sandbox.claudeDir)).isSymbolicLink()).toBe(true);
    expect((await readJson(path.join(realDir, "settings.json")))["cleanupPeriodDays"]).toBe(365);

    expect(runCli(sandbox, ["keep", "--uninstall"]).status).toBe(0);
    expect((await lstat(sandbox.claudeDir)).isSymbolicLink()).toBe(true);
    expect(await readJson(path.join(realDir, "settings.json"))).toEqual({ cleanupPeriodDays: 30 });
  });

  it("refuses a dangling settings link without writing anything or naming its target", async (ctx) => {
    const sandbox = await createSandbox();
    const missingTarget = path.join(sandbox.dotfiles, "moved-away.json");
    if (!(await tryLink(missingTarget, sandbox.claudeSettings))) return ctx.skip();

    const result = runCli(sandbox, ["keep", "--yes", "--raise-retention"]);

    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("symbolic link whose target is missing");
    expect(result.stderr).not.toContain(PRIVATE_FOLDER);
    await expectLinkTo(sandbox.claudeSettings, missingTarget);
    expect(existsSync(missingTarget)).toBe(false);
    expect(existsSync(sandbox.agentyearHome)).toBe(false);
  });

  it("refuses a settings link to a folder", async (ctx) => {
    const sandbox = await createSandbox();
    const folder = path.join(sandbox.dotfiles, "settings-folder");
    await mkdir(folder);
    if (!(await tryLink(folder, sandbox.claudeSettings, "junction"))) return ctx.skip();

    const result = runCli(sandbox, ["keep", "--yes", "--raise-retention"]);

    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("symbolic link to something other than a regular file");
    expect(existsSync(sandbox.agentyearHome)).toBe(false);
  });

  it("refuses a settings link that loops", async (ctx) => {
    const sandbox = await createSandbox();
    const other = path.join(sandbox.dotfiles, "loop.json");
    if (!(await tryLink(other, sandbox.claudeSettings))) return ctx.skip();
    await symlink(sandbox.claudeSettings, other);

    const result = runCli(sandbox, ["keep", "--yes", "--raise-retention"]);

    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain(`Refusing to edit`);
    if (!IS_WINDOWS) expect(result.stderr).toContain("symbolic link that loops");
    expect(existsSync(sandbox.agentyearHome)).toBe(false);
  });

  it.skipIf(IS_WINDOWS || IS_ROOT)(
    "refuses a link into a read-only folder before writing anything, naming only the configured path",
    async () => {
      const sandbox = await createSandbox();
      const readOnly = path.join(sandbox.dotfiles, "store");
      await mkdir(readOnly);
      const target = path.join(readOnly, "settings.json");
      await linkSettings(sandbox.claudeSettings, target, { cleanupPeriodDays: 30 });
      await chmod(readOnly, 0o555);
      try {
        const result = runCli(sandbox, ["keep", "--yes", "--raise-retention"]);
        expect(result.status).not.toBe(0);
        expect(result.stderr).toContain("apply the change to the file it manages by hand");
        expect(result.stderr).not.toContain(PRIVATE_FOLDER);
        expect(await readJson(target)).toEqual({ cleanupPeriodDays: 30 });
        expect(existsSync(sandbox.agentyearHome)).toBe(false);

        expect(await keepErrorMessage(sandbox)).not.toContain(PRIVATE_FOLDER);
        expect(existsSync(path.join(sandbox.agentyearHome, "config.json"))).toBe(false);
      } finally {
        await chmod(readOnly, 0o755);
      }
    },
  );

  it.skipIf(IS_WINDOWS || IS_ROOT)(
    "names only the configured path when the linked target cannot be read",
    async () => {
      const sandbox = await createSandbox();
      const target = path.join(sandbox.dotfiles, "claude-settings.json");
      await linkSettings(sandbox.claudeSettings, target, { cleanupPeriodDays: 30 });
      await chmod(target, 0o000);

      const message = await keepErrorMessage(sandbox);

      expect(message).toContain(sandbox.claudeSettings);
      expect(message).not.toContain(PRIVATE_FOLDER);
      expect(runCli(sandbox, ["keep", "--yes", "--raise-retention"]).stderr).not.toContain(PRIVATE_FOLDER);
    },
  );

  it("leaves both files and the backups alone when the link is repointed before uninstall", async (ctx) => {
    const sandbox = await createSandbox();
    const original = path.join(sandbox.dotfiles, "claude-settings.json");
    if (!(await linkSettings(sandbox.claudeSettings, original, { cleanupPeriodDays: 30 }))) {
      return ctx.skip();
    }
    expect(runCli(sandbox, ["keep", "--yes", "--raise-retention"]).status).toBe(0);
    const kept = await readFile(original, "utf8");

    const replacement = path.join(sandbox.dotfiles, "other-settings.json");
    await writeJson(replacement, { cleanupPeriodDays: 365, theme: "dark" });
    const replacementText = await readFile(replacement, "utf8");
    await unlink(sandbox.claudeSettings);
    await symlink(replacement, sandbox.claudeSettings);

    const result = runCli(sandbox, ["keep", "--uninstall"]);

    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("Fix or remove the link, then rerun `agentyear keep --uninstall`");
    expect(result.stderr).not.toContain(PRIVATE_FOLDER);
    expect(await readFile(replacement, "utf8")).toBe(replacementText);
    expect(await readFile(original, "utf8")).toBe(kept);
    expect(await readBackupKeys(sandbox)).toEqual(["claude:cleanupPeriodDays"]);
    const config = await readJson(path.join(sandbox.agentyearHome, "config.json"));
    expect(config["claudeHooks"]).toHaveLength(1);
  });

  it("leaves a hook-only install alone when the link is repointed before uninstall", async (ctx) => {
    const sandbox = await createSandbox();
    const original = path.join(sandbox.dotfiles, "claude-settings.json");
    if (!(await linkSettings(sandbox.claudeSettings, original, { cleanupPeriodDays: 400 }))) {
      return ctx.skip();
    }
    expect(runCli(sandbox, ["keep", "--yes", "--raise-retention"]).status).toBe(0);
    const kept = await readFile(original, "utf8");
    expect(await readBackupKeys(sandbox)).not.toContain("claude:cleanupPeriodDays");

    const replacement = path.join(sandbox.dotfiles, "other-settings.json");
    await copyFile(original, replacement);
    const replacementText = await readFile(replacement, "utf8");
    await unlink(sandbox.claudeSettings);
    await symlink(replacement, sandbox.claudeSettings);

    const result = runCli(sandbox, ["keep", "--uninstall"]);

    expect(result.status).not.toBe(0);
    expect(result.stderr).not.toContain(PRIVATE_FOLDER);
    expect(await readFile(original, "utf8")).toBe(kept);
    expect(await readFile(replacement, "utf8")).toBe(replacementText);
    const config = await readJson(path.join(sandbox.agentyearHome, "config.json"));
    expect(config["claudeHooks"]).toHaveLength(1);
  });

  it("leaves the replacement alone when a linked settings folder is repointed before uninstall", async (ctx) => {
    const sandbox = await createSandbox();
    const realDir = path.join(sandbox.dotfiles, "claude");
    await rename(sandbox.claudeDir, realDir);
    if (!(await tryLink(realDir, sandbox.claudeDir, "junction"))) return ctx.skip();
    await writeJson(sandbox.claudeSettings, { cleanupPeriodDays: 30 });
    expect(runCli(sandbox, ["keep", "--yes", "--raise-retention"]).status).toBe(0);

    const otherDir = path.join(sandbox.dotfiles, "claude-other");
    await mkdir(otherDir);
    await writeJson(path.join(otherDir, "settings.json"), { cleanupPeriodDays: 365, theme: "dark" });
    const replacementText = await readFile(path.join(otherDir, "settings.json"), "utf8");
    await unlink(sandbox.claudeDir);
    await symlink(otherDir, sandbox.claudeDir, "junction");

    const result = runCli(sandbox, ["keep", "--uninstall"]);

    expect(result.status).not.toBe(0);
    expect(result.stderr).not.toContain(PRIVATE_FOLDER);
    expect(await readFile(path.join(otherDir, "settings.json"), "utf8")).toBe(replacementText);
    expect(await readBackupKeys(sandbox)).toEqual(["claude:cleanupPeriodDays"]);
  });

  it("refuses to edit a repointed link on rerun before the prompt and keeps the first backup", async (ctx) => {
    const sandbox = await createSandbox();
    const first = path.join(sandbox.dotfiles, "claude-settings.json");
    if (!(await linkSettings(sandbox.claudeSettings, first, { cleanupPeriodDays: 30 }))) {
      return ctx.skip();
    }
    expect(runCli(sandbox, ["keep", "--yes", "--raise-retention"]).status).toBe(0);
    const configPath = path.join(sandbox.agentyearHome, "config.json");
    const backups = (await readJson(configPath))["settingsBackups"];

    const second = path.join(sandbox.dotfiles, "other-settings.json");
    await writeJson(second, { cleanupPeriodDays: 60 });
    await unlink(sandbox.claudeSettings);
    await symlink(second, sandbox.claudeSettings);

    const prompted = runCli(sandbox, ["keep"]);
    expect(prompted.status).not.toBe(0);
    expect(prompted.stderr).toContain("Point the link back, or remove it");
    expect(prompted.stderr).not.toContain("Not applied");
    expect(prompted.stderr).not.toContain(PRIVATE_FOLDER);

    expect(runCli(sandbox, ["keep", "--yes", "--raise-retention"]).status).not.toBe(0);
    expect(await readJson(second)).toEqual({ cleanupPeriodDays: 60 });
    expect((await readJson(configPath))["settingsBackups"]).toEqual(backups);
  });

  it("restores the other files when one settings link dangles at uninstall", async (ctx) => {
    const sandbox = await createSandbox();
    const claudeTarget = path.join(sandbox.dotfiles, "claude-settings.json");
    if (!(await linkSettings(sandbox.claudeSettings, claudeTarget, { cleanupPeriodDays: 30 }))) {
      return ctx.skip();
    }
    await writeJson(sandbox.t3Settings, { usageHistoryRetentionDays: 92 });
    expect(runCli(sandbox, ["keep", "--yes", "--raise-retention"]).status).toBe(0);
    await rm(claudeTarget);

    const result = runCli(sandbox, ["keep", "--uninstall"]);

    expect(result.status).not.toBe(0);
    expect(result.stderr).not.toContain(PRIVATE_FOLDER);
    expect(await readJson(sandbox.t3Settings)).toEqual({ usageHistoryRetentionDays: 92 });
    expect(await readBackupKeys(sandbox)).toEqual(["claude:cleanupPeriodDays"]);
  });

  it("keeps the backups when the linked settings folder dangles at uninstall", async (ctx) => {
    const sandbox = await createSandbox();
    const realDir = path.join(sandbox.dotfiles, "claude");
    await rename(sandbox.claudeDir, realDir);
    if (!(await tryLink(realDir, sandbox.claudeDir, "junction"))) return ctx.skip();
    await writeJson(sandbox.claudeSettings, { cleanupPeriodDays: 30 });
    expect(runCli(sandbox, ["keep", "--yes", "--raise-retention"]).status).toBe(0);
    await rm(realDir, { recursive: true });

    const result = runCli(sandbox, ["keep", "--uninstall"]);

    expect(result.status).not.toBe(0);
    expect(await readBackupKeys(sandbox)).toEqual(["claude:cleanupPeriodDays"]);
  });
});
