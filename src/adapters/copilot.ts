import { readdir } from "node:fs/promises";
import path from "node:path";
import { normalizeTokens } from "../domain/normalize.js";
import { EMPTY_TOKENS, sumTokens, totalTokenCount } from "../domain/tokens.js";
import type { NormalizedTokens } from "../domain/types.js";
import { pathExists, type UsageEntry } from "./shared.js";
import {
  count, localAdapter, markActivity, newSession, object, readEvents, rows, sessionRecords, text,
  timestamp, withDatabase, type DataRow, type LocalSession,
} from "./localUsage.js";

function remainingTokens(total: NormalizedTokens, known: NormalizedTokens): NormalizedTokens {
  // A newer exact event can expose more reasoning tokens than an older summary.
  const outputTokens = Math.max(total.outputTokens - known.outputTokens, 0);
  return {
    uncachedInputTokens: Math.max(total.uncachedInputTokens - known.uncachedInputTokens, 0),
    cachedInputTokens: Math.max(total.cachedInputTokens - known.cachedInputTokens, 0),
    cacheCreationTokens: Math.max(total.cacheCreationTokens - known.cacheCreationTokens, 0),
    outputTokens,
    reasoningTokens: Math.min(outputTokens, Math.max(total.reasoningTokens - known.reasoningTokens, 0)),
  };
}

function eventTokens(row: DataRow): NormalizedTokens {
  return normalizeTokens({
    inputTokens: Math.max(0, count(row.inputTokens) - count(row.cacheWriteTokens)),
    cachedInputTokens: count(row.cacheReadTokens),
    cacheCreationTokens: count(row.cacheWriteTokens),
    outputTokens: count(row.outputTokens),
    reasoningTokens: count(row.reasoningTokens),
  }, "openai-inclusive");
}

interface ExactUsage extends UsageEntry {
  readonly atMs: number;
}

// Older databases lack a shared request ID. Pair a JSONL event with at most
// one database row, allowing for timestamps rounded to whole seconds.
function requestKey({ model, tokens }: ExactUsage): string {
  return JSON.stringify([model, tokens.uncachedInputTokens, tokens.cachedInputTokens,
    tokens.cacheCreationTokens, tokens.outputTokens]);
}

function reconcile(dbEntries: readonly ExactUsage[], events: Iterable<ExactUsage>, shutdowns: ExactUsage[]): UsageEntry[] {
  const dbIndexes = new Map<string, number[]>();
  for (const [index, entry] of dbEntries.entries()) {
    const key = requestKey(entry);
    const indexes = dbIndexes.get(key) ?? [];
    indexes.push(index);
    dbIndexes.set(key, indexes);
  }
  const exact = [...dbEntries];
  for (const event of events) {
    const indexes = dbIndexes.get(requestKey(event));
    const match = indexes?.findIndex((i) => Math.abs(dbEntries[i]!.atMs - event.atMs) <= 2000) ?? -1;
    if (!indexes || match < 0) {
      exact.push(event);
      continue;
    }
    // Compare against shutdowns on the event log's clock. A rounded DB
    // timestamp can otherwise put the request after its own summary.
    const index = indexes.splice(match, 1)[0]!;
    exact[index] = { ...dbEntries[index]!, atMs: event.atMs };
  }

  // A resumed session can have several cumulative summaries. Only the
  // increase since the preceding requests and summaries belongs to this one.
  if (shutdowns.length === 0) return exact;
  const usage: UsageEntry[] = [...exact];
  const known = new Map<string, NormalizedTokens>();
  exact.sort((a, b) => a.atMs - b.atMs);
  let index = 0;
  for (const summary of shutdowns.sort((a, b) => a.atMs - b.atMs)) {
    while (index < exact.length && exact[index]!.atMs <= summary.atMs) {
      const { model, tokens } = exact[index++]!;
      known.set(model, sumTokens(known.get(model) ?? EMPTY_TOKENS, tokens));
    }
    const previous = known.get(summary.model) ?? EMPTY_TOKENS;
    const tokens = remainingTokens(summary.tokens, previous);
    if (totalTokenCount(tokens) === 0) continue;
    usage.push({ ...summary, estimatedTime: true, tokens });
    known.set(summary.model, sumTokens(previous, tokens));
  }
  return usage;
}

export const copilotAdapter = localAdapter("copilot", async (root, options, result) => {
  const sessions = new Map<string, LocalSession>();
  const dbUsage = new Map<string, ExactUsage[]>();
  const database = path.join(root, "session-store.db");
  if (await pathExists(database)) {
    try {
      await withDatabase(database, (db) => {
        for (const row of rows(db, "SELECT id, cwd, created_at, updated_at FROM sessions")) {
          const id = text(row.id);
          if (!id) continue;
          const session = newSession(id);
          session.start = timestamp(row.created_at);
          session.end = timestamp(row.updated_at);
          session.workspace = text(row.cwd);
          sessions.set(id, session);
        }
        if (!rows(db, "SELECT 1 FROM sqlite_master WHERE name = 'assistant_usage_events'").length) return;
        for (const row of rows(db, `SELECT session_id, model, created_at, input_tokens, output_tokens,
          cache_read_tokens, cache_write_tokens, reasoning_tokens FROM assistant_usage_events`)) {
          const id = text(row.session_id);
          const atMs = timestamp(row.created_at);
          if (id === null || atMs === null) continue;
          const entries = dbUsage.get(id) ?? [];
          const tokens = eventTokens({
            inputTokens: row.input_tokens, outputTokens: row.output_tokens, cacheReadTokens: row.cache_read_tokens,
            cacheWriteTokens: row.cache_write_tokens, reasoningTokens: row.reasoning_tokens,
          });
          if (totalTokenCount(tokens) === 0) continue;
          entries.push({ atMs, model: text(row.model) ?? "unknown", tokens });
          dbUsage.set(id, entries);
          if (!sessions.has(id)) sessions.set(id, newSession(id));
        }
      });
    } catch {
      result.skipped++;
    }
  }
  const state = path.join(root, "session-state");
  const files = new Map<string, string>();
  if (await pathExists(state)) {
    for (const entry of await readdir(state, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      files.set(entry.name, path.join(state, entry.name, "events.jsonl"));
      if (!sessions.has(entry.name)) sessions.set(entry.name, newSession(entry.name));
    }
  }
  for (const [id, session] of sessions) {
    const events = new Map<string, ExactUsage>();
    const shutdowns: ExactUsage[] = [];
    const file = files.get(id);
    if (file !== undefined && await pathExists(file)) {
      try {
        for await (const event of readEvents(file, result)) {
          const atMs = timestamp(event.timestamp);
          if (atMs === null) continue;
          const data = object(event.data);
          if (event.type === "session.start") {
            session.start ??= atMs;
            session.workspace ??= text(object(data.context).cwd);
          } else if (event.type === "user.message" || event.type === "assistant.message") {
            markActivity(session, atMs, options);
          } else if (event.type === "session.usage_record") {
            const usage = object(data.usage);
            const key = text(usage.apiCallId) ?? text(usage.serviceRequestId) ?? text(event.id);
            const tokens = eventTokens(usage);
            if (key !== null && totalTokenCount(tokens) > 0) events.set(key, { atMs, model: text(usage.model) ?? "unknown", tokens });
          } else if (event.type === "session.shutdown") {
            for (const [model, metric] of Object.entries(object(data.modelMetrics))) {
              const tokens = eventTokens(object(object(metric).usage));
              shutdowns.push({ atMs, model, tokens });
            }
          }
        }
      } catch {
        result.skipped++;
      }
    }
    session.usage.push(...reconcile(dbUsage.get(id) ?? [], events.values(), shutdowns));
    result.sessions.push(...sessionRecords("copilot", options, session, "openai-inclusive", session.usage.length === 0));
  }
});
