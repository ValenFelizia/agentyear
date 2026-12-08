import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, it } from "vitest";
import { runCli } from "../../src/cli.js";
import type { RecapReport } from "../../src/domain/types.js";

const WITH_TOKENS = "aaaaaaaa-0000-4000-8000-000000000001";
const WITHOUT_TOKENS = "bbbbbbbb-0000-4000-8000-000000000002";

const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function transcript(brainDir: string, sessionId: string, lines: readonly object[]) {
  const logs = path.join(brainDir, sessionId, ".system_generated", "logs");
  await mkdir(logs, { recursive: true });
  await writeFile(path.join(logs, "transcript.jsonl"), lines.map((l) => JSON.stringify(l)).join("\n"));
}

// [tsMs, model, session, uncached, cached, cacheWrite, output, reasoning, dedupeKey, modelId, modelQuality, tsQuality, keys]
function usageRow(
  strings: string[],
  input: { ts: string; model: string; session: string; uncached: number; cached: number; output: number; keys: string[] },
) {
  const intern = (value: string) => {
    const index = strings.indexOf(value);
    return index === -1 ? strings.push(value) - 1 : index;
  };
  return [
    Date.parse(input.ts), intern(input.model), intern(input.session),
    input.uncached, input.cached, 0, input.output, 0,
    input.keys[0] ?? null, 7, input.model ? 4 : 0, 2, input.keys,
  ];
}

it("counts Antigravity sessions whose transcripts carry no token usage from T3 Code's usage cache", async () => {
  const homeDir = await mkdtemp(path.join(os.tmpdir(), "agentyear-ag-t3-"));
  tempDirs.push(homeDir);
  const userdata = path.join(homeDir, ".t3", "userdata");
  const acp = path.join(userdata, "providers", "antigravity", "profile", "antigravity-acp");

  await transcript(path.join(acp, "brain"), WITH_TOKENS, [
    { type: "USER_INPUT", created_at: "2026-11-20T10:00:00Z" },
    { type: "PLANNER_RESPONSE", created_at: "2026-11-20T10:01:00Z", model: "gemini-4-neon", input_tokens: 100, cache_read_tokens: 900, output_tokens: 50 },
  ]);
  await transcript(path.join(acp, "brain"), WITHOUT_TOKENS, [
    { type: "USER_INPUT", created_at: "2026-10-05T09:00:00Z" },
    { type: "PLANNER_RESPONSE", created_at: "2026-10-05T09:02:00Z" },
  ]);

  const strings: string[] = [];
  const conversations = path.join(acp, "conversations");
  const databases = {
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
        // Older conversations have no request ids and log each request three times.
        ...[0, 1, 2].map(() =>
          usageRow(strings, { ts: "2026-10-05T09:02:00Z", model: "gemini-4-neon", session: WITHOUT_TOKENS, uncached: 10, cached: 0, output: 5, keys: [] })),
      ],
    },
  };
  await writeFile(
    path.join(userdata, "usage-antigravity-cache-v1.json"),
    JSON.stringify({ version: 1, strings, databases }),
  );

  let output = "";
  expect(await runCli(["--json", "--year", "2026"], {
    homeDir,
    env: { AGENTYEAR_HOME: path.join(homeDir, "agentyear") },
    hostTimeZone: "UTC",
    now: new Date("2026-12-06T12:00:00Z"),
    stdout: (text) => { output += text; },
    stderr: () => {},
    isTTY: false,
  })).toBe(0);
  const report = JSON.parse(output) as RecapReport;

  const antigravity = report.providers.find((p) => p.provider === "antigravity");
  expect(antigravity?.sessionCount).toBe(2);
  expect(antigravity?.tokens).toEqual({
    uncachedInputTokens: 100 + 200 + 10,
    cachedInputTokens: 900 + 800,
    cacheCreationTokens: 0,
    outputTokens: 50 + 40 + 5,
    reasoningTokens: 0,
  });
  expect(antigravity?.coverage.sources).toEqual(["antigravity", "t3-cache"]);
  expect(output).not.toContain(homeDir.replaceAll("\\", "\\\\"));
});
