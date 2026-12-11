import { readFile } from "node:fs/promises";
import path from "node:path";
import { normalizeTokens } from "../domain/normalize.js";
import { sumTokens } from "../domain/tokens.js";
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

/**
 * Pi keeps one JSONL session per file under
 * `<configDir>/sessions/<encoded-cwd>/<utc-start-ts>_<uuid>.jsonl`.
 *
 * Only `message` entries carry usage. Assistant messages report
 * `usage: { input, output, cacheRead, cacheWrite, reasoning, totalTokens }`
 * where `input` is uncached input and the four buckets are mutually exclusive
 * (anthropic-split), while `reasoning` is a subset of `output`.
 *
 * The session's own `cwd` field is the authoritative workspace path; the encoded
 * directory name is lossy and never decoded. Raw paths are hashed by
 * `buildSessionRecord` and never reach the ledger or recap payload.
 */

interface PiRawUsage {
  readonly inputTokens: number | undefined;
  readonly cachedInputTokens: number | undefined;
  readonly cacheCreationTokens: number | undefined;
  readonly outputTokens: number | undefined;
  readonly reasoningTokens: number | undefined;
}

interface PiAssistantTurn {
  model: string;
  usage: PiRawUsage | null;
  timestampMs: number | null;
}

interface PiSessionAccumulator {
  readonly sessionId: string;
  rawWorkspacePath: string | null;
  startedAtMs: number;
  endedAtMs: number;
  readonly activityTimestampsMs: number[];
  readonly hourCounts: Record<number, number>;
  readonly toolCalls: Record<string, number>;
  readonly seenToolCallIds: Set<string>;
  messageCount: number;
  /** One entry per assistant message id, so replayed lines never double count. */
  readonly assistantTurns: Map<string, PiAssistantTurn>;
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

function readOptionalNumber(value: unknown): number | undefined {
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
  return base.endsWith(".jsonl") ? base.slice(0, -".jsonl".length) : base;
}

function extractPiUsage(raw: unknown): PiRawUsage | null {
  if (!isRecord(raw)) {
    return null;
  }
  const inputTokens = readOptionalNumber(raw.input);
  const cachedInputTokens = readOptionalNumber(raw.cacheRead);
  const cacheCreationTokens = readOptionalNumber(raw.cacheWrite);
  const outputTokens = readOptionalNumber(raw.output);
  const reasoningTokens = readOptionalNumber(raw.reasoning);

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
    inputTokens,
    cachedInputTokens,
    cacheCreationTokens,
    outputTokens,
    reasoningTokens,
  };
}

function mergePiUsage(prev: PiRawUsage, next: PiRawUsage): PiRawUsage {
  // Streaming/partial retries of the same assistant message report a growing
  // total; keep the larger per-bucket count rather than summing them.
  return {
    inputTokens: Math.max(prev.inputTokens ?? 0, next.inputTokens ?? 0),
    cachedInputTokens: Math.max(
      prev.cachedInputTokens ?? 0,
      next.cachedInputTokens ?? 0,
    ),
    cacheCreationTokens: Math.max(
      prev.cacheCreationTokens ?? 0,
      next.cacheCreationTokens ?? 0,
    ),
    outputTokens: Math.max(prev.outputTokens ?? 0, next.outputTokens ?? 0),
    reasoningTokens: Math.max(
      prev.reasoningTokens ?? 0,
      next.reasoningTokens ?? 0,
    ),
  };
}

function getOrCreateSession(
  sessionsById: Map<string, PiSessionAccumulator>,
  sessionId: string,
): PiSessionAccumulator {
  let existing = sessionsById.get(sessionId);
  if (!existing) {
    existing = {
      sessionId,
      rawWorkspacePath: null,
      startedAtMs: Number.POSITIVE_INFINITY,
      endedAtMs: Number.NEGATIVE_INFINITY,
      activityTimestampsMs: [],
      hourCounts: {},
      toolCalls: {},
      seenToolCallIds: new Set<string>(),
      messageCount: 0,
      assistantTurns: new Map<string, PiAssistantTurn>(),
    };
    sessionsById.set(sessionId, existing);
  }
  return existing;
}

export const piAdapter: ProviderAdapter = {
  id: "pi",
  providersCovered: ["pi"],

  detectRoots(
    env: NodeJS.ProcessEnv,
    homeDir: string,
  ): Promise<readonly string[]> {
    return detectAdapterRoots("pi", env, homeDir);
  },

  async scan(options: ProviderScanOptions): Promise<ProviderScanResult> {
    const warnings: string[] = [];
    const seenFiles = new Set<string>();
    const files: string[] = [];

    for (const root of options.roots) {
      const found = await walkFiles(root, (_, name) => name.endsWith(".jsonl"));
      for (const filePath of found) {
        const resolved = path.resolve(filePath);
        if (!seenFiles.has(resolved)) {
          seenFiles.add(resolved);
          files.push(filePath);
        }
      }
    }

    const sessionsById = new Map<string, PiSessionAccumulator>();

    for (const filePath of files) {
      const fileLabel = path.basename(filePath);
      const fallbackSessionId = extractFileStem(filePath);

      let content: string;
      try {
        content = await readFile(filePath, "utf8");
      } catch {
        warnings.push(`pi: failed to read ${fileLabel}`);
        continue;
      }

      const lines = content.split(/\r?\n/);
      let session: PiSessionAccumulator | null = null;
      let sessionStartedAtMs: number | null = null;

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
            `pi: skipped malformed JSON line ${lineIndex + 1} in ${fileLabel}`,
          );
          continue;
        }
        if (!isRecord(parsed)) {
          continue;
        }

        const entryType = readNonEmptyString(parsed.type);
        // Session-entry timestamps are naive in some builds; normalize here so a
        // malformed offset can never drag the session bounds out of the window.
        const entryTimestampMs = parseTimestampMs(parsed.timestamp);

        if (entryType === "session") {
          const id = readNonEmptyString(parsed.id);
          if (id === null) {
            continue;
          }
          sessionStartedAtMs = entryTimestampMs;
          session = getOrCreateSession(sessionsById, id);
          if (session.rawWorkspacePath === null) {
            const cwd = readNonEmptyString(parsed.cwd);
            if (cwd !== null) {
              session.rawWorkspacePath = cwd;
            }
          }
          if (sessionStartedAtMs !== null) {
            session.activityTimestampsMs.push(sessionStartedAtMs);
            if (sessionStartedAtMs < session.startedAtMs) {
              session.startedAtMs = sessionStartedAtMs;
            }
            if (sessionStartedAtMs > session.endedAtMs) {
              session.endedAtMs = sessionStartedAtMs;
            }
          }
          continue;
        }

        if (entryType !== "message") {
          // model_change / thinking_level_change / context_edit / custom are
          // behavior-neutral for the recap and carry no usage.
          continue;
        }

        const message = isRecord(parsed.message) ? parsed.message : null;
        if (message === null) {
          continue;
        }
        if (session === null) {
          session = getOrCreateSession(sessionsById, fallbackSessionId);
        }

        const role = readNonEmptyString(message.role);
        const timestampMs = entryTimestampMs;
        if (timestampMs !== null) {
          session.activityTimestampsMs.push(timestampMs);
          if (timestampMs < session.startedAtMs) {
            session.startedAtMs = timestampMs;
          }
          if (timestampMs > session.endedAtMs) {
            session.endedAtMs = timestampMs;
          }
          recordHourHit(session.hourCounts, timestampMs, options.hostTimeZone);
        }

        if (role === "user" || role === "assistant") {
          session.messageCount += 1;
        }
        if (role !== "assistant") {
          // toolResult entries carry no usage and are already counted via the
          // assistant toolCall blocks that produced them.
          continue;
        }

        const model = readNonEmptyString(message.model) ?? "unknown";
        const usage = extractPiUsage(message.usage);
        const messageId = readNonEmptyString(message.id);
        const dedupeKey = messageId ?? `l:${lineIndex}`;

        const toolNames: string[] = [];
        if (Array.isArray(message.content)) {
          for (const block of message.content) {
            if (!isRecord(block) || block.type !== "toolCall") {
              continue;
            }
            const toolName = readNonEmptyString(block.name);
            if (toolName === null) {
              continue;
            }
            const toolId = readNonEmptyString(block.id);
            if (toolId !== null) {
              if (!session.seenToolCallIds.has(toolId)) {
                session.seenToolCallIds.add(toolId);
                session.toolCalls[toolName] =
                  (session.toolCalls[toolName] ?? 0) + 1;
              }
            } else {
              toolNames.push(toolName);
            }
          }
        }

        const existingTurn = session.assistantTurns.get(dedupeKey);
        if (existingTurn === undefined) {
          session.assistantTurns.set(dedupeKey, {
            model,
            usage,
            timestampMs,
          });
        } else {
          if (usage !== null) {
            existingTurn.usage =
              existingTurn.usage === null
                ? usage
                : mergePiUsage(existingTurn.usage, usage);
          }
          if (model !== "unknown" && existingTurn.model === "unknown") {
            existingTurn.model = model;
          }
          if (
            timestampMs !== null &&
            (existingTurn.timestampMs === null ||
              timestampMs > existingTurn.timestampMs)
          ) {
            existingTurn.timestampMs = timestampMs;
          }
        }
        for (const toolName of toolNames) {
          session.toolCalls[toolName] = (session.toolCalls[toolName] ?? 0) + 1;
        }
      }
    }

    const sessions: NormalizedSessionRecord[] = [];
    for (const session of sessionsById.values()) {
      if (
        !Number.isFinite(session.startedAtMs) ||
        !Number.isFinite(session.endedAtMs)
      ) {
        continue;
      }
      if (
        !isWithinWindow(
          session.startedAtMs,
          session.endedAtMs,
          options.sinceUtcMs,
          options.untilUtcMs,
        )
      ) {
        continue;
      }

      const models: Record<string, NormalizedTokens> = {};
      for (const turn of session.assistantTurns.values()) {
        if (turn.usage === null) {
          continue;
        }
        const normalized = normalizeTokens(turn.usage, "anthropic-split");
        const existing = models[turn.model];
        models[turn.model] = existing
          ? sumTokens(existing, normalized)
          : normalized;
      }

      const record = buildSessionRecord({
        hostId: options.hostId,
        hostTimeZone: options.hostTimeZone,
        provider: "pi",
        source: "pi",
        sessionId: session.sessionId,
        rawWorkspacePath: session.rawWorkspacePath,
        startedAtMs: session.startedAtMs,
        endedAtMs: session.endedAtMs,
        activityTimestampsMs: session.activityTimestampsMs,
        // Pi sessions are frequently resumed days later; run tracking keeps idle
        // gaps out of "longest stretch" and retains usage-less sessions as
        // behavior-only activity instead of dropping them.
        trackRun: true,
        models,
        tokenDefinitionApplied: "anthropic-split",
        behavior: {
          toolCalls: session.toolCalls,
          messageCount: session.messageCount,
          hourCounts: session.hourCounts,
        },
      });

      if (record !== null) {
        sessions.push(record);
      }
    }

    sessions.sort((a, b) => {
      if (a.startedAtUtc !== b.startedAtUtc) {
        return a.startedAtUtc < b.startedAtUtc ? -1 : 1;
      }
      return a.sessionId < b.sessionId ? -1 : a.sessionId > b.sessionId ? 1 : 0;
    });

    return {
      sessions,
      coverage: [
        deriveProviderCoverage({
          provider: "pi",
          source: "pi",
          sessions,
          ...(warnings.length > 0
            ? { partial: true, partialReason: "Skipped malformed transcript data" }
            : {}),
        }),
      ],
      warnings,
    };
  },
};