import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rename, rm, writeFile } from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it, onTestFinished } from "vitest";
import type { RecapReport } from "../../src/domain/types.js";

const cli = fileURLToPath(new URL("../../dist/cli.js", import.meta.url));
const when = "2026-06-10T10:00:00Z";
const whenMs = Date.parse(when);

async function json(file: string, value: unknown): Promise<void> {
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, JSON.stringify(value), "utf8");
}

async function events(file: string, ...values: unknown[]): Promise<void> {
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, values.map((row) => JSON.stringify(row)).join("\n") + "\n", "utf8");
}

async function database(file: string, sql: string): Promise<void> {
  await mkdir(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  try {
    db.exec(sql);
  } finally {
    db.close();
  }
}

async function fixture() {
  const sandbox = await mkdtemp(path.join(os.tmpdir(), "agentyear-local-harnesses-"));
  onTestFinished(() => rm(sandbox, { recursive: true, force: true }));
  const home = path.join(sandbox, "home");
  const source = path.join(sandbox, "history");
  const root = (...parts: string[]) => path.join(source, ...parts);
  const env = {
    ...process.env,
    HOME: home,
    USERPROFILE: home,
    LOCALAPPDATA: home,
    APPDATA: home,
    XDG_DATA_HOME: home,
    AGENTYEAR_HOME: path.join(home, ".agentyear"),
    CLAUDE_CONFIG_DIR: path.join(home, "claude"),
    CODEX_HOME: path.join(home, "codex"),
    ANTIGRAVITY_DATA_DIR: path.join(home, "antigravity"),
    OPENCODE_DATA_DIR: path.join(home, "opencode"),
    T3_HOME: root("t3"),
    PI_CODING_AGENT_SESSION_DIR: path.join(home, "pi"),
    COPILOT_HOME: root("copilot"),
    FACTORY_HOME: root("droid"),
    HERMES_HOME: root("hermes"),
    CURSOR_HOME: root("cursor"),
    MUSE_DATA_DIR: root("muse"),
    DEVIN_CLI_HOME: root("devin"),
    TZ: "UTC",
  };
  const run = (...args: string[]) => {
    const result = spawnSync(process.execPath, [cli, ...args], { env, encoding: "utf8", timeout: 60_000 });
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).not.toContain("/private/workspace");
    expect(result.stdout).not.toContain("PRIVATE_PROMPT");
    return result.stdout;
  };

  const report = (): RecapReport => JSON.parse(run("--json", "--year", "2026"));
  const cursor = async (agentId: string, sidecar: string) => {
    const dir = root("cursor", "chats", "workspace", agentId);
    const meta = Buffer.from(JSON.stringify({ agentId, latestRootBlobId: "root", createdAt: when })).toString("hex");
    await database(path.join(dir, "store.db"), `
      CREATE TABLE meta (key, value);
      INSERT INTO meta VALUES ('0','${meta}');
    `);
    await writeFile(path.join(dir, "meta.json"), sidecar);
  };
  return { root, run, report, cursor, source, sandbox };
}

it.skipIf(!existsSync(cli))("recaps six local harnesses and preserves usage and partial coverage in the ledger", async () => {
  const { root, run, report, cursor, source, sandbox } = await fixture();
  const copilotUsage = { model: "gpt-5", inputTokens: 100, outputTokens: 15, cacheReadTokens: 30, cacheWriteTokens: 10, reasoningTokens: 4 };
  await database(root("copilot", "session-store.db"), `
    CREATE TABLE sessions (id, cwd, created_at, updated_at);
    INSERT INTO sessions VALUES ('c1','/private/workspace','${when}','${when}');
    CREATE TABLE assistant_usage_events
      (session_id, model, created_at, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, reasoning_tokens);
    INSERT INTO assistant_usage_events VALUES ('c1','gpt-5','${when}',100,15,30,10,4);
    INSERT INTO assistant_usage_events VALUES ('db-only','gpt-5','${when}',10,5,0,0,0);
  `);
  await events(root("copilot", "session-state", "c1", "events.jsonl"),
    { type: "session.usage_record", timestamp: when, id: "one", data: { usage: copilotUsage } },
    { type: "session.shutdown", timestamp: when, data: { modelMetrics: { "gpt-5": { usage: { ...copilotUsage, inputTokens: 120, outputTokens: 19 } } } } },
    { type: "session.usage_record", timestamp: "2026-06-10T10:01:00Z", id: "two", data: { usage: copilotUsage } },
  );
  await json(root("droid", "sessions", "work", "d1.settings.json"), { model: "gpt-5", tokenUsage: { inputTokens: 14, outputTokens: 4, cacheReadTokens: 6 }, lastCallTokenUsage: { inputTokens: 5 } });
  await events(root("droid", "sessions", "work", "d1.jsonl"),
    { type: "session_start", id: "d1", timestamp: when },
    { type: "message", timestamp: when, message: { role: "assistant", content: "PRIVATE_PROMPT" } },
  );
  await database(root("hermes", "state.db"), `
    CREATE TABLE sessions (id, model, started_at, ended_at, parent_session_id, message_count,
      input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, reasoning_tokens);
    INSERT INTO sessions VALUES ('h1','gpt-5',${whenMs}/1000,${whenMs}/1000,NULL,2,90,70,0,0,0);
    INSERT INTO sessions VALUES ('h2','gpt-5',${whenMs}/1000,${whenMs}/1000,NULL,2,3,2,0,0,0);
    CREATE TABLE session_model_usage (session_id, model, first_seen, last_seen,
      input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, reasoning_tokens);
    INSERT INTO session_model_usage VALUES ('h1','gpt-5',${whenMs}/1000,${whenMs}/1000,10,6,7,3,1);
  `);
  await cursor("cursor-1", JSON.stringify({
    hasConversation: true, createdAtMs: whenMs, updatedAtMs: whenMs + 120000, cwd: "/private/workspace",
  }));
  const museEvent = {
    id: "one", payload_type: "runtime.session", recorded_at: whenMs * 1000,
    payload: { event: { kind: "model_completed", model: "gpt-5", usage: { input_tokens: 17, cache_read_tokens: 7, cached_tokens: 7, output_tokens: 4 } } },
  };
  await events(root("muse", "sessions", "2026", "06", "10", "m1", "session.jsonl"),
    museEvent, museEvent,
    { ...museEvent, payload: { event: { kind: "goal_usage_attribution", record: { quantity: { output_tokens: 4 } } } } },
    { retained_frame: true, children: [{ record_json: JSON.stringify({ ...museEvent, id: "two" }) }] },
  );
  const message = JSON.stringify({
    role: "assistant", message_id: "message-1", content: "PRIVATE_PROMPT",
    metadata: { request_id: "request-1", metrics: { input_tokens: 4, cache_read_tokens: 9, context_input_tokens: 13, output_tokens: 5 } },
  });
  await database(root("devin", "sessions.db"), `
    CREATE TABLE sessions (id, working_directory, model, created_at, last_activity_at);
    INSERT INTO sessions VALUES ('de1','/private/workspace','gpt-5',${whenMs}/1000,${whenMs}/1000);
    CREATE TABLE message_nodes (row_id, session_id, created_at, chat_message);
    INSERT INTO message_nodes VALUES (1,'de1',${whenMs}/1000,'${message}');
    INSERT INTO message_nodes VALUES (2,'de1',${whenMs}/1000,'${message}');
    INSERT INTO message_nodes VALUES (3,'de1',${whenMs}/1000,'{partial');
  `);

  const live = report();
  const counts = (value: RecapReport) => Object.fromEntries(
    value.providers.map(({ provider, sessionCount, totalTokens }) =>
      [provider, [sessionCount, totalTokens]]),
  );
  expect(counts(live)).toEqual({
    copilot: [2, 269], droid: [1, 24], hermes: [2, 31], cursor: [1, 0], muse: [1, 42], devin: [1, 18],
  });
  expect(live.providers.find(({ provider }) => provider === "copilot")?.tokens).toEqual({
    uncachedInputTokens: 150, cachedInputTokens: 60, cacheCreationTokens: 20, outputTokens: 39, reasoningTokens: 8,
  });
  expect(live.coverage.find(({ provider }) => provider === "cursor")).toMatchObject({
    partial: true, partialReason: "some sessions have no usage data",
  });
  expect(run("snapshot", "--year", "2026")).toContain("+8 added");
  await rename(source, path.join(sandbox, "offline"));
  const stored = report();
  expect(counts(stored)).toEqual(counts(live));
  expect(stored.coverage).toEqual(live.coverage);
});

it.skipIf(!existsSync(cli))("reads Cursor store metadata when optional sidecars are invalid", async () => {
  const { cursor, report } = await fixture();
  await cursor("blank", " \n\t");
  await cursor("preallocated", "\0".repeat(240));
  await cursor("truncated", '{"hasConversation":');
  expect(report().coverage).toMatchObject([
    { provider: "cursor", sessionCount: 3, earliestDay: "2026-06-10", partialReason: "some sessions have no usage data" },
  ]);
});

it.skipIf(!existsSync(cli))("counts T3 Cursor account usage once across live and archived sessions", async () => {
  const { root, cursor, report, run, source, sandbox } = await fixture();
  await cursor("build", "{}");
  expect(run("snapshot", "--year", "2026")).toContain("+1 added");
  await cursor("bot", "\0".repeat(240));
  await json(root("t3", "userdata", "usage-cursor-account-cache-v2.json"), {
    version: 2, strings: ["grok-4.7", "build", "grok-bot", "bot"],
    accounts: { synthetic: {
      accountKey: "synthetic", sinceMs: Date.UTC(2025, 11, 30), untilMs: whenMs, fetchedAtMs: whenMs,
      records: [[whenMs, 0, 1, 10, 3, 0, 2, null, "a"], [whenMs, 2, 3, 20, 0, 0, 1, null, "b"]],
    } },
  });
  const live = report();
  expect(live.sessionCount).toBe(2);
  expect(live.coverage.map((row) => row.provider).sort()).toEqual(["grok-bot", "grok-build"]);
  expect(live.totalTokens).toBe(36);
  expect(run("snapshot", "--year", "2026")).toContain("+2 added");
  await rename(source, path.join(sandbox, "offline"));
  expect(report().coverage).toEqual(live.coverage);
});

it.skipIf(!existsSync(cli))("fills gaps between Copilot database rows without duplicating matching events", async () => {
  const { root, report } = await fixture();
  await database(root("copilot", "session-store.db"), `
    CREATE TABLE sessions (id, cwd, created_at, updated_at);
    CREATE TABLE assistant_usage_events
      (session_id, model, created_at, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, reasoning_tokens);
    INSERT INTO assistant_usage_events VALUES ('gap','gpt-5',${whenMs},0,10,0,0,0);
    INSERT INTO assistant_usage_events VALUES ('gap','gpt-5',${whenMs + 120000},0,30,0,0,0);
  `);
  await events(root("copilot", "session-state", "gap", "events.jsonl"),
    ...[10, 20, 30].map((outputTokens, i) => ({
      type: "session.usage_record", timestamp: whenMs + i * 60000, id: String(i),
      data: { usage: { model: "gpt-5", outputTokens } },
    })),
  );
  expect(report()).toMatchObject({ totalTokens: 60, dailyAttribution: { attributedTokens: 60 } });
});

it.skipIf(!existsSync(cli))("keeps cumulative usage in its original year after a snapshot and a January resume", async () => {
  const { root, run, report, source, sandbox } = await fixture();
  const december = "2026-12-31T20:00:00Z";
  const january = "2027-01-02T10:00:00Z";
  const start = { type: "session_start", id: "d1", timestamp: december };
  const message = (timestamp: string) => ({ type: "message", timestamp, message: { role: "assistant" } });
  const shutdown = (timestamp: string, outputTokens: number) => ({
    type: "session.shutdown", timestamp, data: { modelMetrics: { "gpt-5": { usage: { outputTokens } } } },
  });
  const log = root("droid", "sessions", "d1.jsonl");
  const settings = root("droid", "sessions", "d1.settings.json");
  const copilot = root("copilot", "session-state", "c1", "events.jsonl");
  await events(log, start, message(december));
  await json(settings, { tokenUsage: { outputTokens: 10 } });
  // The DB timestamp rounds past shutdown. The same request in JSONL
  // belongs before that summary, even after the next resume.
  const request = {
    type: "session.usage_record", id: "r1", timestamp: Date.parse(december) - 150,
    data: { usage: { model: "gpt-5", outputTokens: 10 } },
  };
  await database(root("copilot", "session-store.db"), `
    CREATE TABLE sessions (id, cwd, created_at, updated_at);
    CREATE TABLE assistant_usage_events
      (session_id, model, created_at, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, reasoning_tokens);
    INSERT INTO assistant_usage_events VALUES ('c1','gpt-5',${Date.parse(december) + 150},0,10,0,0,0);
  `);
  await events(copilot, request, shutdown(december, 10));
  const hermes = root("hermes", "state.db");
  await database(hermes, `
    CREATE TABLE sessions (id, model, started_at, ended_at, parent_session_id, message_count,
      input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, reasoning_tokens);
    INSERT INTO sessions VALUES ('h1','gpt-5','${december}','${december}',NULL,1,0,10,0,0,0);
    INSERT INTO sessions VALUES ('h2','gpt-5','${december}','${december}',NULL,1,0,10,0,0,0);
    CREATE TABLE session_model_usage (session_id, model, first_seen, last_seen,
      input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, reasoning_tokens);
    INSERT INTO session_model_usage VALUES ('h1','gpt-5','${december}','${december}',0,10,0,0,0);
  `);
  expect(run("snapshot")).toContain("+4 added");
  await events(log, start, message(december), message(january));
  await json(settings, { tokenUsage: { outputTokens: 15 } });
  await events(copilot, request, shutdown(december, 10), shutdown(january, 15));
  await database(hermes, `
    UPDATE sessions SET ended_at = '${january}', output_tokens = 15;
    UPDATE session_model_usage SET last_seen = '${january}', output_tokens = 15;
  `);
  const checkYears = () => {
    // Droid and both Hermes totals stay in December. Copilot has two dated summaries.
    expect(report().totalTokens).toBe(55);
    expect(JSON.parse(run("--json", "--year", "2027")).totalTokens).toBe(5);
  };
  checkYears();
  run("snapshot");
  await rename(source, path.join(sandbox, "offline"));
  checkYears();
});

it.skipIf(!existsSync(cli))("keeps valid usage beside corrupt records and flags incomplete sources", async () => {
  const { root, report } = await fixture();
  const muse = root("muse", "sessions", "m1", "session.jsonl");
  const event = {
    payload_type: "runtime.session", recorded_at: whenMs * 1000,
    payload: { event: { kind: "model_completed", model: "gpt-5", usage: { output_tokens: 12 } } },
  };
  await events(muse, { retained_frame: true, children: [{ record_json: "PRIVATE_PROMPT" }, { record_json: event }] });
  const copilot = root("copilot", "session-state", "c1", "events.jsonl");
  await events(copilot, {
    type: "session.usage_record", timestamp: when, id: "one", data: { usage: { model: "gpt-5", outputTokens: 10 } },
  });
  await writeFile(copilot, "{partial", { flag: "a" });
  await database(root("devin", "sessions.db"), `
    CREATE TABLE sessions (id, working_directory, model, created_at, last_activity_at);
    INSERT INTO sessions VALUES ('de1',NULL,'gpt-5',${whenMs},${whenMs});
    CREATE TABLE message_nodes (row_id, session_id, created_at, chat_message);
    INSERT INTO message_nodes VALUES (1,'de1',${whenMs},'{"role":"assistant","metadata":{"metrics":{"output_tokens":11}}}');
    INSERT INTO message_nodes VALUES (2,'de1',${whenMs},'{"role":"assistant","metadata":{"metrics":"unknown"}}');
  `);
  const live = report();
  expect(live.totalTokens).toBe(33);
  expect(live.providers).toHaveLength(3);
  for (const provider of live.providers) expect(provider.coverage.partial).toBe(true);
});
