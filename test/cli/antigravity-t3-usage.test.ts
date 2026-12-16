import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, it } from "vitest";
import { runCli } from "../../src/cli.js";
import type { RecapReport } from "../../src/domain/types.js";

const WITH_TOKENS = "aaaaaaaa-0000-4000-8000-000000000001";
const WITHOUT_TOKENS = "bbbbbbbb-0000-4000-8000-000000000002";
const LEGACY = "cccccccc-0000-4000-8000-000000000003";

const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function setup() {
  const homeDir = await mkdtemp(path.join(os.tmpdir(), "agentyear-ag-t3-"));
  tempDirs.push(homeDir);
  const userdata = path.join(homeDir, ".t3", "userdata");
  const acp = path.join(userdata, "providers", "antigravity", "profile", "antigravity-acp");
  return { homeDir, userdata, acp, strings: [] as string[] };
}

async function transcript(brainDir: string, sessionId: string, lines: readonly object[]) {
  const logs = path.join(brainDir, sessionId, ".system_generated", "logs");
  await mkdir(logs, { recursive: true });
  await writeFile(path.join(logs, "transcript.jsonl"), lines.map((l) => JSON.stringify(l)).join("\n"));
}

async function writeCache(userdata: string, strings: string[], databases: Record<string, unknown>) {
  await mkdir(userdata, { recursive: true });
  await writeFile(
    path.join(userdata, "usage-antigravity-cache-v1.json"),
    JSON.stringify({ version: 1, strings, databases }),
  );
}

// [tsMs, model, session, uncached, cached, cacheWrite, output, reasoning, copyId, modelId, modelQuality, tsQuality, keys]
function usageRow(
  strings: string[],
  input: {
    ts: string | number; model: string; session: string; uncached: number; cached: number; output: number;
    keys?: string[]; copyId?: string; tsQuality?: number;
  },
) {
  const intern = (value: string) => {
    const index = strings.indexOf(value);
    return index === -1 ? strings.push(value) - 1 : index;
  };
  const keys = input.keys ?? [];
  return [
    typeof input.ts === "number" ? input.ts : Date.parse(input.ts), intern(input.model), intern(input.session),
    input.uncached, input.cached, 0, input.output, 0,
    input.copyId ?? keys[0], 7, input.model ? 4 : 0, input.tsQuality ?? 2, keys,
  ];
}

async function run(homeDir: string, args: string[]) {
  let stdout = "";
  let stderr = "";
  const code = await runCli(args, {
    homeDir,
    env: { AGENTYEAR_HOME: path.join(homeDir, "agentyear") },
    hostTimeZone: "UTC",
    now: new Date("2026-12-06T12:00:00Z"),
    stdout: (text) => { stdout += text; },
    stderr: (text) => { stderr += text; },
    isTTY: false,
  });
  return { code, stdout, stderr };
}

async function antigravityRecap(homeDir: string, year = "2026") {
  const result = await run(homeDir, ["--json", "--year", year]);
  expect(result.code).toBe(0);
  const report = JSON.parse(result.stdout) as RecapReport;
  return { ...result, antigravity: report.providers.find((p) => p.provider === "antigravity") };
}

it("counts Antigravity sessions whose transcripts carry no token usage from T3 Code's usage cache", async () => {
  const { homeDir, userdata, acp, strings } = await setup();

  await transcript(path.join(acp, "brain"), WITH_TOKENS, [
    { type: "USER_INPUT", created_at: "2026-11-20T10:00:00Z" },
    { type: "PLANNER_RESPONSE", created_at: "2026-11-20T10:01:00Z", model: "gemini-4-neon", input_tokens: 100, cache_read_tokens: 900, output_tokens: 50 },
  ]);
  await transcript(path.join(acp, "brain"), WITHOUT_TOKENS, [
    { type: "USER_INPUT", created_at: "2026-10-05T09:00:00Z" },
    { type: "PLANNER_RESPONSE", created_at: "2026-10-05T09:02:00Z" },
  ]);

  const conversations = path.join(acp, "conversations");
  await writeCache(userdata, strings, {
    [path.join(conversations, `${WITH_TOKENS}.db`)]: {
      f: "1:1:1/-", m: [[7, null]],
      c: [usageRow(strings, { ts: "2026-11-20T10:01:00Z", model: "gemini-4-neon", session: WITH_TOKENS, uncached: 100, cached: 900, output: 50, keys: ["antigravity:11:req-a"] })],
    },
    [path.join(conversations, `${WITHOUT_TOKENS}.db`)]: {
      f: "1:1:1/-", m: [[7, null]],
      c: [
        usageRow(strings, { ts: "2026-10-05T09:01:00Z", model: "gemini-4-neon", session: WITHOUT_TOKENS, uncached: 200, cached: 800, output: 40, keys: ["antigravity:11:req-b"] }),
        // The same request logged again as a step with no model: one request, not two.
        usageRow(strings, { ts: "2026-10-05T09:01:30Z", model: "", session: WITHOUT_TOKENS, uncached: 200, cached: 800, output: 40, keys: ["antigravity:11:req-b"] }),
        // Older conversations have no request ids: one step row and two generation rows per request.
        ...["step:1:0", "generation:2:0", "generation:2:1"].map((part) =>
          usageRow(strings, { ts: "2026-10-05T09:02:00Z", model: "gemini-4-neon", session: WITHOUT_TOKENS, uncached: 10, cached: 0, output: 5, copyId: `antigravity:${WITHOUT_TOKENS}:${part}` })),
      ],
    },
  });

  const { antigravity, stdout } = await antigravityRecap(homeDir);
  expect(antigravity?.sessionCount).toBe(2);
  expect(antigravity?.tokens).toEqual({
    uncachedInputTokens: 100 + 200 + 10,
    cachedInputTokens: 900 + 800,
    cacheCreationTokens: 0,
    outputTokens: 50 + 40 + 5,
    reasoningTokens: 0,
  });
  expect(antigravity?.coverage.sources).toEqual(["antigravity", "t3-cache"]);
  expect(stdout).not.toContain(homeDir.replaceAll("\\", "\\\\"));
});

it("counts each request without a request id once, even when two share their counts or a generation spans steps", async () => {
  const { homeDir, userdata, strings } = await setup();
  const row = (part: string, uncached: number, output: number, minute: number) =>
    usageRow(strings, {
      ts: `2026-10-05T09:${String(minute).padStart(2, "0")}:00Z`, model: "gemini-4-neon", session: LEGACY,
      uncached, cached: 0, output, copyId: `antigravity:${LEGACY}:${part}`,
    });
  await writeCache(userdata, strings, {
    [`${LEGACY}.db`]: {
      f: "1:1:1/-", m: [],
      c: [
        row("step:1:0", 10, 5, 1), row("generation:2:0", 10, 5, 1), row("generation:2:1", 10, 5, 1),
        row("step:3:0", 10, 5, 2), row("generation:4:0", 10, 5, 2), row("generation:4:1", 10, 5, 2),
        // One generation across two steps: part 0 is the sum of parts 1 and 2.
        row("step:5:0", 20, 8, 3), row("step:7:0", 30, 9, 4),
        row("generation:6:1", 20, 8, 3), row("generation:6:2", 30, 9, 4), row("generation:6:0", 50, 17, 4),
      ],
    },
  });

  const { antigravity } = await antigravityRecap(homeDir);
  expect(antigravity?.tokens.uncachedInputTokens).toBe(10 + 10 + 50);
  expect(antigravity?.tokens.outputTokens).toBe(5 + 5 + 17);
});

it("skips malformed cache rows and databases and keeps the healthy cache and native sessions", async () => {
  const { homeDir, userdata, acp, strings } = await setup();
  await transcript(path.join(acp, "brain"), WITH_TOKENS, [
    { type: "USER_INPUT", created_at: "2026-11-20T10:00:00Z" },
    { type: "PLANNER_RESPONSE", created_at: "2026-11-20T10:01:00Z", model: "gemini-4-neon", input_tokens: 100, cache_read_tokens: 900, output_tokens: 50 },
  ]);
  const healthy = { model: "gemini-4-neon", session: WITHOUT_TOKENS, uncached: 200, cached: 800, output: 40 };
  await writeCache(userdata, strings, {
    [`${WITHOUT_TOKENS}.db`]: {
      f: "1:1:1/-", m: [],
      c: [
        usageRow(strings, { ...healthy, ts: "2026-10-05T09:01:00Z", keys: ["antigravity:11:req-b"] }),
        usageRow(strings, { ...healthy, ts: "2026-10-05T09:01:00Z", keys: ["antigravity:11:req-c"] }).slice(0, 9),
        usageRow(strings, { ...healthy, ts: 8_640_000_000_000_001, keys: ["antigravity:11:req-d"] }),
      ],
    },
    "broken.db": { f: "1:1:1/-", m: [], c: "not rows" },
  });

  const { antigravity } = await antigravityRecap(homeDir);
  expect(antigravity?.sessionCount).toBe(2);
  expect(antigravity?.tokens.outputTokens).toBe(50 + 40);
  expect(antigravity?.coverage.partial).toBe(true);
  const recap = await run(homeDir, ["--no-open", "--year", "2026"]);
  expect(recap.code).toBe(0);
  expect(recap.stderr).toContain("Skipped 2 malformed row(s) and 1 malformed database(s)");
});

it("keeps raw cache session ids and model names out of the JSON and the ledger", async () => {
  const { homeDir, userdata, strings } = await setup();
  const rawSession = "C:/Users/someone/private-repo/conversations/notes";
  const rawModel = "/home/someone/private-model";
  await writeCache(userdata, strings, {
    "notes.db": {
      f: "1:1:1/-", m: [],
      c: [usageRow(strings, { ts: "2026-10-05T09:01:00Z", model: rawModel, session: rawSession, uncached: 200, cached: 800, output: 40, keys: ["antigravity:11:req-b"] })],
    },
  });

  const { antigravity, stdout } = await antigravityRecap(homeDir);
  expect(antigravity?.sessionCount).toBe(1);
  expect(stdout).not.toContain("private-");

  expect((await run(homeDir, ["snapshot", "--quiet", "--year", "2026"])).code).toBe(0);
  const ledgerDir = path.join(homeDir, "agentyear", "ledger");
  const ledgerFiles = (await readdir(ledgerDir, { recursive: true })).filter((name) => name.endsWith(".jsonl"));
  expect(ledgerFiles.length).toBeGreaterThan(0);
  for (const name of ledgerFiles) {
    expect(await readFile(path.join(ledgerDir, name), "utf8")).not.toContain("private-");
  }
});

it("dates a request by its own timestamp, not a fallback copy's", async () => {
  const { homeDir, userdata, strings } = await setup();
  const copy = { session: LEGACY, uncached: 200, cached: 800, output: 40, keys: ["antigravity:11:req-b"] };
  await writeCache(userdata, strings, {
    [`${LEGACY}.db`]: {
      f: "1:1:1/-", m: [],
      c: [
        usageRow(strings, { ...copy, ts: "2025-12-31T23:00:00Z", model: "", tsQuality: 1 }),
        usageRow(strings, { ...copy, ts: "2026-01-01T09:00:00Z", model: "gemini-4-neon", tsQuality: 2 }),
      ],
    },
  });

  expect((await antigravityRecap(homeDir, "2026")).antigravity?.tokens.outputTokens).toBe(40);
  expect((await antigravityRecap(homeDir, "2025")).antigravity).toBeUndefined();
});

it("keeps the parts of a multi-part generation apart when its step rows are missing", async () => {
  const { homeDir, userdata, strings } = await setup();
  const row = (part: string, uncached: number, output: number) =>
    usageRow(strings, { ts: "2026-10-05T09:02:00Z", model: "gemini-4-neon", session: LEGACY, uncached, cached: 0, output, copyId: `antigravity:${LEGACY}:${part}` });
  await writeCache(userdata, strings, {
    [`${LEGACY}.db`]: { f: "1:1:1/-", m: [[7, null]], c: [row("generation:6:0", 40, 16), row("generation:6:1", 20, 8), row("generation:6:2", 20, 8)] },
  });

  const { antigravity } = await antigravityRecap(homeDir);
  expect(antigravity?.tokens).toMatchObject({ uncachedInputTokens: 40, outputTokens: 16 });
});

it("marks Antigravity coverage partial when another T3 source contributes and this cache is unreadable", async () => {
  const { homeDir, userdata } = await setup();
  await mkdir(userdata, { recursive: true });
  await writeFile(path.join(userdata, "usage-scan-cache-v18.json"), JSON.stringify({
    version: 18, models: ["gemini-4-neon"], sessions: [WITH_TOKENS],
    coveredSince: { antigravity: Date.parse("2025-01-01T00:00:00Z") },
    files: { scanned: { p: "antigravity", r: [[Date.parse("2026-11-20T10:01:00Z"), 0, 0, 100, 900, 0, 50, 0]] } },
  }));
  await writeFile(path.join(userdata, "usage-antigravity-cache-v1.json"), "{ not json");

  const { antigravity } = await antigravityRecap(homeDir);
  expect(antigravity?.sessionCount).toBe(1);
  expect(antigravity?.coverage.partial).toBe(true);
});

it("dates only usage with the request's own timestamp; fallback dates stay in totals but count toward no day", async () => {
  const { homeDir, userdata, acp, strings } = await setup();
  const conversations = path.join(acp, "conversations");
  await writeCache(userdata, strings, {
    [path.join(conversations, `${WITH_TOKENS}.db`)]: {
      f: "1:1:1/-", m: [[7, null]],
      c: [
        // Only a conversation-level date: Oct 5 is a guess, not when the request ran.
        usageRow(strings, { ts: "2026-10-05T12:00:00Z", model: "gemini-4-neon", session: WITH_TOKENS, uncached: 1_000, cached: 0, output: 0, keys: ["antigravity:11:req-guess"], tsQuality: 1 }),
        usageRow(strings, { ts: "2026-10-06T12:00:00Z", model: "gemini-4-neon", session: WITH_TOKENS, uncached: 100, cached: 0, output: 0, keys: ["antigravity:11:req-real"] }),
      ],
    },
  });

  const result = await run(homeDir, ["--json", "--year", "2026"]);
  expect(result.code).toBe(0);
  const report = JSON.parse(result.stdout) as RecapReport;
  expect(report).toMatchObject({
    totalTokens: 1_100,
    dailyAttribution: { attributedTokens: 100, unattributedTokens: 1_000, attributedDays: 1 },
    dailyPeak: { localDay: "2026-10-06", totalTokens: 100, qualifier: "highest-observed" },
  });
});
