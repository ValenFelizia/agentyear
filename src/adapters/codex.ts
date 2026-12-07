import { readFile } from "node:fs/promises";
import path from "node:path";
import { decompress } from "fzstd";
import { normalizeTokens } from "../domain/normalize.js";
import { sumTokens, totalTokenCount } from "../domain/tokens.js";
import type {
  NormalizedSessionRecord,
  NormalizedTokens,
} from "../domain/types.js";
import type {
  ProviderAdapter,
  ProviderScanOptions,
  ProviderScanResult,
} from "./interface.js";
import { detectAdapterRoots } from "./locations.js";
import {
  buildSessionRecord,
  deriveProviderCoverage,
  isWithinWindow,
  recordHourHit,
  walkFiles,
} from "./shared.js";

interface CodexTokenCounts {
  readonly inputTokens: number;
  readonly cachedInputTokens: number;
  readonly cacheCreationTokens: number;
  readonly outputTokens: number;
  readonly reasoningTokens: number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readNonEmptyString(value: unknown): string | null {
  if (typeof value !== "string") {
    return null;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function readNonNegativeInt(value: unknown): number | undefined {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
    return undefined;
  }
  return Math.floor(value);
}

function parseTimestampMs(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) {
    return value;
  }
  if (typeof value === "string" && value.trim().length > 0) {
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed)) {
      return parsed;
    }
  }
  return null;
}

function extractFileStem(filePath: string): string {
  const base = path.basename(filePath);
  if (base.endsWith(".jsonl.zst")) {
    return base.slice(0, -".jsonl.zst".length);
  }
  if (base.endsWith(".jsonl")) {
    return base.slice(0, -".jsonl".length);
  }
  return base;
}

function extractCodexUsage(raw: unknown): CodexTokenCounts | null {
  if (!isRecord(raw)) {
    return null;
  }

  const inputTokens = readNonNegativeInt(raw.input_tokens);
  const cachedInputTokens =
    readNonNegativeInt(raw.cached_input_tokens) ??
    readNonNegativeInt(raw.cached_tokens);
  const cacheCreationTokens =
    readNonNegativeInt(raw.cache_write_input_tokens) ??
    readNonNegativeInt(raw.cache_creation_input_tokens);
  const outputTokens = readNonNegativeInt(raw.output_tokens);
  const reasoningTokens =
    readNonNegativeInt(raw.reasoning_output_tokens) ??
    readNonNegativeInt(raw.reasoning_tokens);

  if (
    inputTokens === undefined &&
    cachedInputTokens === undefined &&
    cacheCreationTokens === undefined &&
    outputTokens === undefined &&
    reasoningTokens === undefined
  ) {
    return null;
  }

  return {
    inputTokens: inputTokens ?? 0,
    cachedInputTokens: cachedInputTokens ?? 0,
    cacheCreationTokens: cacheCreationTokens ?? 0,
    outputTokens: outputTokens ?? 0,
    reasoningTokens: reasoningTokens ?? 0,
  };
}

function usageSignature(counts: CodexTokenCounts): string {
  return JSON.stringify([
    counts.inputTokens,
    counts.cachedInputTokens,
    counts.cacheCreationTokens,
    counts.outputTokens,
    counts.reasoningTokens,
  ]);
}

function diffCodexUsage(
  prev: CodexTokenCounts,
  curr: CodexTokenCounts,
): CodexTokenCounts {
  return {
    inputTokens: Math.max(0, curr.inputTokens - prev.inputTokens),
    cachedInputTokens: Math.max(
      0,
      curr.cachedInputTokens - prev.cachedInputTokens,
    ),
    cacheCreationTokens: Math.max(
      0,
      curr.cacheCreationTokens - prev.cacheCreationTokens,
    ),
    outputTokens: Math.max(0, curr.outputTokens - prev.outputTokens),
    reasoningTokens: Math.max(0, curr.reasoningTokens - prev.reasoningTokens),
  };
}

function isRicherRecord(
  candidate: NormalizedSessionRecord,
  existing: NormalizedSessionRecord,
): boolean {
  if (candidate.totals.outputTokens !== existing.totals.outputTokens) {
    return candidate.totals.outputTokens > existing.totals.outputTokens;
  }
  const candTotal = totalTokenCount(candidate.totals);
  const existTotal = totalTokenCount(existing.totals);
  if (candTotal !== existTotal) {
    return candTotal > existTotal;
  }
  return candidate.endedAtUtc > existing.endedAtUtc;
}

export const codexAdapter: ProviderAdapter = {
  id: "codex",
  providersCovered: ["codex"],

  detectRoots(
    env: NodeJS.ProcessEnv,
    homeDir: string,
  ): Promise<readonly string[]> {
    return detectAdapterRoots("codex", env, homeDir);
  },

  async scan(options: ProviderScanOptions): Promise<ProviderScanResult> {
    const warnings: string[] = [];
    const seenFiles = new Set<string>();
    const files: string[] = [];

    for (const root of options.roots) {
      const found = await walkFiles(
        root,
        (_, name) => name.endsWith(".jsonl") || name.endsWith(".jsonl.zst"),
      );
      for (const filePath of found) {
        const resolved = path.resolve(filePath);
        if (!seenFiles.has(resolved)) {
          seenFiles.add(resolved);
          files.push(filePath);
        }
      }
    }

    const sessionsById = new Map<string, NormalizedSessionRecord>();

    for (const filePath of files) {
      const fileLabel = path.basename(filePath);
      let content: string;

      if (filePath.endsWith(".jsonl.zst")) {
        try {
          const bytes = await readFile(filePath);
          content = Buffer.from(decompress(bytes)).toString("utf8");
        } catch {
          warnings.push(`codex: failed to decompress ${fileLabel}`);
          continue;
        }
      } else {
        try {
          content = await readFile(filePath, "utf8");
        } catch {
          warnings.push(`codex: failed to read ${fileLabel}`);
          continue;
        }
      }

      let sessionId = extractFileStem(filePath);
      let rawWorkspacePath: string | null = null;
      let activeModel = "unknown";
      let startedAtMs = Number.POSITIVE_INFINITY;
      let endedAtMs = Number.NEGATIVE_INFINITY;
      const activityTimestampsMs: number[] = [];
      let messageCount = 0;
      const hourCounts: Record<number, number> = {};
      const toolCalls: Record<string, number> = {};
      const seenCallIds = new Set<string>();
      const models: Record<string, NormalizedTokens> = {};
      let lastTotalSignature: string | null = null;
      let prevTotalUsage: CodexTokenCounts | null = null;

      const touchTimestamp = (ts: number | null): void => {
        if (ts === null) {
          return;
        }
        if (ts < startedAtMs) {
          startedAtMs = ts;
        }
        if (ts > endedAtMs) {
          endedAtMs = ts;
        }
      };

      const lines = content.split(/\r?\n/);
      for (let lineIndex = 0; lineIndex < lines.length; lineIndex += 1) {
        const rawLine = lines[lineIndex]!.trim();
        if (rawLine.length === 0) {
          continue;
        }

        let parsed: unknown;
        try {
          parsed = JSON.parse(rawLine);
        } catch {
          warnings.push(
            `codex: skipped malformed JSON line ${lineIndex + 1} in ${fileLabel}`,
          );
          continue;
        }

        if (!isRecord(parsed)) {
          continue;
        }

        const entryType = readNonEmptyString(parsed.type);
        const payload = isRecord(parsed.payload) ? parsed.payload : null;
        if (entryType === "event_msg" && payload?.type === "thread_settings_applied") {
          continue;
        }
        const entryTimestampMs = parseTimestampMs(parsed.timestamp);
        touchTimestamp(entryTimestampMs);
        if (
          entryTimestampMs !== null &&
          (entryType === "turn_context" ||
            entryType === "event_msg" ||
            entryType === "response_item")
        ) {
          activityTimestampsMs.push(entryTimestampMs);
        }

        switch (entryType) {
          case "session_meta": {
            if (payload === null) {
              break;
            }
            const metaId =
              readNonEmptyString(payload.id) ??
              readNonEmptyString(payload.session_id);
            if (metaId !== null) {
              sessionId = metaId;
            }
            const metaCwd = readNonEmptyString(payload.cwd);
            if (metaCwd !== null && rawWorkspacePath === null) {
              rawWorkspacePath = metaCwd;
            }
            const metaModel = readNonEmptyString(payload.model);
            if (metaModel !== null && activeModel === "unknown") {
              activeModel = metaModel;
            }
            touchTimestamp(parseTimestampMs(payload.timestamp));
            break;
          }

          case "turn_context": {
            if (payload === null) {
              break;
            }
            const turnModel = readNonEmptyString(payload.model);
            if (turnModel !== null) {
              activeModel = turnModel;
            }
            const turnCwd = readNonEmptyString(payload.cwd);
            if (turnCwd !== null && rawWorkspacePath === null) {
              rawWorkspacePath = turnCwd;
            }
            break;
          }

          case "event_msg": {
            if (payload === null) {
              break;
            }
            const payloadType = readNonEmptyString(payload.type);
            if (payloadType === "token_count") {
              const info = isRecord(payload.info) ? payload.info : null;
              if (info === null) {
                break;
              }
              const totalUsage = extractCodexUsage(info.total_token_usage);
              const lastUsage = extractCodexUsage(info.last_token_usage);

              let delta: CodexTokenCounts;
              if (totalUsage !== null) {
                const sig = usageSignature(totalUsage);
                if (lastTotalSignature !== null && sig === lastTotalSignature) {
                  break;
                }
                if (lastUsage !== null) {
                  delta = lastUsage;
                } else if (prevTotalUsage !== null) {
                  delta = diffCodexUsage(prevTotalUsage, totalUsage);
                } else {
                  delta = totalUsage;
                }
                lastTotalSignature = sig;
                prevTotalUsage = totalUsage;
              } else if (lastUsage !== null) {
                delta = lastUsage;
              } else {
                break;
              }

              const normalized = normalizeTokens(delta, "openai-inclusive");
              const modelName =
                activeModel !== "unknown"
                  ? activeModel
                  : (readNonEmptyString(info.model) ??
                    readNonEmptyString(payload.model) ??
                    "unknown");
              const existing = models[modelName];
              models[modelName] = existing
                ? sumTokens(existing, normalized)
                : normalized;
            } else if (payloadType === "agent_message") {
              messageCount += 1;
              if (entryTimestampMs !== null) {
                recordHourHit(
                  hourCounts,
                  entryTimestampMs,
                  options.hostTimeZone,
                );
              }
            }
            break;
          }

          case "response_item": {
            if (payload === null) {
              break;
            }
            const payloadType = readNonEmptyString(payload.type);
            if (
              payloadType === "function_call" ||
              payloadType === "custom_tool_call"
            ) {
              const toolName = readNonEmptyString(payload.name);
              if (toolName !== null) {
                const callId = readNonEmptyString(payload.call_id);
                if (callId === null || !seenCallIds.has(callId)) {
                  if (callId !== null) {
                    seenCallIds.add(callId);
                  }
                  toolCalls[toolName] = (toolCalls[toolName] ?? 0) + 1;
                }
              }
            } else if (payloadType === "message") {
              const role = readNonEmptyString(payload.role);
              if (role === null || role === "user" || role === "assistant") {
                messageCount += 1;
                if (entryTimestampMs !== null) {
                  recordHourHit(
                    hourCounts,
                    entryTimestampMs,
                    options.hostTimeZone,
                  );
                }
              }
            }
            break;
          }

          default:
            break;
        }
      }

      if (!Number.isFinite(startedAtMs) || !Number.isFinite(endedAtMs)) {
        continue;
      }

      if (
        !isWithinWindow(
          startedAtMs,
          endedAtMs,
          options.sinceUtcMs,
          options.untilUtcMs,
        )
      ) {
        continue;
      }

      const record = buildSessionRecord({
        hostId: options.hostId,
        hostTimeZone: options.hostTimeZone,
        provider: "codex",
        source: "codex",
        sessionId,
        rawWorkspacePath,
        startedAtMs,
        endedAtMs,
        activityTimestampsMs,
        models,
        tokenDefinitionApplied: "openai-inclusive",
        behavior: {
          toolCalls,
          messageCount,
          hourCounts,
        },
      });

      if (record !== null) {
        const existing = sessionsById.get(record.sessionId);
        if (!existing || isRicherRecord(record, existing)) {
          sessionsById.set(record.sessionId, record);
        }
      }
    }

    const sessions = [...sessionsById.values()].sort((a, b) => {
      if (a.startedAtUtc !== b.startedAtUtc) {
        return a.startedAtUtc < b.startedAtUtc ? -1 : 1;
      }
      return a.sessionId < b.sessionId ? -1 : a.sessionId > b.sessionId ? 1 : 0;
    });

    return {
      sessions,
      coverage: [
        deriveProviderCoverage({
          provider: "codex",
          source: "codex",
          sessions,
          partial: warnings.length > 0,
          partialReason: "Skipped malformed transcript data",
        }),
      ],
      warnings,
    };
  },
};
