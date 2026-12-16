import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, it } from "vitest";
import { runCli } from "../../src/cli.js";
import type { RecapReport } from "../../src/domain/types.js";

const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

// UTC-3 all year, so 02:30Z is still the previous local day.
const ZONE = "America/Argentina/Buenos_Aires";

async function fixture() {
  const homeDir = await mkdtemp(path.join(os.tmpdir(), "agentyear-daily-"));
  tempDirs.push(homeDir);
  const codexHome = path.join(homeDir, "codex");
  const agentyearHome = path.join(homeDir, "agentyear");
  const rolloutDir = path.join(codexHome, "sessions");
  await mkdir(rolloutDir, { recursive: true });
  await mkdir(path.join(homeDir, "opencode"));

  async function run(args: string[]) {
    let output = "";
    expect(await runCli(args, {
      homeDir,
      env: { CODEX_HOME: codexHome, OPENCODE_DATA_DIR: path.join(homeDir, "opencode"), AGENTYEAR_HOME: agentyearHome },
      hostTimeZone: ZONE,
      now: new Date("2026-12-06T12:00:00Z"),
      stdout: (text) => { output += text; },
      stderr: () => {},
      isTTY: false,
    })).toBe(0);
    return output;
  }
  async function ledgerFile(month: string) {
    const host = (await readFile(path.join(agentyearHome, "host-id"), "utf8")).trim();
    return path.join(agentyearHome, "ledger", "v1", host, `${month}.jsonl`);
  }
  return {
    homeDir, codexHome, rolloutDir, run, ledgerFile,
    recap: async (): Promise<RecapReport> => JSON.parse(await run(["--json", "--year", "2026"])),
  };
}

function line(timestamp: string, type: string, payload: unknown) {
  return JSON.stringify({ timestamp, type, payload });
}

/** A Codex rollout whose turns each report `output` tokens at `at`. */
async function codexRollout(dir: string, id: string, turns: readonly { at: string; output: number }[], parentId?: string) {
  await writeFile(path.join(dir, `${id}.jsonl`), [
    line(turns[0]!.at, "session_meta", {
      id, cwd: "/private/synthetic-repo", model: "gpt-5-codex", source: "vscode", parent_thread_id: parentId,
    }),
    ...turns.map((turn) => line(turn.at, "event_msg", {
      type: "token_count", info: { last_token_usage: { input_tokens: 0, output_tokens: turn.output } },
    })),
  ].join("\n"));
}

it("puts a session resumed after local midnight on the day each turn happened, live and from the ledger", async () => {
  const ctx = await fixture();
  await codexRollout(ctx.rolloutDir, "resumed", [
    { at: "2026-06-13T02:30:00Z", output: 10_000 }, // Jun 12, 23:30 local
    { at: "2026-06-13T03:30:00Z", output: 500_000 }, // Jun 13, 00:30 local
  ]);

  const expected = {
    totalTokens: 510_000,
    dailyAttribution: { attributedTokens: 510_000, unattributedTokens: 0, attributedDays: 2 },
    dailyPeak: {
      localDay: "2026-06-13", totalTokens: 500_000, typicalDayTokens: null, ratio: null,
      comparableDays: 2, qualifier: "record",
    },
  };
  const live = await ctx.recap();
  expect(live).toMatchObject(expected);
  const daily = live.providers[0]!.dailyTokens;
  expect([daily[162], daily[163]]).toEqual([10_000, 500_000]); // Jun 12 and Jun 13
  expect(live.byWeek.reduce((sum, week) => sum + week.totalTokens, 0)).toBe(510_000);

  await ctx.run(["snapshot", "--quiet"]);
  const [row] = (await readFile(await ctx.ledgerFile("2026-06"), "utf8")).trim().split("\n").map((r) => JSON.parse(r));
  expect(row.dailyTokens).toEqual({ "2026-06-12": 10_000, "2026-06-13": 500_000 });
  await rm(path.join(ctx.rolloutDir, "resumed.jsonl"));
  expect(await ctx.recap()).toMatchObject(expected);
});

it("puts a subagent's usage on the later day it ran, and counts a session seen by several sources once", async () => {
  const ctx = await fixture();
  await codexRollout(ctx.rolloutDir, "root", [{ at: "2026-06-12T15:00:00Z", output: 40_000 }]);
  await codexRollout(ctx.rolloutDir, "child", [{ at: "2026-06-14T15:00:00Z", output: 90_000 }], "root");
  // T3 Code's cache saw the same child turn.
  const userdata = path.join(ctx.homeDir, ".t3", "userdata");
  await mkdir(userdata, { recursive: true });
  await writeFile(path.join(userdata, "usage-scan-cache-v18.json"), JSON.stringify({
    version: 18,
    models: ["gpt-5-codex"],
    sessions: ["child"],
    coveredSince: { codex: Date.parse("2026-06-01T00:00:00Z") },
    files: {
      [path.join(ctx.rolloutDir, "child.jsonl")]: {
        p: "codex", r: [[Date.parse("2026-06-14T15:00:00Z"), 0, 0, 0, 0, 0, 90_000, 0]],
      },
    },
  }));
  // And the ledger holds an earlier snapshot of both.
  await ctx.run(["snapshot", "--quiet"]);

  const report = await ctx.recap();
  expect(report).toMatchObject({
    sessionCount: 1,
    totalTokens: 130_000,
    dailyAttribution: { attributedTokens: 130_000, unattributedTokens: 0, attributedDays: 2 },
    dailyPeak: { localDay: "2026-06-14", totalTokens: 90_000, comparableDays: 2 },
  });
  const daily = report.providers[0]!.dailyTokens;
  expect([daily[162], daily[163], daily[164]]).toEqual([40_000, 0, 90_000]);
});

it("counts legacy ledger rows without daily detail as unattributed and qualifies the peak", async () => {
  const ctx = await fixture();
  await codexRollout(ctx.rolloutDir, "legacy", [{ at: "2026-03-10T15:00:00Z", output: 700_000 }]);
  await ctx.run(["snapshot", "--quiet"]);
  const ledger = await ctx.ledgerFile("2026-03");
  const rows = (await readFile(ledger, "utf8")).trim().split("\n").map((r) => JSON.parse(r));
  // A row written before daily detail existed.
  await writeFile(ledger, rows.map(({ dailyTokens: _dropped, ...row }) => JSON.stringify(row)).join("\n") + "\n");
  await rm(path.join(ctx.rolloutDir, "legacy.jsonl"));
  await codexRollout(ctx.rolloutDir, "dated", [{ at: "2026-06-12T15:00:00Z", output: 30_000 }]);

  const report = await ctx.recap();
  expect(report).toMatchObject({
    sessionCount: 2,
    totalTokens: 730_000,
    dailyAttribution: { attributedTokens: 30_000, unattributedTokens: 700_000, attributedDays: 1 },
    dailyPeak: { localDay: "2026-06-12", totalTokens: 30_000, qualifier: "highest-observed" },
  });
  const daily = report.providers[0]!.dailyTokens;
  expect(daily.reduce((sum, tokens) => sum + tokens, 0)).toBe(730_000);
  expect(daily[68]).toBe(700_000); // Mar 10, the legacy session's start day
});

/** Rewrites a month of the ledger as rows written before daily detail existed. */
async function stripDailyTokens(ledger: string) {
  const rows = (await readFile(ledger, "utf8")).trim().split("\n").map((r) => JSON.parse(r));
  await writeFile(ledger, rows.map(({ dailyTokens: _dropped, ...row }) => JSON.stringify(row)).join("\n") + "\n");
}

it("fills in a legacy ledger row's days on the next snapshot, so the peak stays dated after the transcript is gone", async () => {
  const ctx = await fixture();
  await codexRollout(ctx.rolloutDir, "upgraded", [{ at: "2026-03-10T15:00:00Z", output: 700_000 }]);
  await ctx.run(["snapshot", "--quiet"]);
  const ledger = await ctx.ledgerFile("2026-03");
  await stripDailyTokens(ledger);
  const before = (await readFile(ledger, "utf8")).trim();

  await ctx.run(["snapshot", "--quiet"]);
  const [row] = (await readFile(ledger, "utf8")).trim().split("\n").map((r) => JSON.parse(r));
  const { dailyTokens, ...rest } = row;
  expect(dailyTokens).toEqual({ "2026-03-10": 700_000 });
  expect(rest).toEqual(JSON.parse(before)); // totals and costs untouched

  await rm(path.join(ctx.rolloutDir, "upgraded.jsonl"));
  expect(await ctx.recap()).toMatchObject({
    dailyAttribution: { attributedTokens: 700_000, unattributedTokens: 0 },
    dailyPeak: { localDay: "2026-03-10", totalTokens: 700_000, qualifier: "record" },
  });
});

it("keeps the dated peak when T3 Code's cache dates a session the ledger archived without days", async () => {
  const ctx = await fixture();
  const at = "2026-03-10T15:00:00Z";
  await codexRollout(ctx.rolloutDir, "cached", [{ at, output: 700_000 }]);
  await ctx.run(["snapshot", "--quiet"]);
  await stripDailyTokens(await ctx.ledgerFile("2026-03"));
  await rm(path.join(ctx.rolloutDir, "cached.jsonl"));
  const userdata = path.join(ctx.homeDir, ".t3", "userdata");
  await mkdir(userdata, { recursive: true });
  await writeFile(path.join(userdata, "usage-scan-cache-v18.json"), JSON.stringify({
    version: 18,
    models: ["gpt-5-codex"],
    sessions: ["cached"],
    coveredSince: { codex: Date.parse("2026-01-01T00:00:00Z") },
    files: {
      [path.join(ctx.rolloutDir, "cached.jsonl")]: { p: "codex", r: [[Date.parse(at), 0, 0, 0, 0, 0, 700_000, 0]] },
    },
  }));

  expect(await ctx.recap()).toMatchObject({
    sessionCount: 1,
    totalTokens: 700_000,
    dailyAttribution: { attributedTokens: 700_000, unattributedTokens: 0 },
    dailyPeak: { localDay: "2026-03-10", totalTokens: 700_000 },
  });
});
