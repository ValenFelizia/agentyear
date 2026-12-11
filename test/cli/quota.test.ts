import { cp, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { runCli } from "../../src/cli.js";
import type { QuotaReport } from "../../src/domain/quota.js";

const RESETS_AT = Date.parse("2026-10-12T00:00:00Z") / 1000;

let home: string;

beforeEach(async () => {
  home = await mkdtemp(path.join(os.tmpdir(), "agentyear-quota-"));
});

afterEach(async () => {
  await rm(home, { recursive: true, force: true });
});

interface Turn {
  readonly time: string;
  readonly usedPercent: number;
}

// Every turn spends 1M uncached input tokens, $3 on gpt-6.1-sol.
async function writeRollout(
  dir: string,
  session: { id: string; model: string; planType: string | null; turns: readonly Turn[] },
): Promise<void> {
  const at = (time: string) => `2026-10-06T${time}:00.000Z`;
  const start = at(session.turns[0]!.time);
  const lines = [
    { timestamp: start, type: "session_meta", payload: { id: session.id, cwd: "/work/secret-quota-repo" } },
    { timestamp: start, type: "turn_context", payload: { model: session.model } },
    ...session.turns.map(({ time, usedPercent }, index) => ({
      timestamp: at(time),
      type: "event_msg",
      payload: {
        type: "token_count",
        info: {
          last_token_usage: { input_tokens: 1_000_000, output_tokens: 0 },
          total_token_usage: { input_tokens: 1_000_000 * (index + 1), output_tokens: 0 },
        },
        rate_limits: {
          limit_id: "codex",
          plan_type: session.planType,
          primary: { used_percent: 99, window_minutes: 300, resets_at: RESETS_AT },
          secondary: { used_percent: usedPercent, window_minutes: 10_080, resets_at: RESETS_AT },
        },
      },
    })),
  ];
  await mkdir(dir, { recursive: true });
  await writeFile(
    path.join(dir, `rollout-2026-10-06T00-00-00-${session.id}.jsonl`),
    lines.map((line) => JSON.stringify(line)).join("\n"),
  );
}

async function runQuota(...args: string[]): Promise<{ stdout: string; stderr: string }> {
  let stdout = "";
  let stderr = "";
  const exitCode = await runCli(["quota", ...args], {
    env: { CODEX_HOME: path.join(home, "codex"), AGENTYEAR_HOME: path.join(home, "agentyear") },
    homeDir: home,
    stdout: (text) => { stdout += text; },
    stderr: (text) => { stderr += text; },
    isTTY: false,
    now: new Date("2026-12-09T12:00:00Z"),
    hostTimeZone: "UTC",
  });
  expect(exitCode, stderr).toBe(0);
  return { stdout, stderr };
}

const sessions = () => path.join(home, "codex", "sessions");

async function writeMeasuredWeek(): Promise<void> {
  await writeRollout(sessions(), {
    id: "main",
    model: "gpt-6.1-sol",
    planType: "plus",
    turns: [
      { time: "10:00", usedPercent: 0 },
      { time: "10:10", usedPercent: 10 },
      { time: "10:20", usedPercent: 20 },
      { time: "10:30", usedPercent: 30 },
      { time: "12:00", usedPercent: 50 },
    ],
  });
}

it("values a full week from the spend and meter rise between nearby turns", async () => {
  await writeMeasuredWeek();
  await cp(sessions(), path.join(home, "codex", "archived_sessions"), { recursive: true });
  // A parallel session with an older reading, no plan and a model without a price.
  await writeRollout(sessions(), {
    id: "review",
    model: "codex-auto-review",
    planType: null,
    turns: [{ time: "10:25", usedPercent: 5 }],
  });

  const { stdout } = await runQuota("--json");
  const report = JSON.parse(stdout) as QuotaReport;

  expect(report.turns).toBe(6);
  expect(report.incomplete).toBe(false);
  expect(report.weeks).toHaveLength(1);
  expect(report.weeks[0]).toMatchObject({
    firstDay: "2026-10-06",
    planType: "plus",
    measuredPercent: 30,
    unmeasuredPercent: 20,
    unpricedTurns: 1,
    topModel: { model: "gpt-6.1-sol", share: 1 },
  });
  expect(report.weeks[0]!.apiValueUsd).toBeCloseTo(9);
  expect(report.weeks[0]!.fullWeekUsd).toBeCloseTo(30);
  expect(report.byModel).toHaveLength(1);
  expect(stdout).not.toContain("secret-quota-repo");
  expect(stdout).not.toContain("rollout-");

  const text = (await runQuota()).stdout;
  expect(text).toMatch(/2026-10-06\s+plus\s+30%\s+20%\s+\$30\+\s+gpt-6\.1-sol 100%/);
  expect(text).not.toContain("too low");
});

it("says the estimates can be too low when a log cannot be read", async () => {
  await writeMeasuredWeek();
  await writeFile(path.join(sessions(), "rollout-2026-10-06T00-00-00-broken.jsonl.zst"), "not zstd");

  expect((JSON.parse((await runQuota("--json")).stdout) as QuotaReport).incomplete).toBe(true);
  expect((await runQuota()).stdout).toContain("estimates can be too low");
});

it("gives no estimate when the meter barely moved", async () => {
  await writeRollout(sessions(), {
    id: "short",
    model: "gpt-6.1-sol",
    planType: "plus",
    turns: [{ time: "10:00", usedPercent: 0 }, { time: "10:10", usedPercent: 19 }],
  });

  const { stdout } = await runQuota();
  expect(stdout).toContain("too little to estimate a full week");
  expect(stdout).not.toContain("$");
});
