import { spawn, spawnSync } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { request as httpRequest } from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { runCli, sanitizeWarning } from "../../src/cli.js";
import type { HookLauncher } from "../../src/ledger/keep.js";
import type { PeriodTokens, RecapReport } from "../../src/domain/types.js";

const PACKAGE_JSON_URL = new URL("../../package.json", import.meta.url);
const BUILT_CLI = fileURLToPath(new URL("../../dist/cli.js", import.meta.url));
const repoRoot = fileURLToPath(new URL("../..", import.meta.url));
const distCliPath = path.join(repoRoot, "dist", "cli.js");
// A synthetic global install, so in-process keep --hook never spawns npm.
const globalRoot = path.join(os.tmpdir(), `agentyear-cli-install-${process.pid}`, "lib", "node_modules");
const installedLauncher: HookLauncher = {
  runtimePath: process.execPath,
  platform: process.platform,
  version: "0.1.3",
  globalRoot: async () => globalRoot,
  cwd: repoRoot,
  tempDir: path.join(repoRoot, "no-temp-here"),
};

beforeAll(async () => {
  await mkdir(path.join(globalRoot, "agentyear", "dist"), { recursive: true });
  await writeFile(path.join(globalRoot, "agentyear", "dist", "cli.js"), "", "utf8");
});

afterAll(async () => {
  await rm(path.join(os.tmpdir(), `agentyear-cli-install-${process.pid}`), { recursive: true, force: true });
});

async function readPackageVersion(): Promise<string> {
  const pkg = JSON.parse(await readFile(PACKAGE_JSON_URL, "utf8")) as {
    readonly version: string;
  };
  return pkg.version;
}

const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(
    tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })),
  );
});

async function createFixtureIo(overrides?: {
  readonly now?: Date;
  readonly hostTimeZone?: string;
  readonly isTTY?: boolean;
  readonly openLaunchFile?: (url: string) => void;
  readonly keepAlive?: boolean;
}) {
  const emptyHome = await mkdtemp(path.join(os.tmpdir(), "agentyear-cli-"));
  tempDirs.push(emptyHome);

  const fixturesRoot = path.resolve("test/fixtures");
  let stdoutText = "";
  let stderrText = "";

  return {
    fixturesRoot,
    io: {
      env: {
        CLAUDE_CONFIG_DIR: path.join(fixturesRoot, "claude"),
        CODEX_HOME: path.join(fixturesRoot, "codex"),
        ANTIGRAVITY_DATA_DIR: path.join(fixturesRoot, "antigravity"),
        PI_CODING_AGENT_SESSION_DIR: path.join(fixturesRoot, "pi-empty-nonexistent"),
        T3_HOME: path.join(fixturesRoot, "t3-cache"),
      } satisfies NodeJS.ProcessEnv,
      homeDir: emptyHome,
      stdout: (text: string) => {
        stdoutText += text;
      },
      stderr: (text: string) => {
        stderrText += text;
      },
      isTTY: overrides?.isTTY ?? false,
      now: overrides?.now ?? new Date("2026-12-06T12:00:00Z"),
      hostTimeZone: overrides?.hostTimeZone ?? "UTC",
      openLaunchFile: overrides?.openLaunchFile,
      keepAlive: overrides?.keepAlive,
    },
    getStdout: () => stdoutText,
    getStderr: () => stderrText,
  };
}

// The fixtures deliberately contain corrupt lines, so warnings are expected,
// but they must never carry a raw filesystem path.
function expectOnlySanitizedWarnings(stderr: string, fixturesRoot: string): void {
  const lines = stderr.split("\n").filter((line) => line.length > 0);
  expect(lines.length).toBeGreaterThan(0);
  for (const line of lines) {
    expect(line.startsWith("agentyear: warning: ")).toBe(true);
    expect(line).not.toContain(fixturesRoot);
    expect(line).not.toContain(fixturesRoot.replaceAll("\\", "/"));
  }
}

describe("agentyear CLI E2E", () => {
  it("outputs a valid RecapReport JSON with real totals and zero raw paths for --json --year 2026", async () => {
    const ctx = await createFixtureIo();
    const exitCode = await runCli(["--json", "--year", "2026"], ctx.io);

    expect(exitCode).toBe(0);
    expect(ctx.getStderr()).toBe("");

    const rawOutput = ctx.getStdout();
    const report = JSON.parse(rawOutput) as RecapReport;

    expect(report.year).toBe(2026);
    expect(report.sessionCount).toBeGreaterThanOrEqual(4);
    expect(report.totalTokens).toBeGreaterThan(0);
    expect(report.totals.outputTokens).toBeGreaterThan(0);
    expect(report.providers.length).toBeGreaterThanOrEqual(3);

    const providerIds = new Set(report.providers.map((p) => p.provider));
    expect(providerIds.has("claude")).toBe(true);
    expect(providerIds.has("codex")).toBe(true);
    expect(providerIds.has("antigravity")).toBe(true);
    expect(report.topTools).toEqual([
      { name: "shell", calls: 5 },
      { name: "edit", calls: 3 },
      { name: "read", calls: 3 },
    ]);
    expect(report.personaScores.map((entry) => entry.id)).toEqual([
      "multi-agent-conductor",
      "night-owl",
      "early-bird",
      "relentless-shipper",
      "weekend-warrior",
      "marathoner",
      "sprinter",
      "pit-crew",
      "the-dispatcher",
      "the-encore",
      "loyalist",
    ]);
    for (const entry of report.personaScores) {
      expect(typeof entry.qualified).toBe("boolean");
      if (entry.value !== undefined) {
        expect(typeof entry.threshold).toBe("number");
        expect(typeof entry.full).toBe("number");
        expect(typeof entry.score).toBe("number");
      }
    }
    const serializedScores = JSON.stringify(report.personaScores);
    expect(serializedScores).not.toContain(ctx.fixturesRoot);
    expect(serializedScores).not.toContain(ctx.io.homeDir);
    expect(serializedScores).not.toContain("secret-repo");
    expect(serializedScores).not.toContain("alpha-workspace");

    // Privacy invariants: never leak raw filesystem paths, repo names, or raw hostname.
    expect(rawOutput).not.toContain(ctx.fixturesRoot);
    expect(rawOutput).not.toContain(ctx.io.homeDir);
    expect(rawOutput).not.toContain("secret-repo");
    expect(rawOutput).not.toContain("alpha-workspace");
    expect(rawOutput).not.toContain(os.hostname());
  });

  it("shows a loading line on a terminal while scanning and erases it before the summary", async () => {
    const ctx = await createFixtureIo({ isTTY: true });
    const exitCode = await runCli(["--no-open", "--year", "2026"], ctx.io);

    expect(exitCode).toBe(0);
    const stderr = ctx.getStderr();
    const shown = stderr.indexOf("Finding your sessions…");
    expect(shown).toBeGreaterThanOrEqual(0);
    expect(stderr.lastIndexOf("\r\u001b[2K")).toBeGreaterThan(shown);
    expect(ctx.getStdout()).not.toContain("Finding your sessions");
    expect(ctx.getStdout()).toContain("agentyear 2026");

    const piped = await createFixtureIo({ isTTY: true });
    await runCli(["--json", "--year", "2026"], piped.io);
    expect(piped.getStderr()).toBe("");
  });

  it("renders terminal summary with Output tokens, Est. API value, coverage, and keep CTA for --no-open --year 2026", async () => {
    const ctx = await createFixtureIo({ isTTY: false });
    const exitCode = await runCli(["--no-open", "--year", "2026"], ctx.io);

    expect(exitCode).toBe(0);
    expectOnlySanitizedWarnings(ctx.getStderr(), ctx.fixturesRoot);

    const output = ctx.getStdout();
    expect(output).not.toContain("\u001b[");
    expect(output).toContain("agentyear 2026");
    expect(output).toContain("Daily Builder");
    expect(output).toContain("3 active days and 5 sessions in 2026.");
    expect(output).toContain("Output tokens");
    expect(output).toContain("Processed:      114.8K   Uncached input 30.1K · Cache read 79.9K");
    expect(output).toContain("Cache write 1.1K · Output 3.8K (incl. 890 reasoning)");
    expect(output).not.toContain("113.3K");
    expect(output).toContain("Est. API value");
    expect(output).toMatch(/Top tools:\s+shell \(5\), edit \(3\), read \(3\)/);
    expect(output).toContain("Top model: gemini-4-neon (33.9%)");
    expect(output).toContain("Coverage (share of output tokens)");
    const coverageRows = output
      .split("Coverage (share of output tokens)")[1]!
      .split("\n")
      .flatMap((line) => {
        const row = /^  (\S+)\s+(\d+\.\d)%/.exec(line);
        return row ? [`${row[1]} ${row[2]}%`] : [];
      });
    expect(coverageRows).toEqual([
      "antigravity 33.9%",
      "codex 23.5%",
      "opencode 15.7%",
      "claude 13.8%",
      "pi 13.1%",
    ]);
    expect(output).toContain("npx agentyear keep");
    expect(output).not.toContain(ctx.fixturesRoot);
    expect(output).not.toContain("secret-repo");
  });

  it("defaults to previous calendar year when invoked in January without --year", async () => {
    const ctx = await createFixtureIo({
      now: new Date("2027-01-03T12:00:00Z"),
      hostTimeZone: "UTC",
    });
    const exitCode = await runCli(["--json"], ctx.io);

    expect(exitCode).toBe(0);
    expect(ctx.getStderr()).toBe("");

    const report = JSON.parse(ctx.getStdout()) as RecapReport;
    expect(report.year).toBe(2026);
    expect(report.sessionCount).toBeGreaterThanOrEqual(4);
  });

  it("buckets processed tokens into host-time-zone ISO weeks and calendar months in --json", async () => {
    const ctx = await createFixtureIo({ hostTimeZone: "America/New_York" });
    const claudeDir = path.join(ctx.io.homeDir, "claude");
    const projects = path.join(claudeDir, "projects", "fixture");
    await mkdir(projects, { recursive: true });
    const sessions = [
      ["new-year", "2026-01-01T17:00:00Z", 1],
      ["tuesday", "2026-06-30T17:00:00Z", 10],
      ["sunday-night", "2026-07-06T02:00:00Z", 100],
      ["monday", "2026-07-06T17:00:00Z", 1_000],
    ] as const;
    for (const [sessionId, timestamp, output] of sessions) {
      const line = JSON.stringify({
        type: "assistant",
        sessionId,
        timestamp,
        message: {
          id: `msg-${sessionId}`,
          model: "claude-sonnet-4-6",
          usage: { input_tokens: 0, output_tokens: output },
        },
      });
      await writeFile(path.join(projects, `${sessionId}.jsonl`), line);
    }

    const io = {
      ...ctx.io,
      env: { AGENTYEAR_HOME: path.join(ctx.io.homeDir, "agentyear"), CLAUDE_CONFIG_DIR: claudeDir },
    };
    expect(await runCli(["--json", "--year", "2026"], io)).toBe(0);
    const stdout = ctx.getStdout();
    expect(stdout).not.toContain(ctx.io.homeDir);
    expect(stdout).not.toContain(JSON.stringify(ctx.io.homeDir).slice(1, -1));
    const report = JSON.parse(stdout) as RecapReport;
    const week = (period: string) => report.byWeek.find((b) => b.period === period);
    const month = (period: string) => report.byMonth.find((b) => b.period === period);

    expect(report.byWeek).toHaveLength(53);
    expect(report.byWeek[0]).toEqual({
      period: "2026-W01",
      startDay: "2026-01-01",
      endDay: "2026-01-04",
      totalTokens: 1,
      providerTokens: { claude: 1 },
    });
    expect(week("2026-W27")).toEqual({
      period: "2026-W27",
      startDay: "2026-06-29",
      endDay: "2026-07-05",
      totalTokens: 110,
      providerTokens: { claude: 110 },
    });
    expect(week("2026-W28")).toMatchObject({ startDay: "2026-07-06", totalTokens: 1_000 });
    expect(report.byWeek.at(-1)).toMatchObject({
      period: "2026-W53",
      startDay: "2026-12-28",
      endDay: "2026-12-31",
    });

    expect(report.byMonth.map((b) => b.period)).toEqual(
      Array.from({ length: 12 }, (_, i) => `2026-${String(i + 1).padStart(2, "0")}`),
    );
    expect(month("2026-01")).toMatchObject({ startDay: "2026-01-01", endDay: "2026-01-31", totalTokens: 1 });
    expect(month("2026-06")).toMatchObject({ endDay: "2026-06-30", totalTokens: 10 });
    expect(month("2026-07")).toMatchObject({ totalTokens: 1_100, providerTokens: { claude: 1_100 } });
    for (const buckets of [report.byWeek, report.byMonth]) {
      expect(buckets.reduce((sum, b) => sum + b.totalTokens, 0)).toBe(report.totalTokens);
      for (const provider of report.providers) {
        expect(buckets.reduce((sum, b) => sum + (b.providerTokens[provider.provider] ?? 0), 0)).toBe(
          provider.totalTokens,
        );
      }
    }
  });

  it("flags periods before a partial agent's history starts with partialProviders in --json", async () => {
    const ctx = await createFixtureIo({ hostTimeZone: "America/New_York" });
    const claudeDir = path.join(ctx.io.homeDir, "claude");
    const projects = path.join(claudeDir, "projects", "fixture");
    await mkdir(projects, { recursive: true });
    const sessions = [
      ["first-kept", "2026-03-04T17:00:00Z"],
      ["later", "2026-06-10T17:00:00Z"],
    ] as const;
    for (const [sessionId, timestamp] of sessions) {
      const line = JSON.stringify({
        type: "assistant",
        sessionId,
        timestamp,
        message: {
          id: `msg-${sessionId}`,
          model: "claude-sonnet-4-6",
          usage: { input_tokens: 0, output_tokens: 10 },
        },
      });
      await writeFile(path.join(projects, `${sessionId}.jsonl`), line);
    }
    await writeFile(path.join(projects, "damaged.jsonl"), "{not json\n");

    const io = {
      ...ctx.io,
      env: { AGENTYEAR_HOME: path.join(ctx.io.homeDir, "agentyear"), CLAUDE_CONFIG_DIR: claudeDir },
    };
    expect(await runCli(["--json", "--year", "2026"], io)).toBe(0);
    const report = JSON.parse(ctx.getStdout()) as RecapReport;
    expect(report.coverage).toMatchObject([{ provider: "claude", partial: true, earliestDay: "2026-03-04" }]);

    const flagged = (buckets: readonly PeriodTokens[]) =>
      buckets.filter((b) => b.partialProviders !== undefined).map((b) => b.period);
    expect(flagged(report.byWeek)).toEqual(
      Array.from({ length: 10 }, (_, i) => `2026-W${String(i + 1).padStart(2, "0")}`),
    );
    expect(report.byWeek.find((b) => b.period === "2026-W10")).toMatchObject({
      startDay: "2026-03-02",
      partialProviders: ["claude"],
      totalTokens: 10,
    });
    expect(flagged(report.byMonth)).toEqual(["2026-01", "2026-02", "2026-03"]);
    expect(report.byMonth.find((b) => b.period === "2026-04")).not.toHaveProperty("partialProviders");
  });

  it("reports active time for a resumed session and backfills its archived copy without repricing", async () => {
    const ctx = await createFixtureIo();
    const agentyearHome = path.join(ctx.io.homeDir, "agentyear");
    const claudeDir = path.join(ctx.io.homeDir, "claude");
    const projects = path.join(claudeDir, "projects", "fixture");
    await mkdir(projects, { recursive: true });
    const messages = [
      "2026-06-01T12:00:00Z",
      "2026-06-01T12:05:00Z",
      "2026-06-15T12:00:00Z",
      "2026-06-15T12:30:00Z",
    ].map((timestamp, index) =>
      JSON.stringify({
        type: "assistant",
        sessionId: "resumed",
        timestamp,
        message: {
          id: `msg-${index}`,
          model: "claude-sonnet-4-6",
          usage: { input_tokens: 100, output_tokens: 100 },
        },
      }),
    );
    await writeFile(path.join(projects, "resumed.jsonl"), messages.join("\n"));

    const env = { AGENTYEAR_HOME: agentyearHome, CLAUDE_CONFIG_DIR: claudeDir };
    const io = { ...ctx.io, env };
    const ledgerOnlyIo = {
      ...io,
      env: { ...env, CLAUDE_CONFIG_DIR: path.join(ctx.io.homeDir, "empty-claude") },
    };
    const recap = async (recapIo: typeof io) => {
      const offset = ctx.getStdout().length;
      expect(await runCli(["--json"], recapIo)).toBe(0);
      return JSON.parse(ctx.getStdout().slice(offset)) as RecapReport;
    };

    expect(await runCli(["--no-open"], io)).toBe(0);
    expect(ctx.getStdout()).toContain("Longest stretch: 30m (claude/claude-sonnet-4-6)");
    const expectedLongest = {
      sessionId: "resumed",
      durationMs: 35 * 60_000,
    };
    const expectedStretch = { ...expectedLongest, durationMs: 30 * 60_000 };
    expect(await recap(io)).toMatchObject({
      longestSession: expectedLongest,
      longestStretch: expectedStretch,
    });

    expect(await runCli(["snapshot", "--quiet"], io)).toBe(0);
    const hostId = (await readFile(path.join(agentyearHome, "host-id"), "utf8")).trim();
    const ledgerFile = path.join(agentyearHome, "ledger", "v1", hostId, "2026-06.jsonl");
    const legacy: Record<string, unknown> = JSON.parse(await readFile(ledgerFile, "utf8"));
    const correctedEnd = legacy["endedAtUtc"];
    expect(correctedEnd).toBe("2026-06-15T12:30:00.000Z");
    delete legacy["run"];
    await writeFile(ledgerFile, JSON.stringify(legacy) + "\n");
    expect(await recap(ledgerOnlyIo)).toMatchObject({
      longestSession: expectedLongest,
      longestStretch: expectedLongest,
    });

    // Pre-#11 archives could end at trailing metadata after the last message.
    legacy["endedAtUtc"] = "2026-06-15T14:00:00.000Z";
    delete legacy["activeDurationMs"];
    legacy["costUsd"] = 2.5;
    legacy["cacheSavingsUsd"] = 0.25;
    legacy["pricingVersion"] = "archived-rates";
    await writeFile(ledgerFile, JSON.stringify(legacy) + "\n");

    expect(await recap(ledgerOnlyIo)).toMatchObject({
      sessionCount: 1,
      costUsd: 2.5,
      longestSession: null,
      longestStretch: null,
    });
    expect(await runCli(["snapshot", "--quiet"], io)).toBe(0);
    expect(await recap(ledgerOnlyIo)).toMatchObject({
      sessionCount: 1,
      costUsd: 2.5,
      cacheSavingsUsd: 0.25,
      longestSession: expectedLongest,
      longestStretch: expectedStretch,
    });
    expect(JSON.parse(await readFile(ledgerFile, "utf8"))).toMatchObject({
      endedAtUtc: correctedEnd,
      activeDurationMs: 35 * 60_000,
      pricingVersion: "archived-rates",
    });
  });

  it("never lets a session reopened months later win longest session or Marathoner on its elapsed span (#4)", async () => {
    const ctx = await createFixtureIo();
    const claudeDir = path.join(ctx.io.homeDir, "claude");
    const projects = path.join(claudeDir, "projects", "fixture");
    await mkdir(projects, { recursive: true });
    const writeSession = (sessionId: string, timestamps: readonly string[]) =>
      writeFile(
        path.join(projects, `${sessionId}.jsonl`),
        timestamps.map((timestamp, index) => JSON.stringify({
          type: "assistant",
          sessionId,
          timestamp,
          message: {
            id: `${sessionId}-${index}`,
            model: "claude-sonnet-4-6",
            usage: { input_tokens: 100, output_tokens: 100 },
          },
        })).join("\n"),
      );
    await writeSession("reopened", [
      "2026-02-02T09:00:00Z",
      "2026-02-02T09:05:00Z",
      "2026-06-20T09:00:00Z",
      "2026-06-20T09:05:00Z",
    ]);
    for (let day = 10; day < 20; day += 1) {
      await writeSession(`hour-${day}`, [
        `2026-03-${day}T10:00:00Z`,
        `2026-03-${day}T10:30:00Z`,
        `2026-03-${day}T11:00:00Z`,
      ]);
    }

    const io = { ...ctx.io, env: { AGENTYEAR_HOME: path.join(ctx.io.homeDir, "agentyear"), CLAUDE_CONFIG_DIR: claudeDir } };
    expect(await runCli(["--json"], io)).toBe(0);
    const report = JSON.parse(ctx.getStdout()) as RecapReport;
    expect(report.sessionCount).toBe(11);
    expect(report.longestSession).toMatchObject({ durationMs: 60 * 60_000 });
    expect(report.personaScores).toContainEqual({ id: "marathoner", qualified: false });
  });

  it("explains which sessions the USD estimate excludes and names their most common models", async () => {
    const ctx = await createFixtureIo();
    const projects = path.join(ctx.io.homeDir, "projects", "fixture");
    await mkdir(projects, { recursive: true });
    const writeSession = async (id: string, models: readonly string[]) => {
      const rows = models.map((model, index) =>
        JSON.stringify({
          type: "assistant",
          sessionId: id,
          timestamp: "2026-06-15T18:00:05.000Z",
          message: {
            id: `msg-${index}`,
            model,
            usage: { input_tokens: 1000, output_tokens: 1000 },
          },
        }),
      );
      await writeFile(path.join(projects, `${id}.jsonl`), rows.join("\n"));
    };
    await writeSession("excluded-4", ["unpriced-omega"]);
    const io = {
      ...ctx.io,
      env: {
        CLAUDE_CONFIG_DIR: ctx.io.homeDir,
        CODEX_HOME: path.join(ctx.io.homeDir, "empty-codex"),
        ANTIGRAVITY_DATA_DIR: path.join(ctx.io.homeDir, "empty-antigravity"),
        PI_CODING_AGENT_SESSION_DIR: path.join(ctx.io.homeDir, "empty-pi"),
        T3_HOME: path.join(ctx.io.homeDir, "empty-t3"),
      },
    };

    expect(await runCli(["--no-open"], io)).toBe(0);
    const singleOutput = ctx.getStdout();
    expect(singleOutput).toContain(
      "No USD estimate for 1 unpriced session. Top models in that session: unpriced-omega",
    );

    await writeSession("excluded-1", ["unpriced-zeta", "unpriced-alpha"]);
    await writeSession("excluded-2", ["unpriced-zeta", "unknown"]);
    await writeSession("excluded-3", ["unpriced-zeta", "unpriced-alpha"]);
    expect(await runCli(["--no-open"], io)).toBe(0);
    const unpricedOutput = ctx.getStdout();
    expect(unpricedOutput).toContain("No USD estimate for 4 unpriced sessions.");

    await writeSession("mixed", ["claude-sonnet-4-6", "unpriced-companion"]);
    expect(await runCli(["--no-open"], io)).toBe(0);
    const output = ctx.getStdout().slice(unpricedOutput.length);
    expect(output).toContain("Est. API value: $0.02");
    expect(output).toContain(
      "USD estimate excludes 4 unpriced sessions. Top models in those sessions: unpriced-zeta, unpriced-alpha, unknown model",
    );
    expect(output).not.toContain("unpriced-companion");
    expect(output).not.toContain("unpriced-omega");
  });

  it("opens Studio through a private launch file so the secret never reaches the launcher", async () => {
    const opened: { readonly file: string; readonly page: string; readonly mode: number }[] = [];
    const ctx = await createFixtureIo({
      openLaunchFile: (file) => {
        opened.push({ file, page: readFileSync(file, "utf8"), mode: statSync(file).mode });
      },
      keepAlive: false,
    });

    const exitCode = await runCli(["--year", "2026"], ctx.io);

    expect(exitCode).toBe(0);
    expectOnlySanitizedWarnings(ctx.getStderr(), ctx.fixturesRoot);
    const launchUrl = /Studio running at (http:\/\/127\.0\.0\.1:\d+\/\?token=([A-Za-z0-9_-]{43}))\n/.exec(
      ctx.getStdout(),
    );
    expect(launchUrl).not.toBeNull();
    expect(ctx.getStdout()).toContain("The link works once");
    expect(opened).toHaveLength(1);
    const { file, page, mode } = opened[0]!;
    expect(file).not.toContain(launchUrl![2]!);
    expect(path.dirname(file)).toBe(path.join(ctx.io.homeDir, ".agentyear", "studio"));
    expect(page).toContain(`location.replace(${JSON.stringify(launchUrl![1]!)})`);
    // Windows has no POSIX modes; the file inherits the user profile's ACLs instead.
    if (process.platform !== "win32") {
      expect(mode & 0o777).toBe(0o600);
    }
    expect(existsSync(file)).toBe(false);
  });

  it("writes the launch file at an absolute path when AGENTYEAR_HOME is relative", async () => {
    const opened: string[] = [];
    const ctx = await createFixtureIo({ openLaunchFile: (file) => opened.push(file), keepAlive: false });
    const relativeHome = path.relative(process.cwd(), path.join(ctx.io.homeDir, "relative-home"));

    const exitCode = await runCli(["--year", "2026"], {
      ...ctx.io,
      env: { ...ctx.io.env, AGENTYEAR_HOME: relativeHome },
    });

    expect(exitCode).toBe(0);
    expect(opened).toEqual([path.join(ctx.io.homeDir, "relative-home", "studio", path.basename(opened[0]!))]);
  });

  it.skipIf(!existsSync(distCliPath))(
    "exits promptly in non-TTY mode while keeping the loopback studio reachable",
    async () => {
      const tempHome = await mkdtemp(path.join(os.tmpdir(), "agentyear-nontty-"));
      tempDirs.push(tempHome);
      const emptyBin = path.join(tempHome, "empty-bin");
      await mkdir(emptyBin, { recursive: true });
      const fixturesRoot = path.resolve("test/fixtures");

      const child = spawn(process.execPath, [distCliPath, "--year", "2026"], {
        stdio: ["ignore", "pipe", "pipe"],
        env: {
          HOME: tempHome,
          USERPROFILE: tempHome,
          TMP: tempHome,
          TEMP: tempHome,
          TMPDIR: tempHome,
          ...(process.env["SystemRoot"] ? { SystemRoot: process.env["SystemRoot"] } : {}),
          PATH: emptyBin,
          BROWSER: "none",
          AGENTYEAR_HOME: path.join(tempHome, "agentyear"),
          CLAUDE_CONFIG_DIR: path.join(fixturesRoot, "claude"),
          CODEX_HOME: path.join(fixturesRoot, "codex"),
          ANTIGRAVITY_DATA_DIR: path.join(fixturesRoot, "antigravity"),
          PI_CODING_AGENT_SESSION_DIR: path.join(fixturesRoot, "pi-empty"),
          T3_HOME: path.join(fixturesRoot, "t3-cache"),
        },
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
        readonly signal: NodeJS.Signals | null;
        readonly timedOut: boolean;
      }>((resolve) => {
        let settled = false;
        const finish = (result: {
          readonly code: number | null;
          readonly signal: NodeJS.Signals | null;
          readonly timedOut: boolean;
        }) => {
          if (settled) {
            return;
          }
          settled = true;
          clearTimeout(timer);
          resolve(result);
        };
        const timer = setTimeout(() => {
          child.kill();
          finish({ code: null, signal: null, timedOut: true });
        }, 5_000);
        child.once("close", (code, signal) => {
          finish({ code, signal, timedOut: false });
        });
      });

      const pidMatch = /\bPID\s+(\d+)\b/.exec(stdout);
      const studioPid =
        pidMatch?.[1] !== undefined ? Number.parseInt(pidMatch[1], 10) : null;

      try {
        expect(exitResult.timedOut, "non-TTY CLI should close stdout and exit promptly").toBe(
          false,
        );
        expect(exitResult.code).toBe(0);
        expect(stdout).toContain("agentyear 2026");
        expect(stdout).toContain("Output tokens");
        expectOnlySanitizedWarnings(stderr, fixturesRoot);

        const urlMatch =
          /Studio running at (http:\/\/127\.0\.0\.1:\d+\/\?token=[A-Za-z0-9_-]{43}) /.exec(stdout);
        expect(urlMatch).not.toBeNull();
        expect(studioPid).not.toBeNull();
        const studioUrl = urlMatch![1]!;

        const unauthenticated = await fetch(`${new URL(studioUrl).origin}/api/recap.json`);
        expect(unauthenticated.status).toBe(404);
        await unauthenticated.text();

        const launch = await fetch(studioUrl, { redirect: "manual" });
        expect(launch.status).toBe(303);
        const cookie = (launch.headers.get("set-cookie") ?? "").split(";")[0]!;
        const [htmlRes, apiRes] = await Promise.all([
          fetch(`${new URL(studioUrl).origin}/`, { headers: { Cookie: cookie } }),
          fetch(`${new URL(studioUrl).origin}/api/recap.json`, { headers: { Cookie: cookie } }),
        ]);
        expect(htmlRes.status).toBe(200);
        expect(htmlRes.headers.get("content-security-policy")).toContain(
          "frame-ancestors 'none'",
        );
        expect(apiRes.status).toBe(200);

        const report = (await apiRes.json()) as RecapReport;
        expect(report.year).toBe(2026);
        expect(report.sessionCount).toBeGreaterThanOrEqual(4);
        const serialized = JSON.stringify(report);
        expect(serialized).not.toContain(fixturesRoot);
        expect(serialized).not.toContain(tempHome);

        const port = Number(new URL(studioUrl).port);
        const reboundStatus = await new Promise<number>((resolve, reject) => {
          const req = httpRequest(
            {
              host: "127.0.0.1",
              port,
              path: "/api/recap.json",
              method: "GET",
              headers: { Host: `evil.example:${port}` },
            },
            (res) => {
              res.resume();
              res.on("end", () => resolve(res.statusCode ?? 0));
            },
          );
          req.on("error", reject);
          req.end();
        });
        expect(reboundStatus).toBe(403);
      } finally {
        if (studioPid !== null && Number.isSafeInteger(studioPid) && studioPid > 0) {
          try {
            process.kill(studioPid);
          } catch {
            // Detached studio process may have already exited.
          }
        }
      }
    },
    15_000,
  );

  it("handles --help, --version, and invalid arguments with appropriate exit codes", async () => {
    const helpCtx = await createFixtureIo();
    expect(await runCli(["--help"], helpCtx.io)).toBe(0);
    expect(helpCtx.getStdout()).toContain("Usage: agentyear");
    expect(helpCtx.getStderr()).toBe("");

    const expectedVersion = `agentyear ${await readPackageVersion()}`;
    const versionCtx = await createFixtureIo();
    expect(await runCli(["--version"], versionCtx.io)).toBe(0);
    expect(versionCtx.getStdout().trim()).toBe(expectedVersion);
    expect(versionCtx.getStderr()).toBe("");

    const invalidYearCtx = await createFixtureIo();
    expect(await runCli(["--year", "notayear"], invalidYearCtx.io)).toBe(1);
    expect(invalidYearCtx.getStderr()).toContain("Invalid --year");

    const outOfRangeYearCtx = await createFixtureIo();
    expect(await runCli(["--year", "1995"], outOfRangeYearCtx.io)).toBe(1);
    expect(outOfRangeYearCtx.getStderr()).toContain("Invalid --year");

    const unknownFlagCtx = await createFixtureIo();
    expect(await runCli(["--bogus-flag"], unknownFlagCtx.io)).toBe(1);
    expect(unknownFlagCtx.getStderr().length).toBeGreaterThan(0);

    const badGuess = await createFixtureIo();
    expect(await runCli(["--guess", "night,../etc/passwd,claude"], badGuess.io)).toBe(1);
    expect(badGuess.getStdout()).toBe("");
    expect(badGuess.getStderr()).toContain("agentyear: Invalid --guess model ");
    expect(badGuess.getStderr()).not.toContain("/etc/passwd");

    const concreteGuess = await createFixtureIo();
    expect(await runCli(["--no-open", "--guess", "night,claude-opus-5-5,claude"], concreteGuess.io)).toBe(0);
    expect(concreteGuess.getStdout()).toContain("agentyear 2026");
    expect(concreteGuess.getStderr()).not.toContain("Invalid --guess");
  });

  it("keeps raw home paths out of fatal error messages", async () => {
    const home = await mkdtemp(path.join(os.tmpdir(), "agentyear-fatal-"));
    tempDirs.push(home);
    await mkdir(path.join(home, ".claude"), { recursive: true });
    await writeFile(
      path.join(home, ".claude", "settings.json"),
      '{\n  // comment\n  "a": 1\n}\n',
    );
    let stderr = "";

    const exitCode = await runCli(["keep", "--dry-run"], {
      env: { AGENTYEAR_HOME: path.join(home, "agentyear") },
      homeDir: home,
      stdout: () => {},
      stderr: (text: string) => {
        stderr += text;
      },
      isTTY: false,
    });

    expect(exitCode).toBe(1);
    expect(stderr).toContain("agentyear: Invalid JSON in settings file");
    expect(stderr).toContain("at line 2, column 3.");
    expect(stderr).not.toContain(home);
    expect(stderr).not.toContain(home.replaceAll("\\", "/"));
  });

  it.skipIf(!existsSync(BUILT_CLI))(
    "prints the package.json version from the built CLI binary for --version",
    async () => {
      const expectedVersion = `agentyear ${await readPackageVersion()}`;
      const result = spawnSync(process.execPath, [BUILT_CLI, "--version"], {
        encoding: "utf8",
      });
      expect(result.error).toBeUndefined();
      expect(result.status).toBe(0);
      expect(result.stderr).toBe("");
      expect(result.stdout.trim()).toBe(expectedVersion);
    },
  );

  it("runs keep --dry-run, keep --yes --raise-retention, snapshot --quiet, recovers pruned sessions from ledger, and reverts cleanly on --uninstall", async () => {
    const tempHome = await mkdtemp(path.join(os.tmpdir(), "agentyear-m4-cli-"));
    tempDirs.push(tempHome);

    const agentyearHome = path.join(tempHome, "agentyear-state");
    const claudeDir = path.join(tempHome, "claude-config");
    await mkdir(claudeDir, { recursive: true });
    const claudeSettingsPath = path.join(claudeDir, "settings.json");
    await writeFile(
      claudeSettingsPath,
      `${JSON.stringify({ cleanupPeriodDays: 30, theme: "dark" }, null, 2)}\n`,
      "utf8",
    );

    const makeIo = (envOverrides: NodeJS.ProcessEnv = {}) => {
      let stdoutBuf = "";
      let stderrBuf = "";
      return {
        io: {
          env: {
            AGENTYEAR_HOME: agentyearHome,
            CLAUDE_CONFIG_DIR: claudeDir,
            CODEX_HOME: path.join(path.resolve("test/fixtures"), "codex"),
            ANTIGRAVITY_DATA_DIR: path.join(path.resolve("test/fixtures"), "antigravity"),
            PI_CODING_AGENT_SESSION_DIR: path.join(path.resolve("test/fixtures"), "pi-empty"),
            ...envOverrides,
          },
          homeDir: tempHome,
          stdout: (t: string) => {
            stdoutBuf += t;
          },
          stderr: (t: string) => {
            stderrBuf += t;
          },
          isTTY: false,
          now: new Date("2026-12-06T20:00:00.000Z"),
          hostTimeZone: "UTC",
          hookLauncher: installedLauncher,
        },
        getStdout: () => stdoutBuf,
        getStderr: () => stderrBuf,
      };
    };

    // 1. Dry-run plans edits without modifying settings.json
    const dryRun = makeIo();
    expect(await runCli(["keep", "--dry-run", "--raise-retention"], dryRun.io)).toBe(0);
    expect(dryRun.getStdout()).toContain("Dry run complete");
    const afterDryRun = JSON.parse(await readFile(claudeSettingsPath, "utf8")) as Record<string, unknown>;
    expect(afterDryRun["cleanupPeriodDays"]).toBe(30);

    // 2. Apply keep --yes --raise-retention (the hook is on by default) and archive fixtures into ledger
    const apply = makeIo();
    expect(await runCli(["keep", "--yes", "--raise-retention"], apply.io)).toBe(0);
    expect(apply.getStdout()).toContain("Ledger snapshot: +");
    const afterKeep = JSON.parse(await readFile(claudeSettingsPath, "utf8")) as Record<string, unknown>;
    expect(afterKeep["cleanupPeriodDays"]).toBe(365);
    expect(afterKeep["theme"]).toBe("dark");
    expect(afterKeep["hooks"]).toBeDefined();

    // 3. Quiet snapshot emits no stdout and is idempotent
    const snap = makeIo();
    expect(await runCli(["snapshot", "--quiet", "--year", "2026"], snap.io)).toBe(0);
    expect(snap.getStdout()).toBe("");
    expect(snap.getStderr()).toBe("");

    // 4. Default recap recovers sessions from ledger even when raw provider env dirs are absent
    const recapFromLedger = makeIo({
      CODEX_HOME: path.join(tempHome, "empty-codex"),
      ANTIGRAVITY_DATA_DIR: path.join(tempHome, "empty-ag"),
      PI_CODING_AGENT_SESSION_DIR: path.join(tempHome, "empty-pi"),
    });
    expect(await runCli(["--json", "--year", "2026"], recapFromLedger.io)).toBe(0);
    const report = JSON.parse(recapFromLedger.getStdout()) as RecapReport;
    expect(report.sessionCount).toBeGreaterThanOrEqual(2);
    expect(report.providers.map((p) => p.provider)).toContain("codex");

    // 5. Uninstall reverts settings & hook while preserving the ledger
    const uninstall = makeIo();
    expect(await runCli(["keep", "--uninstall"], uninstall.io)).toBe(0);
    expect(uninstall.getStdout()).toContain("Ledger preserved");
    const afterUninstall = JSON.parse(await readFile(claudeSettingsPath, "utf8")) as Record<string, unknown>;
    expect(afterUninstall["cleanupPeriodDays"]).toBe(30);
    expect(afterUninstall["theme"]).toBe("dark");
    expect(afterUninstall["hooks"]).toBeUndefined();

    // Ledger still recovers sessions after uninstall
    const recapAfterUninstall = makeIo({
      CODEX_HOME: path.join(tempHome, "empty-codex"),
      ANTIGRAVITY_DATA_DIR: path.join(tempHome, "empty-ag"),
    });
    expect(await runCli(["--json", "--year", "2026"], recapAfterUninstall.io)).toBe(0);
    const reportAfter = JSON.parse(recapAfterUninstall.getStdout()) as RecapReport;
    expect(reportAfter.sessionCount).toBe(report.sessionCount);
  });

  it("keeps a malformed settings file's contents out of the parse error", async () => {
    const home = await mkdtemp(path.join(os.tmpdir(), "agentyear-badjson-"));
    tempDirs.push(home);
    await mkdir(path.join(home, ".claude"), { recursive: true });
    const settings = JSON.stringify(
      { hooks: { SessionEnd: [{ hooks: [{ type: "command", command: "X" }] }] } },
      null,
      2,
    ).replace('"X"', "position 21 tok_7f3a9c");
    await writeFile(path.join(home, ".claude", "settings.json"), settings);
    let output = "";
    const write = (text: string) => {
      output += text;
    };

    const exitCode = await runCli(["keep", "--dry-run", "--hook"], {
      env: { AGENTYEAR_HOME: path.join(home, "agentyear") },
      homeDir: home,
      stdout: write,
      stderr: write,
      isTTY: false,
    });

    expect(exitCode).toBe(1);
    expect(output).toContain("agentyear: Invalid JSON in settings file");
    expect(output).not.toContain("tok_7f3a9c");
    expect(output).not.toContain(" at line");
  });

  it("previews keep --hook without printing the user's existing hook commands", async () => {
    const secretToken = "sk-fake-agentyear-secret-4b1d";
    const fixture = await createKeepFixture({
      cleanupPeriodDays: 30,
      hooks: {
        SessionEnd: [
          {
            hooks: [
              {
                type: "command",
                command: `curl -s https://hooks.example.test/end?token=${secretToken}`,
              },
              { type: "command", command: `notify --key ${secretToken}` },
            ],
          },
          {
            hooks: [
              {
                type: "http",
                url: "https://hooks.example.test/session",
                headers: { Authorization: `Bearer ${secretToken}` },
              },
            ],
          },
        ],
      },
    });
    const prompts: string[] = [];
    const runs = [
      { argv: ["keep", "--dry-run", "--hook"], ctx: fixture.makeIo() },
      {
        argv: ["keep", "--hook"],
        ctx: fixture.makeIo({
          isTTY: true,
          confirm: async (prompt) => {
            prompts.push(prompt);
            return false;
          },
        }),
      },
    ];

    for (const { argv, ctx } of runs) {
      expect(await runCli(argv, ctx.io)).toBe(0);
      const output = ctx.getStdout() + ctx.getStderr();
      expect(output).not.toContain(secretToken);
      expect(output).not.toContain("hooks.example.test");
      expect(output).not.toContain("Authorization");
      expect(output).toContain('{"existingHooks":3}');
      expect(output).toContain("snapshot --quiet");
    }
    expect(prompts).toEqual(["Apply these settings changes?"]);
    const settings = JSON.stringify(await fixture.readClaudeSettings());
    expect(settings).toContain(secretToken);
    expect(settings).not.toContain("snapshot --quiet");
  });

  async function createKeepFixture(
    claudeSettings: Record<string, unknown> = { cleanupPeriodDays: 30, theme: "dark" },
  ) {
    const tempHome = await mkdtemp(path.join(os.tmpdir(), "agentyear-keep-nontty-"));
    tempDirs.push(tempHome);

    const agentyearHome = path.join(tempHome, "agentyear-state");
    const claudeDir = path.join(tempHome, "claude-config");
    const projectsDir = path.join(claudeDir, "projects", "fixture");
    await mkdir(projectsDir, { recursive: true });
    const claudeSettingsPath = path.join(claudeDir, "settings.json");
    await writeFile(
      claudeSettingsPath,
      `${JSON.stringify(claudeSettings, null, 2)}\n`,
      "utf8",
    );
    await writeFile(
      path.join(projectsDir, "session.jsonl"),
      `${JSON.stringify({
        type: "assistant",
        sessionId: "keep-nontty-session",
        timestamp: "2026-06-15T12:00:00Z",
        message: {
          id: "msg-1",
          model: "claude-sonnet-4-6",
          usage: { input_tokens: 100, output_tokens: 200 },
        },
      })}\n`,
      "utf8",
    );

    const makeIo = (overrides?: {
      readonly isTTY?: boolean;
      readonly isStdinTTY?: boolean;
      readonly confirm?: (prompt: string) => Promise<boolean>;
      readonly hookLauncher?: HookLauncher;
    }) => {
      let stdoutBuf = "";
      let stderrBuf = "";
      return {
        io: {
          env: {
            AGENTYEAR_HOME: agentyearHome,
            CLAUDE_CONFIG_DIR: claudeDir,
            CODEX_HOME: path.join(tempHome, "empty-codex"),
            OPENCODE_DATA_DIR: path.join(tempHome, "empty-opencode"),
            ANTIGRAVITY_DATA_DIR: path.join(tempHome, "empty-ag"),
            PI_CODING_AGENT_SESSION_DIR: path.join(tempHome, "empty-pi"),
            T3_HOME: path.join(tempHome, "empty-t3"),
          },
          homeDir: tempHome,
          stdout: (t: string) => {
            stdoutBuf += t;
          },
          stderr: (t: string) => {
            stderrBuf += t;
          },
          isTTY: overrides?.isTTY ?? false,
          isStdinTTY: overrides?.isStdinTTY,
          confirm: overrides?.confirm,
          now: new Date("2026-12-06T20:00:00.000Z"),
          hostTimeZone: "UTC",
          hookLauncher: overrides?.hookLauncher ?? installedLauncher,
        },
        getStdout: () => stdoutBuf,
        getStderr: () => stderrBuf,
      };
    };

    const readClaudeSettings = async () =>
      JSON.parse(await readFile(claudeSettingsPath, "utf8")) as Record<string, unknown>;

    return { tempHome, claudeSettingsPath, makeIo, readClaudeSettings };
  }

  it("asks npm for the global root once per keep --hook, so the preview shows the hook it writes", async () => {
    const fixture = await createKeepFixture();
    let lookups = 0;
    const run = fixture.makeIo({
      hookLauncher: { ...installedLauncher, globalRoot: async () => (lookups++ === 0 ? globalRoot : null) },
    });

    expect(await runCli(["keep", "--yes", "--hook"], run.io)).toBe(0);
    expect(lookups).toBe(1);
    expect(run.getStdout()).toContain('Install Claude Code SessionEnd hook "<node> <agentyear>/dist/cli.js snapshot --quiet"');
    const settings = (await fixture.readClaudeSettings()) as { hooks: { SessionEnd: { hooks: { args?: string[] }[] }[] } };
    expect(settings.hooks.SessionEnd[0]!.hooks[0]!.args).toHaveLength(3);
  });

  it("recognizes and masks an agentyear hook in the preview whatever its shell field or home path", async () => {
    const fixture = await createKeepFixture();
    const privateHome = path.join(fixture.tempHome, "private home-marker", ".agentyear");
    await writeFile(
      fixture.claudeSettingsPath,
      JSON.stringify({
        cleanupPeriodDays: 30,
        hooks: {
          SessionEnd: [{
            hooks: [{
              type: "command",
              command: `npx --prefer-offline --yes --prefix '${privateHome}' agentyear@0.1.3 snapshot --quiet`,
              shell: "bash",
            }],
          }],
        },
      }),
      "utf8",
    );

    const run = fixture.makeIo();
    expect(await runCli(["keep", "--dry-run", "--hook"], run.io)).toBe(0);
    expect(run.getStdout()).toContain("Replace the existing agentyear SessionEnd hook");
    expect(run.getStdout()).not.toContain("home-marker");
  });

  it("exits 2 on non-interactive keep without --yes, plans only the hook by default, keeps settings unchanged, and still snapshots the ledger", async () => {
    const fixture = await createKeepFixture();
    const run = fixture.makeIo();

    expect(await runCli(["keep"], run.io)).toBe(2);
    expect(run.getStdout()).toContain("Planned settings changes:");
    expect(run.getStdout()).toContain("SessionEnd hook");
    expect(run.getStdout()).not.toContain("cleanupPeriodDays");
    expect(run.getStdout()).not.toContain("keeps full transcripts");
    expect(run.getStdout()).toContain("Ledger snapshot: +1 added");
    expect(run.getStderr()).toContain("Not applied");
    expect(run.getStderr()).toContain("npx agentyear keep --yes");
    expect(run.getStderr()).not.toContain("--raise-retention");
    expect(run.getStderr()).not.toContain(fixture.tempHome);
    expect(await fixture.readClaudeSettings()).toEqual({
      cleanupPeriodDays: 30,
      theme: "dark",
    });

    const dryRun = fixture.makeIo();
    expect(await runCli(["keep", "--dry-run"], dryRun.io)).toBe(0);
    expect(dryRun.getStderr()).toBe("");
    expect(await fixture.readClaudeSettings()).toEqual({
      cleanupPeriodDays: 30,
      theme: "dark",
    });

    const redirectedStdin = fixture.makeIo({ isTTY: true, isStdinTTY: false });
    expect(await runCli(["keep"], redirectedStdin.io)).toBe(2);
    expect(redirectedStdin.getStderr()).toContain("Not applied");
    expect(redirectedStdin.getStderr()).toContain("npx agentyear keep --yes");
    expect(await fixture.readClaudeSettings()).toEqual({
      cleanupPeriodDays: 30,
      theme: "dark",
    });
  });

  it("exits 2 on non-interactive keep --raise-retention without --yes and names --yes --raise-retention on stderr", async () => {
    const fixture = await createKeepFixture();
    const run = fixture.makeIo();

    expect(await runCli(["keep", "--raise-retention"], run.io)).toBe(2);
    expect(run.getStderr()).toContain("Not applied");
    expect(run.getStderr()).toContain("npx agentyear keep --yes --raise-retention");
    const settings = await fixture.readClaudeSettings();
    expect(settings["cleanupPeriodDays"]).toBe(30);
    expect(settings["hooks"]).toBeUndefined();
  });

  it("applies the default hook with --yes, exits 0 when nothing is planned, and still exits 2 when only retention is planned", async () => {
    const fixture = await createKeepFixture();

    const declined = fixture.makeIo({ isTTY: true, confirm: async () => false });
    expect(await runCli(["keep"], declined.io)).toBe(0);
    expect(declined.getStderr()).toBe("");
    expect(await fixture.readClaudeSettings()).toEqual({
      cleanupPeriodDays: 30,
      theme: "dark",
    });

    const applied = fixture.makeIo();
    expect(await runCli(["keep", "--yes"], applied.io)).toBe(0);
    expect(applied.getStderr()).toBe("");
    const afterApply = await fixture.readClaudeSettings();
    expect(afterApply["cleanupPeriodDays"]).toBe(30);
    expect(afterApply["theme"]).toBe("dark");
    expect(JSON.stringify(afterApply["hooks"])).toContain("snapshot\",\"--quiet");

    // --hook is the default now but still accepted for older instructions.
    const nothingPlanned = fixture.makeIo();
    expect(await runCli(["keep", "--hook"], nothingPlanned.io)).toBe(0);
    expect(nothingPlanned.getStdout()).toContain("No external settings changes needed.");
    expect(nothingPlanned.getStderr()).toBe("");

    const retentionOnly = fixture.makeIo();
    expect(await runCli(["keep", "--raise-retention"], retentionOnly.io)).toBe(2);
    expect(retentionOnly.getStderr()).toContain("Not applied");
    expect(retentionOnly.getStderr()).toContain("npx agentyear keep --yes --raise-retention");
    expect((await fixture.readClaudeSettings())["cleanupPeriodDays"]).toBe(30);
  });

  it("keeps retention opt-in with a Claude Code transcript warning, warns when --no-hook leaves nothing protected, and --uninstall reverts only the hook", async () => {
    const fixture = await createKeepFixture();
    const claudeSettingsPath = path.join(fixture.tempHome, "claude-config", "settings.json");
    const t3SettingsPath = path.join(fixture.tempHome, "empty-t3", "userdata", "settings.json");
    await mkdir(path.dirname(t3SettingsPath), { recursive: true });
    const t3SettingsText = `${JSON.stringify({ usageHistoryRetentionDays: 30 }, null, 2)}\n`;
    await writeFile(t3SettingsPath, t3SettingsText, "utf8");

    const retentionPlan = fixture.makeIo();
    expect(await runCli(["keep", "--dry-run", "--raise-retention"], retentionPlan.io)).toBe(0);
    expect(retentionPlan.getStdout()).toContain("cleanupPeriodDays");
    expect(retentionPlan.getStdout()).toContain("usageHistoryRetentionDays");
    expect(retentionPlan.getStdout()).toContain("keeps full transcripts");

    const defaultPlan = fixture.makeIo();
    expect(await runCli(["keep", "--dry-run"], defaultPlan.io)).toBe(0);
    expect(defaultPlan.getStdout()).toContain("SessionEnd hook");
    expect(defaultPlan.getStdout()).not.toContain("cleanupPeriodDays");
    expect(defaultPlan.getStdout()).not.toContain("usageHistoryRetentionDays");
    expect(defaultPlan.getStdout()).not.toContain("keeps full transcripts");
    expect(defaultPlan.getStdout()).not.toContain("Without the hook");

    const noHookPlan = fixture.makeIo();
    expect(await runCli(["keep", "--dry-run", "--no-hook"], noHookPlan.io)).toBe(0);
    expect(noHookPlan.getStdout()).toContain("No external settings changes needed.");
    expect(noHookPlan.getStdout()).toContain("Without the hook, only the sessions on disk now are saved");

    const applied = fixture.makeIo();
    expect(await runCli(["keep", "--yes"], applied.io)).toBe(0);
    expect(applied.getStdout()).toContain("Applied 1 settings change(s). Ledger snapshot: +1 added");
    const afterKeep = await fixture.readClaudeSettings();
    expect(afterKeep["cleanupPeriodDays"]).toBe(30);
    expect(JSON.stringify(afterKeep["hooks"])).toContain("snapshot\",\"--quiet");
    expect(await readFile(t3SettingsPath, "utf8")).toBe(t3SettingsText);

    const uninstall = fixture.makeIo();
    expect(await runCli(["keep", "--uninstall"], uninstall.io)).toBe(0);
    expect(uninstall.getStdout()).toContain("reverted 1 change(s) (including Claude Code hook)");
    expect(await fixture.readClaudeSettings()).toEqual({ cleanupPeriodDays: 30, theme: "dark" });
    expect(await readFile(t3SettingsPath, "utf8")).toBe(t3SettingsText);

    // T3 Code's retention covers usage numbers, not transcripts, so a T3-only plan carries no transcript warning.
    await writeFile(claudeSettingsPath, `${JSON.stringify({ cleanupPeriodDays: 365 })}\n`, "utf8");
    const t3OnlyPlan = fixture.makeIo();
    expect(await runCli(["keep", "--dry-run", "--raise-retention", "--no-hook"], t3OnlyPlan.io)).toBe(0);
    expect(t3OnlyPlan.getStdout()).toContain("usageHistoryRetentionDays");
    expect(t3OnlyPlan.getStdout()).not.toContain("cleanupPeriodDays");
    expect(t3OnlyPlan.getStdout()).not.toContain("keeps full transcripts");
  });

  it("reports scan warnings on stderr without raw filesystem paths, and stays silent for --json and snapshot --quiet", async () => {
    const tempHome = await mkdtemp(path.join(os.tmpdir(), "agentyear-warn-cli-"));
    tempDirs.push(tempHome);
    const workspaceDir = path.join(tempHome, "claude", "projects", "secret-client-repo");
    await mkdir(workspaceDir, { recursive: true });
    const fixture = await readFile(
      path.resolve("test/fixtures/claude/projects/alpha-workspace/claude-session-streaming.jsonl"),
      "utf8",
    );
    await writeFile(
      path.join(workspaceDir, "broken-session.jsonl"),
      `${fixture.trimEnd()}\n{not json\n`,
      "utf8",
    );

    const run = async (args: string[]) => {
      let out = "";
      let err = "";
      const code = await runCli(args, {
        env: {
          AGENTYEAR_HOME: path.join(tempHome, "agentyear"),
          CLAUDE_CONFIG_DIR: path.join(tempHome, "claude"),
          CODEX_HOME: path.join(tempHome, "no-codex"),
          ANTIGRAVITY_DATA_DIR: path.join(tempHome, "no-antigravity"),
          PI_CODING_AGENT_SESSION_DIR: path.join(tempHome, "no-pi"),
          T3_HOME: path.join(tempHome, "no-t3"),
        },
        homeDir: tempHome,
        stdout: (t: string) => {
          out += t;
        },
        stderr: (t: string) => {
          err += t;
        },
        isTTY: false,
        now: new Date("2026-12-06T12:00:00Z"),
        hostTimeZone: "UTC",
      });
      return { code, out, err };
    };

    const recap = await run(["--no-open", "--year", "2026"]);
    expect(recap.code).toBe(0);
    expect(recap.err).toContain("warning: claude: skipped malformed JSON line");
    expect(recap.err).toContain("broken-session.jsonl");
    expect(recap.err).not.toContain(tempHome);
    expect(recap.err).not.toContain("secret-client-repo");
    expect(recap.out).not.toContain("skipped malformed");

    const json = await run(["--json", "--year", "2026"]);
    expect(json.code).toBe(0);
    expect(json.err).toBe("");
    expect(() => JSON.parse(json.out)).not.toThrow();

    const snapshot = await run(["snapshot", "--year", "2026"]);
    expect(snapshot.code).toBe(0);
    expect(snapshot.err).toContain("warning: claude: skipped malformed JSON line");
    expect(snapshot.err).not.toContain(tempHome);

    const quiet = await run(["snapshot", "--quiet", "--year", "2026"]);
    expect(quiet.err).toBe("");
  });

  it("sanitizeWarning strips absolute Windows, UNC, POSIX, and home paths, including paths with spaces", () => {
    const home = String.raw`C:\Users\someone`;
    const cases = [
      String.raw`opencode: ENOENT: no such file or directory, open 'C:\Users\someone\My Projects\db.sqlite'`,
      String.raw`read failed at C:\Users\someone\proj\x.jsonl`,
      "read failed at D:/work/secret-repo/x.jsonl",
      String.raw`read failed at \\fileserver\share\secret-repo\x.jsonl`,
      "EACCES: permission denied, open '/home/someone/secret repo/x.jsonl'",
      "read failed at /var/lib/secret-repo/x.jsonl",
    ];
    for (const warning of cases) {
      const sanitized = sanitizeWarning(warning, home);
      expect(sanitized).not.toMatch(/someone|secret|share|work|My Projects|proj/);
      expect(sanitized).toContain("<path>");
    }
    expect(sanitizeWarning("claude: skipped malformed JSON line 3 in a.jsonl", home)).toBe(
      "claude: skipped malformed JSON line 3 in a.jsonl",
    );
  });

  it("prints guidance with ~-relative locations and env overrides on an empty home without starting the studio", async () => {
    const emptyHome = await mkdtemp(path.join(os.tmpdir(), "agentyear-empty-home-"));
    const externalDir = await mkdtemp(path.join(os.tmpdir(), "agentyear-external-dir-"));
    tempDirs.push(emptyHome, externalDir);

    const runEmpty = async (env: NodeJS.ProcessEnv) => {
      const openedUrls: string[] = [];
      let stdout = "";
      let stderr = "";
      const exitCode = await runCli(["--year", "2026"], {
        env,
        homeDir: emptyHome,
        stdout: (text) => {
          stdout += text;
        },
        stderr: (text) => {
          stderr += text;
        },
        isTTY: false,
        now: new Date("2026-12-06T12:00:00Z"),
        hostTimeZone: "UTC",
        keepAlive: false,
        openLaunchFile: (url) => {
          openedUrls.push(url);
        },
      });
      return { exitCode, stdout, stderr, openedUrls };
    };

    const defaultRun = await runEmpty({});
    expect(defaultRun.exitCode).toBe(0);
    expect(defaultRun.stderr).toBe("");
    expect(defaultRun.openedUrls).toEqual([]);
    expect(defaultRun.stdout).not.toContain("Studio running at");
    expect(defaultRun.stdout).not.toContain("Quiet Year");
    expect(defaultRun.stdout).not.toContain("Output tokens");
    expect(defaultRun.stdout).not.toContain("--year");

    for (const agent of [
      "Claude Code",
      "Codex",
      "OpenCode",
      "Pi",
      "Antigravity",
      "T3 Code scan cache",
    ]) {
      expect(defaultRun.stdout).toContain(agent);
    }
    for (const envVar of [
      "CLAUDE_CONFIG_DIR",
      "CODEX_HOME",
      "OPENCODE_DATA_DIR",
      "PI_CODING_AGENT_SESSION_DIR",
      "ANTIGRAVITY_DATA_DIR",
      "T3_HOME",
    ]) {
      expect(defaultRun.stdout).toContain(envVar);
    }
    for (const tildePath of [
      "~/.claude/projects",
      "~/.codex/sessions",
      "~/.codex/archived_sessions",
      "~/.local/share/opencode",
      "~/.pi/agent/sessions",
      "~/.gemini/antigravity/brain",
      "~/.t3/userdata",
    ]) {
      expect(defaultRun.stdout).toContain(tildePath);
    }

    const assertNoRawAbsolutePaths = (text: string): void => {
      expect(text).not.toContain(emptyHome);
      expect(text).not.toContain(emptyHome.replaceAll("\\", "/"));
      expect(text).not.toContain(externalDir);
      expect(text).not.toContain(externalDir.replaceAll("\\", "/"));
      expect(text).not.toMatch(/[A-Za-z]:[\\/]/);
      expect(text).not.toMatch(/\\\\/);
      expect(text).not.toMatch(/(?:^|[\s(])\/[^\s)]/);
    };
    assertNoRawAbsolutePaths(defaultRun.stdout);

    const overrideRun = await runEmpty({
      CLAUDE_CONFIG_DIR: path.join(externalDir, "claude"),
      CODEX_HOME: path.join(externalDir, "codex"),
      OPENCODE_DATA_DIR: path.join(externalDir, "opencode"),
      ANTIGRAVITY_DATA_DIR: path.join(externalDir, "antigravity"),
      PI_CODING_AGENT_SESSION_DIR: path.join(externalDir, "pi"),
      T3_HOME: path.join(externalDir, "t3"),
    });
    expect(overrideRun.exitCode).toBe(0);
    expect(overrideRun.openedUrls).toEqual([]);
    expect(overrideRun.stdout).toContain("    $CLAUDE_CONFIG_DIR/projects\n    $CLAUDE_CONFIG_DIR\n");
    expect(overrideRun.stdout).toContain("    $CODEX_HOME/archived_sessions\n    $CODEX_HOME\n");
    expect(overrideRun.stdout).toContain("    $OPENCODE_DATA_DIR\n");
    expect(overrideRun.stdout).toContain("    $PI_CODING_AGENT_SESSION_DIR\n");
    expect(overrideRun.stdout).toContain("    $ANTIGRAVITY_DATA_DIR\n");
    expect(overrideRun.stdout).toContain("    $T3_HOME/userdata\n    $T3_HOME\n");
    assertNoRawAbsolutePaths(overrideRun.stdout);

    await mkdir(path.join(externalDir, "claude", "projects"), { recursive: true });
    const primaryRun = await runEmpty({ CLAUDE_CONFIG_DIR: path.join(externalDir, "claude") });
    expect(primaryRun.stdout).toContain("    $CLAUDE_CONFIG_DIR/projects\n");
    expect(primaryRun.stdout).not.toContain("    $CLAUDE_CONFIG_DIR\n");

    const traversingOverride = await runEmpty({
      OPENCODE_DATA_DIR: `${emptyHome}${path.sep}..${path.sep}${path.basename(externalDir)}`,
    });
    expect(traversingOverride.stdout).toContain("    $OPENCODE_DATA_DIR\n");
    expect(traversingOverride.stdout).not.toContain(path.basename(externalDir));
  });

  it.each([
    { platform: "win32", windows: true, mac: false },
    { platform: "darwin", windows: false, mac: true },
    { platform: "linux", windows: false, mac: false },
  ] as const)("shows only applicable history locations for $platform", async ({ platform, windows, mac }) => {
    const homeDir = await mkdtemp(path.join(os.tmpdir(), "agentyear-platform-"));
    tempDirs.push(homeDir);
    let stdout = "";
    const exitCode = await runCli(["--no-open", "--year", "2026"], {
      homeDir,
      platform,
      env: {
        APPDATA: path.join(homeDir, "AppData", "Roaming"),
        LOCALAPPDATA: path.join(homeDir, "AppData", "Local"),
        XDG_DATA_HOME: path.join(homeDir, "xdg data"),
        PI_CODING_AGENT_SESSION_DIR: path.join(homeDir, "empty-pi"),
      },
      stdout: (text) => {
        stdout += text;
      },
      isTTY: false,
    });

    expect(exitCode).toBe(0);
    expect(stdout).toContain("~/.local/share/opencode");
    expect(stdout).toContain("~/xdg data/opencode");
    expect(stdout.includes("~/AppData/Local/opencode")).toBe(windows);
    expect(stdout.includes("~/AppData/Roaming/opencode")).toBe(windows);
    expect(stdout.includes("~/AppData/Roaming/antigravity")).toBe(windows);
    expect(stdout.includes("~/Library/Application Support/opencode")).toBe(mac);
  });

  it("hints at available years when history exists only in other years", async () => {
    const openedUrls: string[] = [];
    const ctx = await createFixtureIo({
      openLaunchFile: (url) => {
        openedUrls.push(url);
      },
    });

    const exitCode = await runCli(["--year", "2024"], ctx.io);
    expect(exitCode).toBe(0);
    expect(openedUrls).toEqual([]);

    const output = ctx.getStdout();
    expect(output).not.toContain("Quiet Year");
    expect(output).not.toContain("Studio running at");
    expect(output).toContain("2025");
    expect(output).toContain("2026");
    expect(output).toContain("--year 2026");
    expect(output).not.toContain(ctx.fixturesRoot);
    expect(output).not.toContain(ctx.io.homeDir);
    expect(output).not.toMatch(/[A-Za-z]:[\\/]/);

    const ledgerHome = await mkdtemp(path.join(os.tmpdir(), "agentyear-ledger-year-"));
    tempDirs.push(ledgerHome);
    const agentyearHome = path.join(ledgerHome, "agentyear");
    const snapExit = await runCli(["snapshot", "--quiet", "--year", "2026"], {
      ...ctx.io,
      homeDir: ledgerHome,
      env: { ...ctx.io.env, AGENTYEAR_HOME: agentyearHome },
    });
    expect(snapExit).toBe(0);

    const hostId = (await readFile(path.join(agentyearHome, "host-id"), "utf8")).trim();
    const ledgerDir = path.join(agentyearHome, "ledger", "v1", hostId);
    const archive = await readFile(path.join(ledgerDir, "2026-06.jsonl"), "utf8");
    await writeFile(
      path.join(ledgerDir, "2099-02.jsonl"),
      archive
        .replaceAll('"sessionId":"', '"sessionId":"invalid-day-')
        .replace(/"localDay":"2026-06-\d{2}"/g, '"localDay":"2099-02-30"'),
    );

    let ledgerOut = "";
    const ledgerOpened: string[] = [];
    const ledgerExit = await runCli(["--year", "2024"], {
      env: { AGENTYEAR_HOME: agentyearHome },
      homeDir: ledgerHome,
      stdout: (t) => {
        ledgerOut += t;
      },
      stderr: () => {},
      isTTY: false,
      now: new Date("2026-12-06T12:00:00Z"),
      hostTimeZone: "UTC",
      openLaunchFile: (url) => {
        ledgerOpened.push(url);
      },
    });
    expect(ledgerExit).toBe(0);
    expect(ledgerOpened).toEqual([]);
    expect(ledgerOut).toContain("2026");
    expect(ledgerOut).toContain("--year 2026");
    expect(ledgerOut).not.toContain("2099");
    expect(ledgerOut).not.toContain(ledgerHome);
  });

  it("still returns a valid RecapReport JSON for --json on an empty home", async () => {
    const emptyHome = await mkdtemp(path.join(os.tmpdir(), "agentyear-empty-json-"));
    tempDirs.push(emptyHome);

    let stdout = "";
    let stderr = "";
    const exitCode = await runCli(["--json", "--year", "2026"], {
      env: {},
      homeDir: emptyHome,
      stdout: (text) => {
        stdout += text;
      },
      stderr: (text) => {
        stderr += text;
      },
      isTTY: false,
      now: new Date("2026-12-06T12:00:00Z"),
      hostTimeZone: "UTC",
    });

    expect(exitCode).toBe(0);
    expect(stderr).toBe("");
    const report = JSON.parse(stdout) as RecapReport;
    expect(report.year).toBe(2026);
    expect(report.sessionCount).toBe(0);
    expect(report.totalTokens).toBe(0);
    expect(report.providers).toEqual([]);
    expect(report.coverage).toEqual([]);
    expect(stdout).not.toContain(emptyHome);
  });

  it("includes Grok Build and Grok Bot from T3_HOME Cursor account cache in --json output without leaking cache secrets", async () => {
    const emptyHome = await mkdtemp(path.join(os.tmpdir(), "agentyear-grok-cli-"));
    tempDirs.push(emptyHome);

    const fixturesRoot = path.resolve("test/fixtures");
    let stdout = "";
    let stderr = "";
    const exitCode = await runCli(["--json", "--year", "2026"], {
      env: {
        AGENTYEAR_HOME: path.join(emptyHome, "agentyear"),
        CLAUDE_CONFIG_DIR: path.join(emptyHome, "no-claude"),
        CODEX_HOME: path.join(emptyHome, "no-codex"),
        OPENCODE_DATA_DIR: path.join(emptyHome, "no-opencode"),
        ANTIGRAVITY_DATA_DIR: path.join(emptyHome, "no-antigravity"),
        T3_HOME: path.join(fixturesRoot, "t3-cursor-account"),
      },
      homeDir: emptyHome,
      stdout: (text) => {
        stdout += text;
      },
      stderr: (text) => {
        stderr += text;
      },
      isTTY: false,
      now: new Date("2026-12-06T12:00:00Z"),
      hostTimeZone: "UTC",
    });

    expect(exitCode).toBe(0);
    expect(stderr).toBe("");

    const report = JSON.parse(stdout) as RecapReport;
    const grokBuild = report.providers.find((p) => p.provider === "grok-build");
    const grokBot = report.providers.find((p) => p.provider === "grok-bot");

    expect(grokBuild).toMatchObject({
      provider: "grok-build",
      sessionCount: 3,
      unpricedSessionCount: 1,
      costUsd: 2,
      cacheSavingsUsd: null,
    });
    expect(grokBot).toMatchObject({
      provider: "grok-bot",
      sessionCount: 1,
      unpricedSessionCount: 0,
      cacheSavingsUsd: null,
    });
    expect(grokBot?.costUsd).toBeCloseTo(0.55, 10);
    expect(stdout).not.toContain("synthetic-cred");
    expect(stdout).not.toContain("synthetic-account-key");
    expect(stdout).not.toContain("synthetic-dedupe");
    expect(stdout).not.toContain(fixturesRoot);
  });
});
