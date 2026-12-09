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
  rm,
  stat,
  symlink,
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
  const dotfiles = path.join(root, "dotfiles");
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

async function linkSettings(linkPath: string, target: string, content: object): Promise<void> {
  await writeFile(target, `${JSON.stringify(content, null, 2)}\n`);
  await chmod(target, 0o640);
  await symlink(target, linkPath);
}

async function expectLinkTo(linkPath: string, target: string): Promise<void> {
  expect((await lstat(linkPath)).isSymbolicLink()).toBe(true);
  expect(await readlink(linkPath)).toBe(target);
}

async function readJson(filePath: string): Promise<Record<string, unknown>> {
  return JSON.parse(await readFile(filePath, "utf8")) as Record<string, unknown>;
}

describe.skipIf(process.platform === "win32" || !existsSync(BUILT_CLI))(
  "symlinked settings (creating symlinks on Windows needs elevated privileges)",
  () => {
    it("edits the dotfiles target through keep and keep --uninstall and keeps both links", async () => {
      const sandbox = await createSandbox();
      const claudeTarget = path.join(sandbox.dotfiles, "claude-settings.json");
      const t3Target = path.join(sandbox.dotfiles, "t3-settings.json");
      await linkSettings(sandbox.claudeSettings, claudeTarget, {
        cleanupPeriodDays: 30,
        permissions: { deny: ["Bash(curl:*)"] },
      });
      await linkSettings(sandbox.t3Settings, t3Target, { usageHistoryRetentionDays: 92 });

      expect(runCli(sandbox, ["keep", "--yes", "--hook"]).status).toBe(0);
      await expectLinkTo(sandbox.claudeSettings, claudeTarget);
      await expectLinkTo(sandbox.t3Settings, t3Target);
      const claudeKept = await readJson(claudeTarget);
      expect(claudeKept["cleanupPeriodDays"]).not.toBe(30);
      expect(claudeKept["permissions"]).toEqual({ deny: ["Bash(curl:*)"] });
      expect(claudeKept["hooks"]).toBeDefined();
      expect((await readJson(t3Target))["usageHistoryRetentionDays"]).not.toBe(92);
      expect(((await stat(claudeTarget)).mode & 0o777).toString(8)).toBe("640");
      expect(((await stat(t3Target)).mode & 0o777).toString(8)).toBe("640");

      expect(runCli(sandbox, ["keep", "--uninstall"]).status).toBe(0);
      await expectLinkTo(sandbox.claudeSettings, claudeTarget);
      await expectLinkTo(sandbox.t3Settings, t3Target);
      expect(await readJson(claudeTarget)).toEqual({
        cleanupPeriodDays: 30,
        permissions: { deny: ["Bash(curl:*)"] },
      });
      expect(await readJson(t3Target)).toEqual({ usageHistoryRetentionDays: 92 });
      expect(((await stat(claudeTarget)).mode & 0o777).toString(8)).toBe("640");
    });

    it("refuses a dangling settings link without writing anything or naming its target", async () => {
      const sandbox = await createSandbox();
      const missingTarget = path.join(sandbox.dotfiles, "moved-away.json");
      await symlink(missingTarget, sandbox.claudeSettings);

      const result = runCli(sandbox, ["keep", "--yes"]);

      expect(result.status).not.toBe(0);
      expect(result.stderr).toContain("symbolic link whose target is missing");
      expect(result.stderr).not.toContain("moved-away");
      await expectLinkTo(sandbox.claudeSettings, missingTarget);
      expect(existsSync(missingTarget)).toBe(false);
      expect(existsSync(sandbox.agentyearHome)).toBe(false);
    });
  },
);
