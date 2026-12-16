import { mkdir, mkdtemp, readFile, rm, utimes, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, expect, it } from "vitest";
import { codexAdapter } from "../../src/adapters/codex.js";
import { runCli } from "../../src/cli.js";
import type { RecapReport } from "../../src/domain/types.js";

const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function fixture(hostTimeZone = "UTC") {
  const homeDir = await mkdtemp(path.join(os.tmpdir(), "agentyear-subagents-"));
  tempDirs.push(homeDir);
  const codexHome = path.join(homeDir, "codex");
  const openCodeHome = path.join(homeDir, "opencode");
  const agentyearHome = path.join(homeDir, "agentyear");
  const rolloutDir = path.join(codexHome, "sessions");
  await mkdir(rolloutDir, { recursive: true });
  await mkdir(openCodeHome);

  async function run(args: string[]) {
    let output = "";
    expect(await runCli(args, {
      homeDir,
      env: { CODEX_HOME: codexHome, OPENCODE_DATA_DIR: openCodeHome, AGENTYEAR_HOME: agentyearHome },
      hostTimeZone,
      now: new Date("2026-12-06T12:00:00Z"),
      stdout: (text) => { output += text; },
      stderr: () => {},
      isTTY: false,
    })).toBe(0);
    return output;
  }
  return {
    codexHome, openCodeHome, agentyearHome, rolloutDir, run,
    recap: async (year = "2026"): Promise<RecapReport> => JSON.parse(await run(["--json", "--year", year])),
  };
}

function line(timestamp: string, type: string, payload: unknown) {
  return JSON.stringify({ timestamp, type, payload });
}

async function codexRun(input: {
  readonly dir: string;
  readonly id: string;
  readonly parentId?: string;
  readonly source: unknown;
  readonly times: readonly [string, string, ...string[]];
  readonly output: number;
  readonly model: string;
  readonly messageAtStart?: boolean;
}) {
  const [start, firstActivity, ...moreActivity] = input.times;
  await writeFile(path.join(input.dir, `${input.id}.jsonl`), [
    line(start, "session_meta", {
      id: input.id, cwd: "/private/synthetic-repo", model: input.model,
      source: input.source, parent_thread_id: input.parentId,
    }),
    ...(input.messageAtStart ? [line(start, "event_msg", { type: "agent_message" })] : []),
    line(firstActivity, "response_item", { type: "function_call", name: "read_file" }),
    line(firstActivity, "event_msg", { type: "token_count", info: {
      last_token_usage: { input_tokens: 10, output_tokens: input.output },
    } }),
    ...moreActivity.map((time) => line(time, "response_item", { type: "reasoning" })),
  ].join("\n"));
}

it("archives cache usage with native ancestry and reports both sources for a mixed family", async () => {
  const ctx = await fixture();
  const start = "2026-06-12T01:00:00Z";
  await codexRun({
    dir: ctx.rolloutDir, id: "root", model: "gpt-5-codex", output: 100,
    source: "vscode", times: [start, "2026-06-12T01:01:00Z"],
  });
  const child = path.join(ctx.rolloutDir, "child.jsonl");
  await writeFile(child, line(start, "session_meta", { id: "child", parent_thread_id: "root" }));
  const userdata = path.join(path.dirname(ctx.codexHome), ".t3", "userdata");
  await mkdir(userdata, { recursive: true });
  const cache = path.join(userdata, "usage-scan-cache-v18.json");
  await writeFile(cache, JSON.stringify({
    version: 18,
    models: ["gpt-5-codex"],
    sessions: ["child"],
    coveredSince: { codex: Date.parse(start) },
    files: { [child]: { p: "codex", r: [[Date.parse(start), 0, 0, 10, 0, 0, 30, 0]] } },
  }));

  const live = await ctx.recap();
  await ctx.run(["snapshot", "--quiet"]);
  await rm(cache);
  await rm(child);
  expect(await ctx.recap()).toMatchObject({ sessionCount: 1, totals: { outputTokens: 130 } });
  expect(live.providers[0]?.coverage).toMatchObject({
    sources: ["codex", "t3-cache"], partial: true,
  });
});

it("counts the next day's child activity live and from the compacted ledger", async () => {
  const ctx = await fixture();
  const start = "2026-06-12T01:00:00Z";
  const root = {
    dir: ctx.rolloutDir, id: "root", model: "gpt-5-codex", output: 100,
    source: "vscode", times: [start, "2026-06-12T01:01:00Z"],
  } as const;
  await codexRun(root);
  const child = (id: string) => line(start, "session_meta", { id, parent_thread_id: "root" });
  await writeFile(path.join(ctx.rolloutDir, "metadata-only.jsonl"), child("metadata-only"));
  await writeFile(path.join(ctx.rolloutDir, "activity-only.jsonl"), [
    child("activity-only"),
    line("2026-06-13T01:03:00Z", "response_item", { type: "reasoning" }),
    line("2026-06-13T01:05:00Z", "response_item", { type: "reasoning" }),
  ].join("\n"));

  const expected = {
    sessionCount: 1, totals: { outputTokens: 100 }, activeDays: 2, longestStreakDays: 2,
    longestSession: { sessionId: "root", durationMs: 2 * 60_000 },
    longestStretch: { sessionId: "root", durationMs: 2 * 60_000 },
  };
  expect(await ctx.recap()).toMatchObject(expected);
  await ctx.run(["snapshot", "--quiet"]);
  const host = (await readFile(path.join(ctx.agentyearHome, "host-id"), "utf8")).trim();
  const ledger = path.join(ctx.agentyearHome, "ledger", "v1", host, "2026-06.jsonl");
  const rows = (await readFile(ledger, "utf8")).trim().split("\n").map((row) => JSON.parse(row));
  expect(rows.map((row) => row.sessionId)).toEqual(["root"]);
  await rm(path.join(ctx.rolloutDir, "metadata-only.jsonl"));
  await rm(path.join(ctx.rolloutDir, "activity-only.jsonl"));
  expect(await ctx.recap()).toMatchObject(expected);
  await codexRun({ ...root, output: 101 });
  await ctx.run(["snapshot", "--quiet"]);
  await rm(path.join(ctx.rolloutDir, "root.jsonl"));
  expect(await ctx.recap()).toMatchObject({ ...expected, totals: { outputTokens: 101 } });
});

it("reports the longest connected stretch of a resumed session with overlapping subagent activity", async () => {
  const ctx = await fixture();
  const model = "gpt-5-codex";
  await codexRun({
    dir: ctx.rolloutDir, id: "root", model, output: 100, source: "vscode",
    times: [
      "2026-06-12T12:00:00Z", "2026-06-12T12:00:00Z", "2026-06-12T12:10:00Z",
      "2026-06-14T12:00:00Z", "2026-06-14T12:25:00Z", "2026-06-14T13:05:00Z", "2026-06-14T13:10:00Z",
      "2026-06-18T12:00:00Z", "2026-06-18T12:20:00Z",
    ],
  });
  await codexRun({
    dir: ctx.rolloutDir, id: "child", parentId: "root", model, output: 30,
    source: { subagent: { thread_spawn: { parent_thread_id: "root" } } },
    times: ["2026-06-14T12:20:00Z", "2026-06-14T12:20:00Z", "2026-06-14T12:35:00Z"],
  });

  const session = {
    sessionId: "root", provider: "codex", primaryModel: model, localDay: "2026-06-12", outputTokens: 130,
  };
  const expected = {
    sessionCount: 1,
    longestSession: { ...session, durationMs: 100 * 60_000 },
    longestStretch: { ...session, durationMs: 70 * 60_000 },
  };
  expect(await ctx.recap()).toMatchObject(expected);
  expect(await ctx.run(["--year", "2026", "--no-open"])).toContain(`Longest stretch: 1h 10m (codex/${model})`);

  await ctx.run(["snapshot", "--quiet"]);
  await rm(path.join(ctx.rolloutDir, "root.jsonl"));
  await rm(path.join(ctx.rolloutDir, "child.jsonl"));
  expect(await ctx.recap()).toMatchObject(expected);

  await codexRun({
    dir: ctx.rolloutDir, id: "single-stretch", model, output: 20, source: "vscode",
    times: [
      "2026-06-20T12:00:00Z", "2026-06-20T12:00:00Z", "2026-06-20T12:30:00Z",
      "2026-06-20T13:00:00Z", "2026-06-20T13:15:00Z",
    ],
  });
  expect(await ctx.recap()).toMatchObject({
    longestSession: expected.longestSession,
    longestStretch: { sessionId: "single-stretch", durationMs: 75 * 60_000 },
  });
});

it("counts both sides of local midnight and preserves start-day output attribution", async () => {
  const ctx = await fixture("America/Buenos_Aires");
  await codexRun({
    dir: ctx.rolloutDir, id: "midnight", model: "gpt-5-codex", output: 100,
    source: "vscode", times: ["2026-05-01T02:55:00Z", "2026-05-01T02:55:00Z", "2026-05-01T03:05:00Z"],
  });
  const report = await ctx.recap();
  expect(report).toMatchObject({
    sessionCount: 1, activeDays: 2, longestStreakDays: 2,
    dateSpan: { earliestDay: "2026-04-30", latestDay: "2026-05-01" },
    dailyPeak: { localDay: "2026-04-30", totalTokens: 110 },
  });
  expect(report.monthlyOutputTokens.slice(3, 5)).toEqual([100, 0]);
});

it("bridges a streak from a midnight span to a legacy ledger day", async () => {
  const ctx = await fixture();
  const run = { dir: ctx.rolloutDir, model: "gpt-5-codex", output: 100, source: "vscode" };
  await codexRun({
    ...run, id: "legacy", times: ["2026-06-14T01:00:00Z", "2026-06-14T01:00:00Z"],
  });
  await ctx.run(["snapshot", "--quiet"]);
  const host = (await readFile(path.join(ctx.agentyearHome, "host-id"), "utf8")).trim();
  const ledger = path.join(ctx.agentyearHome, "ledger", "v1", host, "2026-06.jsonl");
  const row = JSON.parse(await readFile(ledger, "utf8"));
  delete row.run;
  await writeFile(ledger, JSON.stringify(row) + "\n");
  await rm(path.join(ctx.rolloutDir, "legacy.jsonl"));
  expect(await ctx.recap()).toMatchObject({ activeDays: 1, dateSpan: { earliestDay: "2026-06-14" } });

  await codexRun({
    ...run, id: "bridge", times: ["2026-06-12T23:55:00Z", "2026-06-12T23:55:00Z", "2026-06-13T00:05:00Z"],
  });
  expect(await ctx.recap()).toMatchObject({ sessionCount: 2, activeDays: 3, longestStreakDays: 3 });

  await Promise.all(Array.from({ length: 28 }, (_, index) => {
    const time = new Date(Date.UTC(2026, 5, 15 + index, 12)).toISOString();
    return codexRun({ ...run, id: `streak-${index}`, times: [time, time] });
  }));
  const evidence = (await ctx.recap()).persona.evidence;
  if (evidence.kind !== "streak-grid") throw new Error("Missing streak grid");
  expect(evidence.streakEndIndex - evidence.streakStartIndex + 1).toBe(31);
  expect(evidence.dailyOutputTokens.slice(162, 165)).toEqual([100, null, 100]);
  expect(evidence.dailyActive?.slice(162, 165)).toEqual([true, true, true]);
});

it("uses span days for multi-agent and weekend signals", async () => {
  const ctx = await fixture();
  for (const day of [12, 14, 15, 16, 17, 18, 19]) {
    const crossesMidnight = day === 12 || day === 19;
    const time = `2026-06-${day}T${crossesMidnight ? "23:55" : "12:00"}:00Z`;
    await codexRun({
      dir: ctx.rolloutDir, id: `codex-${day}`, model: "gpt-5-codex", output: 100, source: "vscode",
      times: crossesMidnight ? [time, time, `2026-06-${day + 1}T00:05:00Z`] : [time, time],
    });
  }
  const claudeDir = path.join(path.dirname(ctx.codexHome), ".claude", "projects", "fixture");
  await mkdir(claudeDir, { recursive: true });
  for (const day of [13, 14, 15, 17, 18]) {
    const id = `claude-${day}`;
    await writeFile(path.join(claudeDir, `${id}.jsonl`), JSON.stringify({
      type: "assistant", sessionId: id, timestamp: `2026-06-${day}T12:00:00Z`,
      message: { id, role: "assistant", model: "claude-sonnet-4-6", usage: { output_tokens: 100 } },
    }));
  }
  const report = await ctx.recap();
  expect(report).toMatchObject({ sessionCount: 12, activeDays: 9 });
  expect(report.personaScores).toEqual(expect.arrayContaining([
    expect.objectContaining({ id: "multi-agent-conductor", value: 5 / 9 }),
    expect.objectContaining({ id: "weekend-warrior", value: 3 / 9 }),
  ]));
  const evidence = report.persona.evidence;
  if (evidence.kind !== "multi-agent-days") throw new Error("Missing multi-agent grid");
  expect(evidence.dailyAgentCounts.slice(162, 171)).toEqual([1, 2, 2, 2, 1, 2, 2, 1, 1]);
});

it("counts archived New Year's activity only inside the recap year", async () => {
  const ctx = await fixture();
  await codexRun({
    dir: ctx.rolloutDir, id: "new-year", model: "gpt-5-codex", output: 100,
    source: "vscode", times: ["2025-12-31T23:55:00Z", "2025-12-31T23:55:00Z", "2026-01-01T00:05:00Z"],
  });
  await ctx.run(["snapshot", "--quiet", "--year", "2025"]);
  await rm(path.join(ctx.rolloutDir, "new-year.jsonl"));
  expect(await ctx.recap("2025")).toMatchObject({
    sessionCount: 1, activeDays: 1, dailyPeak: { localDay: "2025-12-31" },
    dateSpan: { earliestDay: "2025-12-31", latestDay: "2025-12-31" },
  });
  const nextYear = await ctx.recap("2026");
  expect(nextYear).toMatchObject({
    sessionCount: 0, activeDays: 1, totals: { outputTokens: 0 }, dailyPeak: null,
    dateSpan: { earliestDay: "2026-01-01", latestDay: "2026-01-01" },
  });
  const evidence = nextYear.persona.evidence;
  if (evidence.kind !== "day-grid") throw new Error("Missing day grid");
  expect(evidence.dailyOutputTokens.slice(0, 2)).toEqual([null, null]);
  expect(evidence.dailyActive?.slice(0, 2)).toEqual([true, false]);
});

it("dedupes old Codex ledger rows before grouping nested subagents and snapshots their ancestry", async () => {
  const ctx = await fixture();
  const root = "root";
  const guardian = "guardian";
  const spawn = "spawn";
  const model = "gpt-5.3-codex";
  const guardianRun = {
    dir: ctx.rolloutDir, id: guardian, model, output: 20,
    times: ["2026-06-12T01:04:00Z", "2026-06-12T01:04:00Z", "2026-06-12T01:55:00Z"],
  } as const;
  const rootRun = {
    dir: ctx.rolloutDir, id: root, model, output: 100, source: "vscode", messageAtStart: true,
    times: ["2026-06-11T23:59:00Z", "2026-06-12T01:00:00Z", "2026-06-12T01:09:00Z"],
  } as const;
  const spawnRun = {
    dir: ctx.rolloutDir, id: spawn, model: "gpt-5-mini", output: 30,
    source: { subagent: { thread_spawn: { parent_thread_id: guardian } } },
    times: ["2026-06-12T01:07:00Z", "2026-06-12T01:07:00Z", "2026-06-12T01:11:00Z"],
  } as const;

  await codexRun({ ...guardianRun, source: "vscode" });
  await ctx.run(["snapshot", "--quiet"]);
  const host = (await readFile(path.join(ctx.agentyearHome, "host-id"), "utf8")).trim();
  const ledger = path.join(ctx.agentyearHome, "ledger", "v1", host, "2026-06.jsonl");
  const legacy = JSON.parse(await readFile(ledger, "utf8"));
  delete legacy.run;
  legacy.costUsd = 12.5;
  legacy.pricingVersion = "old-rates";
  await writeFile(ledger, JSON.stringify(legacy) + "\n");

  await codexRun({ ...guardianRun, parentId: root, source: { subagent: { other: "guardian" } } });
  await codexRun(rootRun);
  await codexRun(spawnRun);

  const grouped = {
    sessionCount: 1,
    totals: { outputTokens: 150 },
    longestSession: { sessionId: root, durationMs: 11 * 60_000, localDay: "2026-06-11" },
    peakActivityHour: 23,
    peakStartHour: 23,
    topTools: [{ name: "read", calls: 3 }],
  };
  const live = await ctx.recap();
  expect(live).toMatchObject(grouped);
  expect(live.providers[0]?.coverage).toMatchObject({
    provider: "codex", sessionCount: 1, earliestDay: "2026-06-11", latestDay: "2026-06-11",
  });
  expect(live.models.map(({ model, tokens }) => [model, tokens.outputTokens])).toEqual([
    [model, 120], ["gpt-5-mini", 30],
  ]);

  await rm(path.join(ctx.rolloutDir, `${root}.jsonl`));
  expect(await ctx.recap()).toMatchObject({
    sessionCount: 1, totals: { outputTokens: 50 }, longestSession: { sessionId: root, durationMs: 7 * 60_000 },
  });
  await codexRun(rootRun);
  await rm(path.join(ctx.rolloutDir, `${guardian}.jsonl`));
  await rm(path.join(ctx.rolloutDir, `${spawn}.jsonl`));
  expect(await ctx.recap()).toMatchObject({ sessionCount: 2, totals: { outputTokens: 120 } });
  await codexRun({ ...guardianRun, parentId: root, source: { subagent: { other: "guardian" } } });
  await codexRun(spawnRun);
  await ctx.run(["snapshot", "--quiet"]);
  await rm(path.join(ctx.rolloutDir, `${root}.jsonl`));
  await rm(path.join(ctx.rolloutDir, `${guardian}.jsonl`));
  expect(await ctx.recap()).toMatchObject(grouped);
  await rm(path.join(ctx.rolloutDir, `${spawn}.jsonl`));
  const archived = await ctx.recap();
  expect(archived).toMatchObject(grouped);
  expect(archived.costUsd).toBeGreaterThan(12.5);
  const rows = (await readFile(ledger, "utf8")).trim().split("\n").map((row) => JSON.parse(row));
  expect(rows.find((row) => row.sessionId === guardian)).toMatchObject({
    costUsd: 12.5, pricingVersion: "old-rates",
  });
  expect(await readFile(ledger, "utf8")).not.toContain("synthetic-repo");
});

it("groups OpenCode SQLite children and legacy JSON children with a missing or out-of-year root", async () => {
  const ctx = await fixture();
  const db = new DatabaseSync(path.join(ctx.openCodeHome, "opencode.db"));
  const start = Date.parse("2026-08-01T08:00:00Z");
  try {
    db.exec(`
      CREATE TABLE session (id TEXT PRIMARY KEY, parent_id TEXT, time_created INTEGER);
      CREATE TABLE message (session_id TEXT, time_created INTEGER, data TEXT);
    `);
    const session = db.prepare("INSERT INTO session VALUES (?, ?, ?)");
    const message = db.prepare("INSERT INTO message VALUES (?, ?, ?)");
    session.run("sqlite-root", null, start);
    session.run("sqlite-child", "sqlite-root", start + 60_000);
    for (const [id, timestamp, output] of [
      ["sqlite-root", start, 50],
      ["sqlite-child", start + 60_000, 60],
    ] as const) {
      message.run(id, timestamp, JSON.stringify({
        role: "assistant", modelID: "claude-sonnet-4-6",
        time: { created: timestamp, completed: timestamp + 120_000 }, tokens: { output },
      }));
    }
  } finally {
    db.close();
  }
  const sessionDir = path.join(ctx.openCodeHome, "storage", "session");
  const messageDir = path.join(ctx.openCodeHome, "storage", "message");
  await mkdir(sessionDir, { recursive: true });
  await mkdir(messageDir, { recursive: true });
  for (const [id, parentID, timestamp] of [
    ["json-intermediate", "missing-root", Date.parse("2025-12-29T23:50:00Z")],
    ["json-child", "json-intermediate", Date.parse("2026-01-01T08:00:00Z")],
    ["json-sibling", "missing-root", Date.parse("2026-01-01T08:05:00Z")],
  ] as const) {
    await writeFile(path.join(sessionDir, `${id}.json`), JSON.stringify({ id, parentID }));
    await writeFile(path.join(messageDir, `${id}.json`), JSON.stringify({
      sessionID: id, role: "assistant", modelID: "claude-sonnet-4-6",
      time: { created: timestamp, completed: timestamp + 120_000 }, tokens: { output: 10 },
    }));
  }
  const report = await ctx.recap();
  expect(report).toMatchObject({
    sessionCount: 2,
    totals: { outputTokens: 130 },
    longestSession: { sessionId: "missing-root", durationMs: 7 * 60_000 },
  });
  expect(report.providers[0]?.coverage).toMatchObject({
    provider: "opencode", sessionCount: 2, earliestDay: "2026-01-01", latestDay: "2026-08-01",
  });
});

function claudeTranscript(sessionId: string, turns: readonly (readonly [string, number])[]) {
  return turns.map(([timestamp, output], index) => JSON.stringify({
    type: "assistant", sessionId, timestamp,
    message: { id: `${sessionId}-${index}`, role: "assistant", model: "claude-sonnet-4-6", usage: { output_tokens: output } },
  })).join("\n");
}

async function writeClaudeTranscript(ctx: Awaited<ReturnType<typeof fixture>>, name: string, content: string) {
  const claudeDir = path.join(path.dirname(ctx.codexHome), ".claude", "projects", "fixture");
  await mkdir(claudeDir, { recursive: true });
  const transcript = path.join(claudeDir, `${name}.jsonl`);
  await writeFile(transcript, content);
  return transcript;
}

async function writeT3Userdata(ctx: Awaited<ReturnType<typeof fixture>>, name: string, content: unknown) {
  const userdata = path.join(path.dirname(ctx.codexHome), ".t3", "userdata");
  await mkdir(userdata, { recursive: true });
  await writeFile(path.join(userdata, name), JSON.stringify(content));
}

it("counts a session resumed after New Year once per turn's year across the transcript, the T3 cache, and the ledger", async () => {
  const ctx = await fixture();
  const december = ["2026-12-30T12:00:00Z", 100] as const;
  const transcript = await writeClaudeTranscript(ctx, "resumed", claudeTranscript("resumed", [december]));
  await ctx.run(["snapshot", "--quiet"]);
  await writeClaudeTranscript(ctx, "resumed", claudeTranscript("resumed", [december, ["2027-01-02T12:00:00Z", 40]]));
  await writeT3Userdata(ctx, "usage-scan-cache-v18.json", {
    version: 18, models: ["claude-sonnet-4-6"], sessions: ["resumed"],
    files: { january: { p: "claude", r: [[Date.parse("2027-01-02T12:00:00Z"), 0, 0, 0, 0, 0, 40, 0]] } },
  });
  const expectEachYear = async () => {
    expect(await ctx.recap("2026")).toMatchObject({
      sessionCount: 1, totals: { outputTokens: 100 }, dateSpan: { latestDay: "2026-12-30" },
    });
    expect(await ctx.recap("2027")).toMatchObject({
      sessionCount: 1, totals: { outputTokens: 40 }, dateSpan: { earliestDay: "2027-01-02" },
    });
  };
  await expectEachYear();
  await rm(transcript);
  await expectEachYear();
  await ctx.run(["snapshot", "--quiet"]);
  await expectEachYear();
});

it("keeps a session's behavior with its tokens when its first usage lands after midnight on New Year's Eve", async () => {
  const ctx = await fixture();
  await writeClaudeTranscript(ctx, "late", [
    JSON.stringify({ type: "user", sessionId: "late", uuid: "u1", timestamp: "2026-12-31T23:59:00Z" }),
    JSON.stringify({
      type: "assistant", sessionId: "late", timestamp: "2027-01-01T00:01:00Z",
      message: {
        id: "late-0", role: "assistant", model: "claude-sonnet-4-6", usage: { output_tokens: 40 },
        content: [{ type: "tool_use", id: "tool-1", name: "Read" }],
      },
    }),
  ].join("\n"));
  expect(await ctx.recap("2026")).toMatchObject({ sessionCount: 0, totals: { outputTokens: 0 } });
  expect(await ctx.recap("2027")).toMatchObject({
    sessionCount: 1, totals: { outputTokens: 40 }, topTools: [{ name: "read", calls: 1 }],
    longestSession: { sessionId: "late" },
  });
});

it("splits a resumed Codex subagent by year and still groups each year's piece under its root", async () => {
  const ctx = await fixture();
  await codexRun({
    dir: ctx.rolloutDir, id: "root", model: "gpt-5-codex", output: 100,
    source: "vscode", times: ["2026-12-30T12:00:00Z", "2026-12-30T12:01:00Z"],
  });
  const child = path.join(ctx.rolloutDir, "child.jsonl");
  await writeFile(child, [
    line("2026-12-30T12:05:00Z", "session_meta", {
      id: "child", parent_thread_id: "root", model: "gpt-5-codex",
      source: { subagent: { thread_spawn: { parent_thread_id: "root" } } },
    }),
    line("2026-12-30T12:06:00Z", "event_msg", { type: "token_count", info: {
      last_token_usage: { input_tokens: 10, output_tokens: 30 },
    } }),
    line("2027-01-02T12:00:00Z", "event_msg", { type: "token_count", info: {
      last_token_usage: { input_tokens: 10, output_tokens: 20 },
    } }),
  ].join("\n"));
  const resumedAt = new Date("2027-01-02T12:00:00Z");
  await utimes(child, resumedAt, resumedAt);
  const scan = await codexAdapter.scan({
    roots: [ctx.rolloutDir], sinceUtcMs: Date.UTC(2026, 0, 1), untilUtcMs: Date.UTC(2027, 11, 31),
    hostId: "host", hostTimeZone: "UTC",
  });
  expect(scan.sessions.map((session) => [session.sessionId, session.localDay, session.totals.outputTokens])).toEqual([
    ["root", "2026-12-30", 130], ["root", "2027-01-02", 20],
  ]);
  const expectEachYear = async () => {
    expect(await ctx.recap("2026")).toMatchObject({ sessionCount: 1, totals: { outputTokens: 130 } });
    expect(await ctx.recap("2027")).toMatchObject({ sessionCount: 1, totals: { outputTokens: 20 } });
  };
  await expectEachYear();
  await ctx.run(["snapshot", "--quiet"]);
  await rm(path.join(ctx.rolloutDir, "root.jsonl"));
  await rm(child);
  await expectEachYear();
});

it.each([[[]], [["--year", "2026"]]])("replaces a pre-split ledger row of a session resumed after New Year with its start-year piece (snapshot %j)", async (snapshotArgs: string[]) => {
  const ctx = await fixture();
  const transcript = await writeClaudeTranscript(ctx, "legacy", claudeTranscript("legacy", [
    ["2026-12-30T12:00:00Z", 100], ["2027-01-02T12:00:00Z", 40],
  ]));
  await ctx.run(["snapshot", "--quiet"]);
  const host = (await readFile(path.join(ctx.agentyearHome, "host-id"), "utf8")).trim();
  const ledgerDir = path.join(ctx.agentyearHome, "ledger", "v1", host);
  const december = path.join(ledgerDir, "2026-12.jsonl");
  const split = JSON.parse(await readFile(december, "utf8"));
  const whole = { ...split.totals, outputTokens: 140 };
  await writeFile(december, JSON.stringify({
    ...split, endedAtUtc: "2027-01-02T12:00:00.000Z", totals: whole, models: { [split.primaryModel]: whole },
    costUsd: 99, pricingVersion: "old-rates",
  }) + "\n");
  await rm(path.join(ledgerDir, "2027-01.jsonl"));

  const live = await ctx.recap("2026");
  await ctx.run(["snapshot", "--quiet", ...snapshotArgs]);
  await rm(transcript);
  expect(await ctx.recap("2026")).toMatchObject({ sessionCount: 1, totals: { outputTokens: 100 }, costUsd: live.costUsd });
  expect(await ctx.recap("2027")).toMatchObject({ sessionCount: 1, totals: { outputTokens: 40 } });
  expect(JSON.parse(await readFile(december, "utf8"))).toMatchObject({
    sessionId: "legacy", totals: { outputTokens: 100 }, costUsd: split.costUsd, pricingVersion: split.pricingVersion,
  });
});

it("counts a zero-token reported charge in the year it was billed", async () => {
  const ctx = await fixture();
  const row = (timestamp: string, input: number, output: number, cost: number, key: string) =>
    [Date.parse(timestamp), 0, 1, input, 0, 0, output, cost, key];
  await writeT3Userdata(ctx, "usage-cursor-account-cache-v2.json", {
    version: 2, strings: ["grok-4.7", "billed"],
    accounts: { "api-key:synthetic": {
      accountKey: "synthetic", sinceMs: Date.UTC(2026, 0, 1), untilMs: Date.UTC(2027, 11, 31), fetchedAtMs: Date.UTC(2027, 0, 3),
      records: [row("2026-12-30T12:00:00Z", 1000, 200, 1, "a"), row("2027-01-02T12:00:00Z", 0, 0, 0.5, "b")],
    } },
  });
  const expectEachYear = async () => {
    expect(await ctx.recap("2026")).toMatchObject({ sessionCount: 1, costUsd: 1 });
    expect(await ctx.recap("2027")).toMatchObject({ sessionCount: 1, costUsd: 0.5 });
  };
  await expectEachYear();
  await ctx.run(["snapshot", "--quiet"]);
  await rm(path.join(path.dirname(ctx.codexHome), ".t3"), { recursive: true });
  await expectEachYear();
});

it("counts Codex thread_spawn direct children per year, preserves counts through ledger compaction without child IDs, and leaves legacy rows unknown", async () => {
  const ctx = await fixture();
  const model = "gpt-5-codex";

  // Root 1: 2 direct thread_spawn children (1 with usage, 1 with 0 usage compacted away),
  // 1 guardian non-thread_spawn child, and 1 grandchild spawned by child-a (must NOT count as direct child of root-1).
  await codexRun({
    dir: ctx.rolloutDir, id: "root-1", model, output: 100,
    source: "vscode", times: ["2026-06-12T10:00:00Z", "2026-06-12T10:05:00Z"],
  });
  await codexRun({
    dir: ctx.rolloutDir, id: "child-a", parentId: "root-1", model, output: 30,
    source: { subagent: { thread_spawn: { parent_thread_id: "root-1" } } },
    times: ["2026-06-12T10:06:00Z", "2026-06-12T10:08:00Z"],
  });
  // 0-usage forked direct thread_spawn child that replays its parent's session_meta
  // (with the parent's id and earlier year timestamp): first session_meta must still win
  // so the child counts once in 2026 under its own id rather than colliding with root-1.
  await writeFile(path.join(ctx.rolloutDir, "child-zero-secret.jsonl"), [
    line("2026-06-12T10:07:00Z", "session_meta", {
      id: "child-zero-secret", cwd: "/private/child-path", model,
      timestamp: "2026-06-12T10:07:00Z",
      source: { subagent: { thread_spawn: { parent_thread_id: "root-1" } } },
    }),
    line("2026-06-12T10:07:01Z", "session_meta", {
      id: "root-1", cwd: "/private/root-path", model,
      timestamp: "2025-12-31T23:55:00Z",
      source: "vscode",
    }),
    line("2026-06-12T10:09:00Z", "response_item", { type: "reasoning" }),
  ].join("\n"));
  // Non-thread_spawn subagent (guardian): grouped into root-1, NOT counted as a direct thread_spawn child.
  await codexRun({
    dir: ctx.rolloutDir, id: "guardian-1", parentId: "root-1", model, output: 10,
    source: { subagent: { other: "guardian" } },
    times: ["2026-06-12T10:07:00Z", "2026-06-12T10:08:00Z"],
  });
  // Grandchild of root-1 (direct child of child-a): NOT a direct child of root-1.
  await codexRun({
    dir: ctx.rolloutDir, id: "grandchild-1", parentId: "child-a", model, output: 15,
    source: { subagent: { thread_spawn: { parent_thread_id: "child-a" } } },
    times: ["2026-06-12T10:08:00Z", "2026-06-12T10:09:00Z"],
  });

  // Root 2: started in 2026, resumed in 2027, with a child spawned in 2026 that also resumes in 2027.
  // The child must be counted once in 2026 (its launch localDay) and NOT counted in 2027.
  await writeFile(path.join(ctx.rolloutDir, "root-2.jsonl"), [
    line("2026-12-30T12:00:00Z", "session_meta", { id: "root-2", model, source: "vscode" }),
    line("2026-12-30T12:01:00Z", "event_msg", { type: "token_count", info: { last_token_usage: { input_tokens: 10, output_tokens: 50 } } }),
    line("2027-01-02T12:00:00Z", "event_msg", { type: "token_count", info: { last_token_usage: { input_tokens: 10, output_tokens: 40 } } }),
  ].join("\n"));
  await writeFile(path.join(ctx.rolloutDir, "child-crossyear.jsonl"), [
    line("2026-12-30T12:05:00Z", "session_meta", {
      id: "child-crossyear", model,
      source: { subagent: { thread_spawn: { parent_thread_id: "root-2" } } },
    }),
    line("2026-12-30T12:06:00Z", "event_msg", { type: "token_count", info: { last_token_usage: { input_tokens: 10, output_tokens: 20 } } }),
    line("2027-01-02T12:05:00Z", "event_msg", { type: "token_count", info: { last_token_usage: { input_tokens: 10, output_tokens: 15 } } }),
  ].join("\n"));

  // Root 3: 0 children.
  await codexRun({
    dir: ctx.rolloutDir, id: "root-3", model, output: 80,
    source: "vscode", times: ["2026-06-14T10:00:00Z", "2026-06-14T10:05:00Z"],
  });

  // 18 more roots with 2 children each (total 21 Codex roots in 2026: 19 with >=2 children, 1 with 1, 1 with 0).
  for (let i = 4; i <= 21; i += 1) {
    const day = String((i % 20) + 1).padStart(2, "0");
    await codexRun({
      dir: ctx.rolloutDir, id: `root-${i}`, model, output: 80,
      source: "vscode", times: [`2026-07-${day}T14:00:00Z`, `2026-07-${day}T14:20:00Z`],
    });
    for (let c = 0; c < 2; c += 1) {
      await writeFile(path.join(ctx.rolloutDir, `root-${i}-child-${c}.jsonl`), [
        line(`2026-07-${day}T14:05:00Z`, "session_meta", {
          id: `root-${i}-child-${c}`, model,
          source: { subagent: { thread_spawn: { parent_thread_id: `root-${i}` } } },
        }),
        line(`2026-07-${day}T14:06:00Z`, "response_item", { type: "reasoning" }),
      ].join("\n"));
    }
  }

  const scan = await codexAdapter.scan({
    roots: [ctx.rolloutDir], sinceUtcMs: Date.UTC(2026, 0, 1), untilUtcMs: Date.UTC(2027, 11, 31),
    hostId: "host", hostTimeZone: "UTC",
  });
  expect(scan.sessions.find((s) => s.sessionId === "root-1")?.run?.directChildRunCount).toBe(2);
  expect(scan.sessions.find((s) => s.sessionId === "root-2" && s.localDay.startsWith("2026"))?.run?.directChildRunCount).toBe(1);
  expect(scan.sessions.find((s) => s.sessionId === "root-2" && s.localDay.startsWith("2027"))?.run?.directChildRunCount).toBe(0);
  expect(scan.sessions.find((s) => s.sessionId === "root-3")?.run?.directChildRunCount).toBe(0);

  const live = await ctx.recap("2026");
  expect(live.persona.id).toBe("the-dispatcher");
  expect(live.persona.evidence).toEqual({
    kind: "child-runs-per-session",
    buckets: [
      { label: "0", sessions: 1 },
      { label: "1", sessions: 1 },
      { label: "2–4", sessions: 19 },
      { label: "5+", sessions: 0 },
    ],
    highlightFromIndex: 2,
    measuredSessions: 21,
  });

  // Snapshot compacts 0-usage children away, persists counts only (no compacted child IDs or raw paths).
  await ctx.run(["snapshot", "--quiet"]);
  const host = (await readFile(path.join(ctx.agentyearHome, "host-id"), "utf8")).trim();
  const juneLedger = path.join(ctx.agentyearHome, "ledger", "v1", host, "2026-06.jsonl");
  const juneRaw = await readFile(juneLedger, "utf8");
  expect(juneRaw).not.toContain("child-zero-secret");
  expect(juneRaw).not.toContain("/private/child-path");
  const juneRows = juneRaw.trim().split("\n").map((row) => JSON.parse(row));
  expect(juneRows.find((row) => row.sessionId === "root-1")?.run?.directChildRunCount).toBe(2);
  expect(juneRows.find((row) => row.sessionId === "root-3")?.run?.directChildRunCount).toBe(0);

  // Strip directChildRunCount from root-3 in the ledger to simulate a legacy pre-feature record,
  // delete all rollout files from disk, and verify root-3 stays unknown (NOT 0) while root-1 keeps 2!
  const legacyRows = juneRows.map((row) => {
    if (row.sessionId !== "root-3") return row;
    const { directChildRunCount: _drop, ...runRest } = row.run;
    return { ...row, run: runRest, costUsd: 9.99, pricingVersion: "legacy-rates" };
  });
  await writeFile(juneLedger, `${legacyRows.map((r) => JSON.stringify(r)).join("\n")}\n`);
  await rm(ctx.rolloutDir, { recursive: true, force: true });
  await mkdir(ctx.rolloutDir, { recursive: true });

  const archived = await ctx.recap("2026");
  expect(archived.persona.id).toBe("the-dispatcher");
  expect(archived.persona.evidence).toEqual({
    kind: "child-runs-per-session",
    buckets: [
      { label: "0", sessions: 0 },
      { label: "1", sessions: 1 },
      { label: "2–4", sessions: 19 },
      { label: "5+", sessions: 0 },
    ],
    highlightFromIndex: 2,
    measuredSessions: 20,
  });

  // Rescanning root-3 backfills directChildRunCount: 0 without rewriting historical pricing.
  await codexRun({
    dir: ctx.rolloutDir, id: "root-3", model, output: 80,
    source: "vscode", times: ["2026-06-14T10:00:00Z", "2026-06-14T10:05:00Z"],
  });
  await ctx.run(["snapshot", "--quiet"]);
  const refreshedRows = (await readFile(juneLedger, "utf8")).trim().split("\n").map((row) => JSON.parse(row));
  expect(refreshedRows.find((row) => row.sessionId === "root-3")).toMatchObject({
    costUsd: 9.99,
    pricingVersion: "legacy-rates",
    run: { directChildRunCount: 0 },
  });
});
