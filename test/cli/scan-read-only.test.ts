import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { cp, lstat, mkdir, mkdtemp, readdir, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, expect, it } from "vitest";

const BUILT_CLI = fileURLToPath(new URL("../../dist/cli.js", import.meta.url));
const FIXTURES = fileURLToPath(new URL("../fixtures", import.meta.url));

let root: string | null = null;

afterEach(async () => {
  if (root !== null) await rm(root, { recursive: true, force: true });
  root = null;
});

async function snapshotTree(dir: string): Promise<Map<string, string>> {
  const entries = new Map<string, string>();
  async function walk(current: string): Promise<void> {
    for (const name of await readdir(current)) {
      const full = path.join(current, name);
      const info = await lstat(full);
      entries.set(path.relative(dir, full), info.isDirectory() ? "dir" : `${info.size}:${info.mtimeMs}`);
      if (info.isDirectory()) await walk(full);
    }
  }
  await walk(dir);
  return entries;
}

it.skipIf(!existsSync(BUILT_CLI)).each([
  { flag: "--no-open", prints: "Output tokens" },
  { flag: "--json", prints: '"sessionCount"' },
])(
  "$flag prints the recap without creating or changing any file",
  async ({ flag, prints }) => {
    root = await mkdtemp(path.join(os.tmpdir(), "agentyear-no-open-"));
    const home = path.join(root, "home");
    const temp = path.join(root, "tmp");
    const agentData = path.join(root, "agent-data");
    await mkdir(home);
    await mkdir(temp);
    await cp(FIXTURES, agentData, { recursive: true });

    // Every location agentyear or Node could write to resolves inside root.
    const env: NodeJS.ProcessEnv = {
      PATH: process.env["PATH"],
      SystemRoot: process.env["SystemRoot"],
      HOME: home,
      USERPROFILE: home,
      LOCALAPPDATA: path.join(home, "AppData", "Local"),
      APPDATA: path.join(home, "AppData", "Roaming"),
      XDG_STATE_HOME: path.join(home, ".local", "state"),
      XDG_DATA_HOME: path.join(home, ".local", "share"),
      XDG_CONFIG_HOME: path.join(home, ".config"),
      TMPDIR: temp,
      TMP: temp,
      TEMP: temp,
      CLAUDE_CONFIG_DIR: path.join(agentData, "claude"),
      CODEX_HOME: path.join(agentData, "codex"),
      ANTIGRAVITY_DATA_DIR: path.join(agentData, "antigravity"),
      T3_HOME: path.join(agentData, "t3-cache"),
      NO_COLOR: "1",
    };

    const before = await snapshotTree(root);
    const result = spawnSync(process.execPath, [BUILT_CLI, flag, "--year", "2026"], {
      env,
      cwd: home,
      encoding: "utf8",
      timeout: 60_000,
    });

    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain(prints);
    expect(result.stdout).not.toContain("Studio running");
    expect(await snapshotTree(root)).toEqual(before);
  },
);
