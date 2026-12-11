import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { cp, lstat, mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";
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

function writeOpenCodeWalDb(dbPath: string): void {
  const db = new DatabaseSync(dbPath);
  try {
    const at = Date.UTC(2026, 5, 1, 12);
    db.exec(`
      PRAGMA journal_mode = WAL;
      CREATE TABLE session (id TEXT PRIMARY KEY, directory TEXT, time_created INTEGER, time_updated INTEGER);
      CREATE TABLE message (id TEXT PRIMARY KEY, session_id TEXT NOT NULL, time_created INTEGER, time_updated INTEGER, data TEXT NOT NULL);
    `);
    db.prepare("INSERT INTO session VALUES (?, ?, ?, ?)").run("ses_ro", "/workspace/ro", at, at);
    db.prepare("INSERT INTO message VALUES (?, ?, ?, ?, ?)").run(
      "msg_ro",
      "ses_ro",
      at,
      at,
      JSON.stringify({
        role: "assistant",
        modelID: "gpt-5",
        time: { created: at },
        tokens: { input: 10, output: 20, reasoning: 0, cache: { read: 0, write: 0 } },
      }),
    );
  } finally {
    db.close();
  }
}

it.skipIf(!existsSync(BUILT_CLI)).each([
  { flag: "--no-open", prints: "Output tokens" },
  { flag: "--json", prints: '"sessionCount"' },
])(
  "$flag prints the recap and leaves every file as it was, apart from OpenCode's SQLite side files",
  async ({ flag, prints }) => {
    root = await mkdtemp(path.join(os.tmpdir(), "agentyear-read-only-"));
    const home = path.join(root, "home");
    const temp = path.join(root, "tmp");
    const agentData = path.join(root, "agent-data");
    const t3Home = path.join(agentData, "t3");
    const openCodeDir = path.join(agentData, "opencode");
    await mkdir(home);
    await mkdir(temp);
    await mkdir(openCodeDir, { recursive: true });
    await cp(path.join(FIXTURES, "plans", "claude"), path.join(agentData, "claude"), { recursive: true });
    await cp(path.join(FIXTURES, "codex"), path.join(agentData, "codex"), { recursive: true });
    await cp(path.join(FIXTURES, "antigravity"), path.join(agentData, "antigravity"), { recursive: true });
    await cp(path.join(FIXTURES, "t3-cache"), t3Home, { recursive: true });
    await cp(path.join(FIXTURES, "t3-cursor-account"), t3Home, { recursive: true });
    writeOpenCodeWalDb(path.join(openCodeDir, "opencode.db"));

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
      OPENCODE_DATA_DIR: openCodeDir,
      T3_HOME: t3Home,
      NO_COLOR: "1",
    };
    const run = (args: string[]) =>
      spawnSync(process.execPath, [BUILT_CLI, ...args], { env, cwd: home, encoding: "utf8", timeout: 60_000 });

    const seeded = run(["snapshot", "--quiet"]);
    expect(seeded.status, seeded.stderr).toBe(0);
    await writeFile(path.join(home, ".agentyear", "plans.json"), '{"version":1,"plans":[]}\n', "utf8");
    // The seeding run opened the database too, so drop its side files to observe this run's.
    await rm(path.join(openCodeDir, "opencode.db-wal"), { force: true });
    await rm(path.join(openCodeDir, "opencode.db-shm"), { force: true });

    const before = await snapshotTree(root);
    const result = run([flag, "--year", "2026"]);

    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain(prints);
    expect(result.stdout).not.toContain("Studio running");
    const after = await snapshotTree(root);
    const sideFiles = [path.join("agent-data", "opencode", "opencode.db-shm"), path.join("agent-data", "opencode", "opencode.db-wal")];
    for (const file of sideFiles) after.delete(file);
    expect(after).toEqual(before);
  },
);
