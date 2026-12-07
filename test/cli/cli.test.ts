import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { runCli, sanitizeWarning } from "../../src/cli.js";
import type { RecapReport } from "../../src/domain/types.js";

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
  readonly openUrl?: (url: string) => void;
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
      openUrl: overrides?.openUrl,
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
    expect(output).toContain("3 active days and 4 sessions in 2026.");
    expect(output).toContain("Output tokens");
    expect(output).toContain("Processed:      113.3K   Uncached input 29.1K · Cache read 79.9K");
    expect(output).toContain("Cache write 1.1K · Output 3.3K (incl. 890 reasoning)");
    expect(output).not.toContain("114.2K");
    expect(output).toContain("Est. API value");
    expect(output).toMatch(/Top tools:\s+shell \(5\), edit \(3\), read \(3\)/);
    expect(output).toContain("Top model: gemini-4-neon-high (39.0%)");
    expect(output).toContain("Coverage (share of output tokens)");
    const coverageRows = output
      .split("Coverage (share of output tokens)")[1]!
      .split("\n")
      .flatMap((line) => {
        const row = /^  (\S+)\s+(\d+\.\d)%/.exec(line);
        return row ? [`${row[1]} ${row[2]}%`] : [];
      });
    expect(coverageRows).toEqual([
      "antigravity 39.0%",
      "codex 27.0%",
      "opencode 18.0%",
      "claude 15.9%",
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
    expect(ctx.getStdout()).toContain("Longest session: 35m (claude/claude-sonnet-4-6)");
    const expectedLongest = {
      sessionId: "resumed",
      durationMs: 35 * 60_000,
    };
    expect((await recap(io)).longestSession).toMatchObject(expectedLongest);

    expect(await runCli(["snapshot", "--quiet"], io)).toBe(0);
    const hostId = (await readFile(path.join(agentyearHome, "host-id"), "utf8")).trim();
    const ledgerFile = path.join(agentyearHome, "ledger", "v1", hostId, "2026-06.jsonl");
    const legacy: Record<string, unknown> = JSON.parse(await readFile(ledgerFile, "utf8"));
    const correctedEnd = legacy["endedAtUtc"];
    expect(correctedEnd).toBe("2026-06-15T12:30:00.000Z");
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
    });
    expect(await runCli(["snapshot", "--quiet"], io)).toBe(0);
    expect(await recap(ledgerOnlyIo)).toMatchObject({
      sessionCount: 1,
      costUsd: 2.5,
      cacheSavingsUsd: 0.25,
      longestSession: expectedLongest,
    });
    expect(JSON.parse(await readFile(ledgerFile, "utf8"))).toMatchObject({
      endedAtUtc: correctedEnd,
      activeDurationMs: 35 * 60_000,
      pricingVersion: "archived-rates",
    });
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

  it("starts loopback studio server and opens URL when --no-open is not set", async () => {
    const openedUrls: string[] = [];
    const ctx = await createFixtureIo({
      openUrl: (url) => {
        openedUrls.push(url);
      },
      keepAlive: false,
    });

    const exitCode = await runCli(["--year", "2026"], ctx.io);

    expect(exitCode).toBe(0);
    expectOnlySanitizedWarnings(ctx.getStderr(), ctx.fixturesRoot);
    expect(openedUrls).toHaveLength(1);
    expect(openedUrls[0]).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
    expect(ctx.getStdout()).toContain(openedUrls[0]!);
  });

  it("handles --help, --version, and invalid arguments with appropriate exit codes", async () => {
    const helpCtx = await createFixtureIo();
    expect(await runCli(["--help"], helpCtx.io)).toBe(0);
    expect(helpCtx.getStdout()).toContain("Usage: agentyear");
    expect(helpCtx.getStderr()).toBe("");

    const versionCtx = await createFixtureIo();
    expect(await runCli(["--version"], versionCtx.io)).toBe(0);
    expect(versionCtx.getStdout().trim()).toBe("agentyear 0.1.0");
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
  });

  it("runs keep --dry-run, keep --yes --hook, snapshot --quiet, recovers pruned sessions from ledger, and reverts cleanly on --uninstall", async () => {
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
        },
        getStdout: () => stdoutBuf,
        getStderr: () => stderrBuf,
      };
    };

    // 1. Dry-run plans edits without modifying settings.json
    const dryRun = makeIo();
    expect(await runCli(["keep", "--dry-run", "--hook"], dryRun.io)).toBe(0);
    expect(dryRun.getStdout()).toContain("Dry run complete");
    const afterDryRun = JSON.parse(await readFile(claudeSettingsPath, "utf8")) as Record<string, unknown>;
    expect(afterDryRun["cleanupPeriodDays"]).toBe(30);

    // 2. Apply keep --yes --hook and archive fixtures into ledger
    const apply = makeIo();
    expect(await runCli(["keep", "--yes", "--hook"], apply.io)).toBe(0);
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
        openUrl: (url) => {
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
      "Antigravity",
      "T3 Code scan cache",
    ]) {
      expect(defaultRun.stdout).toContain(agent);
    }
    for (const envVar of [
      "CLAUDE_CONFIG_DIR",
      "CODEX_HOME",
      "OPENCODE_DATA_DIR",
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
      T3_HOME: path.join(externalDir, "t3"),
    });
    expect(overrideRun.exitCode).toBe(0);
    expect(overrideRun.openedUrls).toEqual([]);
    expect(overrideRun.stdout).toContain("    $CLAUDE_CONFIG_DIR/projects\n    $CLAUDE_CONFIG_DIR\n");
    expect(overrideRun.stdout).toContain("    $CODEX_HOME/archived_sessions\n    $CODEX_HOME\n");
    expect(overrideRun.stdout).toContain("    $OPENCODE_DATA_DIR\n");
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
      openUrl: (url) => {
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
      openUrl: (url) => {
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
});
