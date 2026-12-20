import { spawn, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readdir, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import type { RecapReport } from "../../src/domain/types.js";

const BUILT_CLI = fileURLToPath(new URL("../../dist/cli.js", import.meta.url));

const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(
    tempDirs.splice(0).map((dir) =>
      rm(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }),
    ),
  );
});

async function createEmptyEnvironment() {
  const root = await mkdtemp(path.join(os.tmpdir(), "agentyear-demo-cli-"));
  tempDirs.push(root);
  const home = path.join(root, "home");
  const temp = path.join(root, "tmp");
  const emptyBin = path.join(root, "empty-bin");
  await mkdir(home);
  await mkdir(temp);
  await mkdir(emptyBin);
  const env: NodeJS.ProcessEnv = {
    PATH: emptyBin,
    ...(process.env["SystemRoot"] ? { SystemRoot: process.env["SystemRoot"] } : {}),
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
    NO_COLOR: "1",
    BROWSER: "none",
  };
  return { root, home, temp, emptyBin, env };
}

function runCli(args: readonly string[], env: NodeJS.ProcessEnv, home: string) {
  return spawnSync(process.execPath, [BUILT_CLI, ...args], {
    env,
    cwd: home,
    encoding: "utf8",
    timeout: 30_000,
  });
}

describe.skipIf(!existsSync(BUILT_CLI))("agentyear --demo E2E", () => {
  it("runs --demo --no-open and --demo --json on a real empty HOME without touching disk", async () => {
    const { home, env } = await createEmptyEnvironment();
    expect(await readdir(home)).toEqual([]);

    const summary = runCli(["--demo", "--no-open"], env, home);
    expect(summary.status, summary.stderr).toBe(0);
    expect(summary.stderr).toBe("");
    expect(summary.stdout).toContain("Demo data");
    expect(summary.stdout).toContain("agentyear 2026");
    expect(summary.stdout).toContain("Output tokens");
    expect(summary.stdout).not.toContain("Studio running");
    expect(await readdir(home)).toEqual([]);

    const json = runCli(["--demo", "--json"], env, home);
    expect(json.status, json.stderr).toBe(0);
    expect(json.stderr).toBe("");
    const report = JSON.parse(json.stdout) as RecapReport;
    expect(report.demo).toBe(true);
    expect(report.year).toBe(2026);
    expect(report.sessionCount).toBeGreaterThan(0);
    expect(report.totalTokens).toBeGreaterThan(0);
    expect(json.stdout).not.toContain(home);
    expect(await readdir(home)).toEqual([]);
  });

  it("composes --demo with --year, --hide-private-names, and --guess", async () => {
    const { home, env } = await createEmptyEnvironment();

    const otherYear = runCli(["--demo", "--json", "--year", "2025"], env, home);
    expect(otherYear.status, otherYear.stderr).toBe(0);
    const report = JSON.parse(otherYear.stdout) as RecapReport;
    expect(report.demo).toBe(true);
    expect(report.year).toBe(2025);
    expect(report.sessionCount).toBeGreaterThan(0);

    const hidden = runCli(
      ["--demo", "--no-open", "--hide-private-names", "--guess", "night,opus,claude"],
      env,
      home,
    );
    expect(hidden.status, hidden.stderr).toBe(0);
    expect(hidden.stderr).toBe("");
    expect(hidden.stdout).toContain("Demo data");
    expect(hidden.stdout).toContain("agentyear 2026");
    expect(await readdir(home)).toEqual([]);
  });

  it.each(["keep", "snapshot", "quota", "collect", "render"])(
    "rejects `%s --demo` with a clear message and exit code 2",
    async (command) => {
      const { home, env } = await createEmptyEnvironment();
      const result = runCli([command, "--demo"], env, home);
      expect(result.status, result.stderr).toBe(2);
      expect(result.stdout).toBe("");
      expect(result.stderr).toContain("--demo");
      expect(result.stderr).toContain(command);
      expect(await readdir(home)).toEqual([]);
    },
  );

  it("serves the demo report and demo marker from Studio without plans.json", async () => {
    const { home, env } = await createEmptyEnvironment();
    const child = spawn(process.execPath, [BUILT_CLI, "--demo", "--guess", "night,opus,claude"], {
      env,
      cwd: home,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk: string) => {
      stderr += chunk;
    });

    const exitResult = await new Promise<{
      readonly code: number | null;
      readonly timedOut: boolean;
    }>((resolve) => {
      let settled = false;
      const finish = (result: { readonly code: number | null; readonly timedOut: boolean }) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(result);
      };
      const timer = setTimeout(() => {
        child.kill();
        finish({ code: null, timedOut: true });
      }, 10_000);
      child.once("close", (code) => finish({ code, timedOut: false }));
    });

    const urlMatch =
      /Studio running at (http:\/\/127\.0\.0\.1:\d+\/\?token=[A-Za-z0-9_-]{43}) /.exec(stdout);
    const pidMatch = /\bPID\s+(\d+)\b/.exec(stdout);
    const studioPid =
      pidMatch?.[1] !== undefined ? Number.parseInt(pidMatch[1], 10) : null;

    try {
      expect(exitResult.timedOut, "non-TTY --demo CLI should exit promptly").toBe(false);
      expect(exitResult.code, stderr).toBe(0);
      expect(stderr).toBe("");
      expect(stdout).toContain("Demo data");
      expect(urlMatch).not.toBeNull();
      expect(studioPid).not.toBeNull();

      const studioUrl = urlMatch![1]!;
      const launch = await fetch(studioUrl, { redirect: "manual" });
      expect(launch.status).toBe(303);
      const cookie = (launch.headers.get("set-cookie") ?? "").split(";")[0]!;
      const origin = new URL(studioUrl).origin;
      const [htmlRes, apiRes] = await Promise.all([
        fetch(`${origin}/`, { headers: { Cookie: cookie } }),
        fetch(`${origin}/api/recap.json`, { headers: { Cookie: cookie } }),
      ]);
      expect(htmlRes.status).toBe(200);
      const html = await htmlRes.text();
      expect(html).toContain('id="demo-badge"');
      expect(html).toContain('id="wrapped-demo-badge"');
      expect(html).toContain(">Demo data<");

      expect(apiRes.status).toBe(200);
      const payload = (await apiRes.json()) as RecapReport & {
        readonly studioQuiz?: {
          readonly guess: { readonly time: string; readonly model: string; readonly agent: string };
          readonly questions: readonly unknown[];
        };
        readonly studioPlans?: { readonly editable: boolean; readonly saved: boolean };
      };
      expect(payload.demo).toBe(true);
      expect(payload.year).toBe(2026);
      expect(payload.sessionCount).toBeGreaterThan(0);
      expect(payload.studioQuiz?.guess).toEqual({ time: "night", model: "opus", agent: "claude" });
      expect(payload.studioQuiz?.questions.length).toBeGreaterThanOrEqual(3);
      expect(payload.studioPlans).toMatchObject({ editable: false, saved: false });
      expect(existsSync(path.join(home, ".agentyear", "plans.json"))).toBe(false);
      expect(existsSync(path.join(home, ".agentyear", "ledger"))).toBe(false);
      expect(existsSync(path.join(home, ".claude.json"))).toBe(false);
    } finally {
      if (studioPid !== null && Number.isSafeInteger(studioPid) && studioPid > 0) {
        try {
          process.kill(studioPid);
        } catch {
          // Detached studio process may have already exited.
        }
      }
    }
  }, 15_000);
});
