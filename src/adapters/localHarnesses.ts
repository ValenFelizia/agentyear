import path from "node:path";
import { normalizeTokens } from "../domain/normalize.js";
import { isSessionAncestorId } from "../domain/sessionRuns.js";
import { totalTokenCount } from "../domain/tokens.js";
import { pathExists, walkFiles, withSessionAncestors } from "./shared.js";
import {
  count, localAdapter, markActivity, newSession, object, parseObject, readEvents, readObject,
  rows, sessionRecords, splitUsage, text, timestamp, withDatabase,
  type LocalScan, type LocalSession,
} from "./localUsage.js";

export const droidAdapter = localAdapter("droid", async (root, options, result) => {
  for (const file of await walkFiles(path.join(root, "sessions"), (_, name) => name.endsWith(".jsonl"))) {
    try {
      const settingsFile = file.slice(0, -".jsonl".length) + ".settings.json";
      const settings = await pathExists(settingsFile) ? await readObject(settingsFile) : {};
      const session = newSession(path.basename(file, ".jsonl"));
      let id = session.id;
      let singleModel: string | null = null;
      let mixedModels = false;
      for await (const event of readEvents(file, result)) {
        const at = timestamp(event.timestamp);
        if (event.type === "session_start") {
          id = text(event.id) ?? id;
          session.start = at;
          session.workspace = text(event.cwd);
        }
        if (event.type !== "message" || at === null) continue;
        const message = object(event.message);
        if (message.role === "user" && !message.hookEventName) markActivity(session, at, options);
        if (message.role !== "assistant") continue;
        markActivity(session, at, options);
        const model = text(message.modelId);
        if (model !== null) {
          if (singleModel !== null && singleModel !== model) mixedModels = true;
          singleModel = model;
        }
      }
      const usage = object(settings.tokenUsage);
      const tokens = normalizeTokens({
        inputTokens: count(usage.inputTokens),
        outputTokens: count(usage.outputTokens),
        cachedInputTokens: count(usage.cacheReadTokens),
        cacheCreationTokens: count(usage.cacheCreationTokens),
        reasoningTokens: count(usage.thinkingTokens),
      }, "anthropic-split");
      // The sidecar is a session total. Make no per-call or mixed-model attribution.
      const atMs = session.start ?? session.times[0] ?? null;
      session.usage.push({ atMs, estimatedTime: true, model: mixedModels ? "unknown" : singleModel ?? text(settings.model) ?? "unknown", tokens });
      result.sessions.push(...sessionRecords("droid", options, { ...session, id }, "anthropic-split", totalTokenCount(tokens) === 0));
    } catch {
      result.skipped++;
    }
  }
});

export const hermesAdapter = localAdapter("hermes", async (root, options, result) => {
  const file = path.join(root, "state.db");
  if (!(await pathExists(file))) return;
  const { sessions, parents } = await withDatabase(file, (db) => {
    const sessions = new Map<string, LocalSession>();
    const parents = new Map<string, string>();
    for (const row of rows(db, "SELECT id, started_at, ended_at, parent_session_id, message_count FROM sessions")) {
      const id = text(row.id);
      if (!id) continue;
      const session = newSession(id);
      session.start = timestamp(row.started_at);
      session.end = timestamp(row.ended_at);
      session.messages = count(row.message_count);
      const parent = text(row.parent_session_id);
      if (isSessionAncestorId(parent)) parents.set(id, parent);
      sessions.set(id, session);
    }
    const modeled = new Set<string>();
    if (rows(db, "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'session_model_usage'").length > 0) {
      for (const row of rows(db, "SELECT session_id, model, first_seen, last_seen, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, reasoning_tokens FROM session_model_usage")) {
        const id = text(row.session_id);
        const session = id === null ? undefined : sessions.get(id);
        const tokens = normalizeTokens(splitUsage(row), "anthropic-split");
        if (!session || totalTokenCount(tokens) === 0) continue;
        modeled.add(session.id);
        const last = timestamp(row.last_seen);
        const atMs = timestamp(row.first_seen) ?? session.start ?? last;
        if (last !== null) session.end = Math.max(session.end ?? last, last);
        session.usage.push({ atMs, estimatedTime: true, model: text(row.model) ?? "unknown", tokens });
      }
    }
    for (const row of rows(db, "SELECT id, model, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, reasoning_tokens FROM sessions")) {
      const id = text(row.id);
      if (id === null || modeled.has(id)) continue;
      const session = sessions.get(id);
      const tokens = normalizeTokens(splitUsage(row), "anthropic-split");
      if (session && totalTokenCount(tokens) > 0) {
        session.usage.push({ atMs: session.start, estimatedTime: true, model: text(row.model) ?? "unknown", tokens });
      }
    }
    return { sessions, parents };
  });
  const records = [...sessions.values()].flatMap((session) => sessionRecords("hermes", options, session, "anthropic-split", session.usage.length === 0));
  result.sessions.push(...withSessionAncestors(records, parents));
});

async function* readMuseEvents(file: string, result: LocalScan) {
  for await (const row of readEvents(file, result)) {
    if (row.retained_frame !== true || !Array.isArray(row.children)) {
      yield row;
      continue;
    }
    for (const item of row.children) {
      const child = object(item).record_json;
      try {
        yield typeof child === "string" ? parseObject(child) : object(child);
      } catch {
        result.malformed++;
      }
    }
  }
}

export const museAdapter = localAdapter("muse", async (root, options, result) => {
  const parents = new Map<string, string>();
  const records = [];
  for (const file of await walkFiles(path.join(root, "sessions"), (_, name) => name === "session.jsonl")) {
    try {
      const dir = path.dirname(file);
      const session = newSession(path.basename(dir));
      const seen = new Set<string>();
      for await (const row of readMuseEvents(file, result)) {
        if (row.payload_type !== "runtime.session") continue;
        const event = object(object(row.payload).event);
        const recordedAt = row.recorded_at;
        const at = timestamp(typeof recordedAt === "number" && recordedAt >= 1e15 ? recordedAt / 1000 : recordedAt);
        if (at === null) continue;
        session.start ??= at;
        session.end = at;
        if (event.kind !== "model_completed") continue;
        const id = text(row.id);
        if (id !== null && seen.has(id)) continue;
        if (id !== null) seen.add(id);
        markActivity(session, at, options);
        const usage = object(event.usage);
        const tokens = normalizeTokens({
          inputTokens: count(usage.input_tokens),
          outputTokens: count(usage.output_tokens),
          cachedInputTokens: count(usage.cache_read_tokens ?? usage.cached_tokens),
          cacheCreationTokens: count(usage.cache_write_tokens),
          reasoningTokens: count(usage.reasoning_tokens),
        }, "openai-inclusive");
        session.usage.push({ atMs: at, model: text(event.model) ?? "unknown", tokens });
      }
      const parentDir = path.dirname(dir);
      const parent = path.basename(path.dirname(parentDir));
      if (path.basename(parentDir) === "subagent" && isSessionAncestorId(parent)) parents.set(session.id, parent);
      records.push(...sessionRecords("muse", options, session, "openai-inclusive"));
    } catch {
      result.skipped++;
    }
  }
  result.sessions.push(...withSessionAncestors(records, parents));
});

export const cursorAdapter = localAdapter("cursor", async (root, options, result) => {
  // The local agent store has conversation metadata but no reported token totals.
  for (const file of await walkFiles(path.join(root, "chats"), (_, name) => name === "store.db")) {
    try {
      const dir = path.dirname(file);
      const sidecar = path.join(dir, "meta.json");
      const info = await pathExists(sidecar) ? await readObject(sidecar) : {};
      if (info.hasConversation === false) continue;
      const native = await withDatabase(file, (db) => {
        const row = rows(db, "SELECT value FROM meta WHERE key = '0'")[0];
        return typeof row?.value === "string" ? parseObject(Buffer.from(row.value, "hex").toString("utf8")) : {};
      });
      if (info.hasConversation !== true && !text(native.latestRootBlobId)) continue;
      const session = newSession(text(native.agentId) ?? path.basename(dir));
      session.start = timestamp(info.createdAtMs ?? native.createdAt);
      session.end = timestamp(info.updatedAtMs);
      session.workspace = text(info.cwd);
      result.sessions.push(...sessionRecords("cursor", options, session, "anthropic-split", true));
    } catch {
      result.skipped++;
    }
  }
});

export const devinAdapter = localAdapter("devin", async (root, options, result) => {
  const file = path.join(root, "sessions.db");
  if (!(await pathExists(file))) return;
  const records = await withDatabase(file, (db) => {
    const sessions = new Map<string, { session: LocalSession; model: string }>();
    for (const row of rows(db, "SELECT id, working_directory, model, created_at, last_activity_at FROM sessions")) {
      const id = text(row.id);
      if (!id) continue;
      const session = newSession(id);
      session.start = timestamp(row.created_at);
      session.end = timestamp(row.last_activity_at);
      session.workspace = text(row.working_directory);
      sessions.set(id, { session, model: text(row.model) ?? "unknown" });
    }
    const seen = new Map<string, Set<string>>();
    for (const row of rows(db, `
      SELECT session_id, created_at, json_extract(chat_message, '$.message_id') AS message_id,
        json_extract(chat_message, '$.metadata.request_id') AS request_id,
        json_extract(chat_message, '$.metadata.generation_model') AS generation_model,
        json_type(chat_message, '$.metadata.metrics') AS metrics_type,
        json_extract(chat_message, '$.metadata.metrics') AS metrics
      FROM message_nodes
      WHERE CASE WHEN json_valid(chat_message) THEN json_extract(chat_message, '$.role') = 'assistant' END
      ORDER BY row_id DESC
    `)) {
      const sid = text(row.session_id);
      const entry = sid === null ? undefined : sessions.get(sid);
      const at = timestamp(row.created_at);
      if (!entry || sid === null || at === null || row.metrics == null) continue;
      if (row.metrics_type !== "object" || typeof row.metrics !== "string") {
        result.malformed++;
        continue;
      }
      const tokens = normalizeTokens(splitUsage(parseObject(row.metrics)), "anthropic-split");
      if (totalTokenCount(tokens) === 0) continue;
      const key = text(row.request_id) ?? text(row.message_id);
      const keys = seen.get(sid) ?? new Set<string>();
      if (key !== null && keys.has(key)) continue;
      if (key !== null) keys.add(key);
      seen.set(sid, keys);
      markActivity(entry.session, at, options);
      entry.session.usage.push({ atMs: at, model: text(row.generation_model) ?? entry.model, tokens });
    }
    return [...sessions.values()].flatMap(({ session }) =>
      sessionRecords("devin", options, session, "anthropic-split", session.usage.length === 0));
  });
  result.sessions.push(...records);
});
