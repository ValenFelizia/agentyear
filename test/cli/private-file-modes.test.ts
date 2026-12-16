import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, statSync } from "node:fs";
import {
  chmod,
  chown,
  copyFile,
  mkdir,
  mkdtemp,
  readdir,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

const BUILT_CLI = fileURLToPath(new URL("../../dist/cli.js", import.meta.url));
const FIXTURES_DIR = fileURLToPath(new URL("../fixtures", import.meta.url));

const tempDirs: string[] = [];

afterEach(async () => {
  for (const dir of tempDirs.splice(0)) {
    await rm(dir, { recursive: true, force: true });
  }
});

interface Sandbox {
  readonly env: NodeJS.ProcessEnv;
  readonly claudeDir: string;
  readonly t3Userdata: string;
  readonly agentyearHome: string;
}

async function createSandbox(): Promise<Sandbox> {
  const root = await mkdtemp(path.join(os.tmpdir(), "agentyear-modes-"));
  tempDirs.push(root);
  const claudeDir = path.join(root, "claude");
  const t3Home = path.join(root, "t3");
  const t3Userdata = path.join(t3Home, "userdata");
  const agentyearHome = path.join(root, "agentyear-home");
  const projectDir = path.join(claudeDir, "projects", "alpha-workspace");
  await mkdir(projectDir, { recursive: true });
  await mkdir(t3Userdata, { recursive: true });
  await copyFile(
    path.join(FIXTURES_DIR, "claude", "projects", "alpha-workspace", "claude-session-streaming.jsonl"),
    path.join(projectDir, "claude-session-streaming.jsonl"),
  );
  return {
    claudeDir,
    t3Userdata,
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

// The umask is process-wide and vitest runs files in workers, so the CLI gets it from a shell.
function runCliUnderUmask022(sandbox: Sandbox, args: readonly string[]): void {
  const result = spawnSync(
    "/bin/sh",
    ["-c", 'umask 022 && exec "$0" "$@"', process.execPath, BUILT_CLI, ...args],
    { encoding: "utf8", env: sandbox.env },
  );
  expect(result.status, result.stderr).toBe(0);
}

async function fileMode(filePath: string): Promise<string> {
  return ((await stat(filePath)).mode & 0o777).toString(8);
}

/** Every entry under `dir` that a group or other account can access, as "relative/path mode". */
async function entriesOpenToOthers(dir: string): Promise<{ count: number; open: string[] }> {
  const open: string[] = [];
  let count = 0;
  const walk = async (current: string): Promise<void> => {
    count += 1;
    const mode = (await stat(current)).mode;
    if ((mode & 0o077) !== 0) {
      open.push(`${path.relative(dir, current) || "."} ${(mode & 0o777).toString(8)}`);
    }
    if ((await stat(current)).isDirectory()) {
      for (const name of await readdir(current)) {
        await walk(path.join(current, name));
      }
    }
  };
  await walk(dir);
  return { count, open };
}

/**
 * A group the user belongs to that new files in the temp dir would not get, so
 * keeping it proves the rewrite restored it. Null when the user has only one.
 */
function secondaryGroup(): number | null {
  if (process.platform === "win32") {
    return null;
  }
  const tmpGid = statSync(os.tmpdir()).gid;
  const groups = execFileSync("id", ["-G"], { encoding: "utf8" }).trim().split(/\s+/).map(Number);
  return groups.find((gid) => gid !== process.getegid?.() && gid !== tmpGid) ?? null;
}

/**
 * A group the user is not in, which only root can give their file, so keep
 * cannot restore it. Null without passwordless sudo (CI runners have it).
 */
function foreignGroup(): number | null {
  if (process.platform === "win32" || spawnSync("sudo", ["-n", "true"]).status !== 0) {
    return null;
  }
  const groups = execFileSync("id", ["-G"], { encoding: "utf8" }).trim().split(/\s+/).map(Number);
  return [0, 1, 2, 3].find((gid) => !groups.includes(gid)) ?? null;
}

describe.skipIf(process.platform === "win32" || !existsSync(BUILT_CLI))(
  "private file modes (POSIX permission bits; Windows ignores them)",
  () => {
    it("keeps owner-only settings owner-only through keep and keep --uninstall under umask 022", async () => {
      const sandbox = await createSandbox();
      const claudeSettings = path.join(sandbox.claudeDir, "settings.json");
      const t3Settings = path.join(sandbox.t3Userdata, "settings.json");
      await writeFile(
        claudeSettings,
        `${JSON.stringify({ cleanupPeriodDays: 30, env: { SYNTHETIC_TOKEN: "not-a-secret" } }, null, 2)}\n`,
      );
      await writeFile(t3Settings, `${JSON.stringify({ usageHistoryRetentionDays: 92 }, null, 2)}\n`);
      await chmod(claudeSettings, 0o600);
      await chmod(t3Settings, 0o600);

      runCliUnderUmask022(sandbox, ["keep", "--yes", "--raise-retention"]);
      expect(await fileMode(claudeSettings)).toBe("600");
      expect(await fileMode(t3Settings)).toBe("600");

      runCliUnderUmask022(sandbox, ["keep", "--uninstall"]);
      expect(await fileMode(claudeSettings)).toBe("600");
      expect(await fileMode(t3Settings)).toBe("600");
    });

    it("keeps a group-readable settings file group-readable", async () => {
      const sandbox = await createSandbox();
      const claudeSettings = path.join(sandbox.claudeDir, "settings.json");
      await writeFile(claudeSettings, `${JSON.stringify({ cleanupPeriodDays: 30 }, null, 2)}\n`);
      await chmod(claudeSettings, 0o640);

      runCliUnderUmask022(sandbox, ["keep", "--yes", "--raise-retention"]);
      expect(await fileMode(claudeSettings)).toBe("640");
    });

    it("keeps a group-writable settings file 0660 although the umask is 022", async () => {
      const sandbox = await createSandbox();
      const claudeSettings = path.join(sandbox.claudeDir, "settings.json");
      await writeFile(claudeSettings, `${JSON.stringify({ cleanupPeriodDays: 30 }, null, 2)}\n`);
      await chmod(claudeSettings, 0o660);

      runCliUnderUmask022(sandbox, ["keep", "--yes", "--raise-retention"]);
      expect(await fileMode(claudeSettings)).toBe("660");
    });

    it.skipIf(secondaryGroup() === null)(
      "keeps the group of a group-readable settings file",
      async () => {
        const sandbox = await createSandbox();
        const claudeSettings = path.join(sandbox.claudeDir, "settings.json");
        await writeFile(claudeSettings, `${JSON.stringify({ cleanupPeriodDays: 30 }, null, 2)}\n`);
        const gid = secondaryGroup() as number;
        await chown(claudeSettings, -1, gid);
        await chmod(claudeSettings, 0o640);

        runCliUnderUmask022(sandbox, ["keep", "--yes", "--raise-retention"]);
        const after = await stat(claudeSettings);
        expect(after.gid).toBe(gid);
        expect((after.mode & 0o777).toString(8)).toBe("640");
      },
    );

    it.skipIf(foreignGroup() === null)(
      "makes settings owner-only when their group cannot be kept",
      async () => {
        const sandbox = await createSandbox();
        const claudeSettings = path.join(sandbox.claudeDir, "settings.json");
        await writeFile(claudeSettings, `${JSON.stringify({ cleanupPeriodDays: 30 }, null, 2)}\n`);
        // Readable by others but not by the group: once keep cannot restore
        // that group, its members must not read the file through "other".
        execFileSync("sudo", ["-n", "chgrp", String(foreignGroup()), claudeSettings]);
        await chmod(claudeSettings, 0o604);

        runCliUnderUmask022(sandbox, ["keep", "--yes", "--raise-retention"]);
        expect(await fileMode(claudeSettings)).toBe("600");
      },
    );

    it("tightens an existing group-readable agentyear config to owner-only", async () => {
      const sandbox = await createSandbox();
      const configPath = path.join(sandbox.agentyearHome, "config.json");
      await mkdir(sandbox.agentyearHome, { recursive: true });
      await writeFile(configPath, "{}\n");
      await chmod(configPath, 0o644);

      runCliUnderUmask022(sandbox, ["keep", "--yes", "--raise-retention"]);
      expect(await fileMode(configPath)).toBe("600");
    });

    it("creates new Claude settings and a fresh agentyear home owner-only on keep", async () => {
      const sandbox = await createSandbox();

      runCliUnderUmask022(sandbox, ["keep", "--yes", "--raise-retention"]);

      expect(await fileMode(path.join(sandbox.claudeDir, "settings.json"))).toBe("600");
      const home = await entriesOpenToOthers(sandbox.agentyearHome);
      expect(home.count).toBeGreaterThan(4);
      expect(home.open).toEqual([]);
    });

    it("creates a fresh agentyear home owner-only on snapshot", async () => {
      const sandbox = await createSandbox();

      runCliUnderUmask022(sandbox, ["snapshot"]);

      const home = await entriesOpenToOthers(sandbox.agentyearHome);
      expect(home.count).toBeGreaterThan(4);
      expect(home.open).toEqual([]);
    });
  },
);
