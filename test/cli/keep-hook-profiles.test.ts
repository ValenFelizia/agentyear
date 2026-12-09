import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rename, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

const BUILT_CLI = fileURLToPath(new URL("../../dist/cli.js", import.meta.url));
const IS_WINDOWS = process.platform === "win32";
/** Appears only in link targets, never in a configured path. */
const PRIVATE_FOLDER = "private-dotfiles-k4p9";
const USER_HOOK = { hooks: [{ type: "command", command: "other-tool flush --quiet" }] };

const tempDirs: string[] = [];

afterEach(async () => {
  for (const dir of tempDirs.splice(0)) {
    await rm(dir, { recursive: true, force: true });
  }
});

interface Profile {
  readonly dir: string;
  readonly settings: string;
}

async function createSandbox() {
  const root = await mkdtemp(path.join(os.tmpdir(), "agentyear-profiles-"));
  tempDirs.push(root);
  const agentyearHome = path.join(root, "agentyear-home");
  const dotfiles = path.join(root, PRIVATE_FOLDER);
  await mkdir(dotfiles, { recursive: true });
  const profile = async (name: string): Promise<Profile> => {
    const dir = path.join(root, name);
    await mkdir(dir, { recursive: true });
    return { dir, settings: path.join(dir, "settings.json") };
  };
  const inherited = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^npm_/i.test(key)));
  const run = (claude: Profile, args: readonly string[]) =>
    spawnSync(process.execPath, [BUILT_CLI, ...args], {
      encoding: "utf8",
      env: {
        ...inherited,
        HOME: root,
        USERPROFILE: root,
        AGENTYEAR_HOME: agentyearHome,
        CLAUDE_CONFIG_DIR: claude.dir,
        T3_HOME: path.join(root, "missing-t3"),
        CODEX_HOME: path.join(root, "missing-codex"),
        OPENCODE_DATA_DIR: path.join(root, "missing-opencode"),
        ANTIGRAVITY_DATA_DIR: path.join(root, "missing-antigravity"),
      },
    });
  const configPath = path.join(agentyearHome, "config.json");
  return {
    dotfiles,
    configPath,
    profileA: await profile("claude-personal"),
    profileB: await profile("claude-work"),
    run,
    readConfig: async () => readJson(configPath),
  };
}

async function writeJson(filePath: string, content: object): Promise<void> {
  await writeFile(filePath, `${JSON.stringify(content, null, 2)}\n`);
}

async function readJson(filePath: string): Promise<Record<string, unknown>> {
  return JSON.parse(await readFile(filePath, "utf8")) as Record<string, unknown>;
}

async function tryLink(target: string, linkPath: string): Promise<boolean> {
  try {
    await symlink(target, linkPath);
    return true;
  } catch (error) {
    if (IS_WINDOWS && (error as NodeJS.ErrnoException).code === "EPERM") {
      return false;
    }
    throw error;
  }
}

const USER_SETTINGS = { cleanupPeriodDays: 30, hooks: { SessionEnd: [USER_HOOK] } };

describe.skipIf(!existsSync(BUILT_CLI))("keep --hook across Claude profiles", () => {
  it("uninstall removes the hook from every profile it was installed in", async () => {
    const sandbox = await createSandbox();
    await writeJson(sandbox.profileA.settings, USER_SETTINGS);
    await writeJson(sandbox.profileB.settings, USER_SETTINGS);

    expect(sandbox.run(sandbox.profileA, ["keep", "--yes", "--hook"]).status).toBe(0);
    expect(sandbox.run(sandbox.profileB, ["keep", "--yes", "--hook"]).status).toBe(0);
    for (const profile of [sandbox.profileA, sandbox.profileB]) {
      expect(JSON.stringify(await readJson(profile.settings))).toContain("snapshot");
    }

    const uninstall = sandbox.run(sandbox.profileB, ["keep", "--uninstall"]);

    expect(uninstall.stderr).toBe("");
    expect(uninstall.status).toBe(0);
    expect(await readJson(sandbox.profileA.settings)).toEqual(USER_SETTINGS);
    expect(await readJson(sandbox.profileB.settings)).toEqual(USER_SETTINGS);
    const config = await sandbox.readConfig();
    expect(config["claudeHooks"]).toEqual([]);
    expect(config["settingsBackups"]).toEqual([]);
  });

  it("keeps the record for a profile whose settings link dangles and cleans the others", async (ctx) => {
    const sandbox = await createSandbox();
    const linkedA = path.join(sandbox.dotfiles, "personal-settings.json");
    await writeJson(linkedA, USER_SETTINGS);
    if (!(await tryLink(linkedA, sandbox.profileA.settings))) {
      return ctx.skip();
    }
    await writeJson(sandbox.profileB.settings, USER_SETTINGS);
    expect(sandbox.run(sandbox.profileA, ["keep", "--yes", "--hook"]).status).toBe(0);
    expect(sandbox.run(sandbox.profileB, ["keep", "--yes", "--hook"]).status).toBe(0);
    const movedA = `${linkedA}.moved`;
    await rename(linkedA, movedA);

    const uninstall = sandbox.run(sandbox.profileB, ["keep", "--uninstall"]);

    expect(uninstall.status).not.toBe(0);
    expect(uninstall.stderr.match(/Left "<path>" untouched/g)).toHaveLength(1);
    expect(uninstall.stderr).not.toContain(PRIVATE_FOLDER);
    expect(await readJson(sandbox.profileB.settings)).toEqual(USER_SETTINGS);
    expect(JSON.stringify(await readJson(movedA))).toContain("snapshot");

    await rename(movedA, linkedA);
    const rerun = sandbox.run(sandbox.profileB, ["keep", "--uninstall"]);

    expect(rerun.stderr).toBe("");
    expect(rerun.status).toBe(0);
    expect(await readJson(linkedA)).toEqual(USER_SETTINGS);
    expect((await sandbox.readConfig())["claudeHooks"]).toEqual([]);
  });

  it("upgrades a single-record config and uninstalls both profiles", async () => {
    const sandbox = await createSandbox();
    await writeJson(sandbox.profileA.settings, USER_SETTINGS);
    await writeJson(sandbox.profileB.settings, USER_SETTINGS);
    expect(sandbox.run(sandbox.profileA, ["keep", "--yes", "--hook"]).status).toBe(0);
    const installedA = (await readJson(sandbox.profileA.settings)) as {
      hooks: { SessionEnd: { hooks: Record<string, unknown>[] }[] };
    };
    const { type: _type, timeout: _timeout, ...hook } = installedA.hooks.SessionEnd[1]!.hooks[0]!;
    const config = await sandbox.readConfig();
    await writeJson(sandbox.configPath, {
      schemaVersion: 1,
      updatedAtUtc: config["updatedAtUtc"],
      settingsBackups: config["settingsBackups"],
      claudeHookInstalled: true,
      claudeHookEvent: "SessionEnd",
      claudeHook: hook,
      claudeSettingsPath: sandbox.profileA.settings,
    });

    expect(sandbox.run(sandbox.profileB, ["keep", "--yes", "--hook"]).status).toBe(0);
    const uninstall = sandbox.run(sandbox.profileB, ["keep", "--uninstall"]);

    expect(uninstall.stderr).toBe("");
    expect(uninstall.status).toBe(0);
    expect(await readJson(sandbox.profileA.settings)).toEqual(USER_SETTINGS);
    expect(await readJson(sandbox.profileB.settings)).toEqual(USER_SETTINGS);
    expect((await sandbox.readConfig())["claudeHooks"]).toEqual([]);
  });
});
