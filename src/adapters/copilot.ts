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

function maxTokens(a: NormalizedTokens, b: NormalizedTokens): NormalizedTokens {
  return {
    uncachedInputTokens: Math.max(a.uncachedInputTokens, b.uncachedInputTokens),
    cachedInputTokens: Math.max(a.cachedInputTokens, b.cachedInputTokens),
    cacheCreationTokens: Math.max(a.cacheCreationTokens, b.cacheCreationTokens),
    outputTokens: Math.max(a.outputTokens, b.outputTokens),
    reasoningTokens: Math.max(a.reasoningTokens, b.reasoningTokens),
  };
}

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

interface ShutdownUsage {
  readonly atMs: number;
  readonly tokens: NormalizedTokens;
}

function reconcile(dbEntries: readonly ExactUsage[], eventEntries: Iterable<ExactUsage>, shutdowns: ReadonlyMap<string, ShutdownUsage>): UsageEntry[] {
  const dbWindows = new Map<string, { start: number; end: number }>();
  for (const { model, atMs } of dbEntries) {
    const old = dbWindows.get(model);
    dbWindows.set(model, { start: Math.min(old?.start ?? atMs, atMs), end: Math.max(old?.end ?? atMs, atMs) });
  }
  const exact = [...dbEntries];
  for (const entry of eventEntries) {
    // The DB and JSONL lack a shared request key in some builds. Prefer the DB
    // within its model's window and the JSONL before or after it.
    const window = dbWindows.get(entry.model);
    if (!window || entry.atMs < window.start - 2000 || entry.atMs > window.end + 2000) exact.push(entry);
  }
  const beforeShutdown = new Map<string, NormalizedTokens>();
  for (const { model, atMs, tokens } of exact) {
    const shutdown = shutdowns.get(model);
    if (shutdown && atMs <= shutdown.atMs) {
      beforeShutdown.set(model, sumTokens(beforeShutdown.get(model) ?? EMPTY_TOKENS, tokens));
    }
  }
  const usage: UsageEntry[] = [...exact];
  for (const [model, shutdown] of shutdowns) {
    const tokens = remainingTokens(shutdown.tokens, beforeShutdown.get(model) ?? EMPTY_TOKENS);
    if (totalTokenCount(tokens) > 0) usage.push({ atMs: shutdown.atMs, estimatedTime: true, model, tokens });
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
    const shutdowns = new Map<string, ShutdownUsage>();
    const file = files.get(id);
    if (file !== undefined && await pathExists(file)) {
      try {
        for await (const event of readEvents(file)) {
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
              const old = shutdowns.get(model);
              shutdowns.set(model, { atMs: Math.max(old?.atMs ?? atMs, atMs), tokens: maxTokens(old?.tokens ?? EMPTY_TOKENS, tokens) });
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
