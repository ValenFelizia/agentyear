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

interface ClaudeRawUsage {
  readonly inputTokens: number | undefined;
  readonly cachedInputTokens: number | undefined;
  readonly cacheCreationTokens: number | undefined;
  readonly outputTokens: number | undefined;
  readonly reasoningTokens: number | undefined;
}

interface ClaudeAssistantTurn {
  model: string;
  usage: ClaudeRawUsage | null;
  timestampMs: number | null;
  anonymousToolNames: string[];
}

interface ClaudeSessionAccumulator {
  readonly sessionId: string;
  rawWorkspacePath: string | null;
  startedAtMs: number;
  endedAtMs: number;
  readonly activityTimestampsMs: number[];
  userMessageCount: number;
  readonly seenUserUuids: Set<string>;
  readonly userHourCounts: Record<number, number>;
  readonly seenToolUseIds: Set<string>;
  readonly toolCalls: Record<string, number>;
  readonly assistantTurns: Map<string, ClaudeAssistantTurn>;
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
  if (base.endsWith(".jsonl")) {
    return base.slice(0, -".jsonl".length);
  }
  return base;
}

function extractClaudeUsage(raw: unknown): ClaudeRawUsage | null {
  if (!isRecord(raw)) {
    return null;
  }

  const inputTokens = readOptionalNumber(raw.input_tokens);
  const cachedInputTokens = readOptionalNumber(raw.cache_read_input_tokens);
  const cacheCreationTokens = readOptionalNumber(
    raw.cache_creation_input_tokens,
  );
  const outputTokens = readOptionalNumber(raw.output_tokens);
  const details = isRecord(raw.output_tokens_details)
    ? raw.output_tokens_details
    : null;
  const reasoningTokens =
    readOptionalNumber(details?.reasoning_tokens) ??
    readOptionalNumber(raw.reasoning_tokens);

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

function maxOptional(
  a: number | undefined,
  b: number | undefined,
): number | undefined {
  if (a === undefined) {
    return b;
  }
  if (b === undefined) {
    return a;
  }
  return Math.max(a, b);
}

function mergeClaudeUsage(
  prev: ClaudeRawUsage,
  next: ClaudeRawUsage,
): ClaudeRawUsage {
  const prevOut = prev.outputTokens ?? 0;
  const nextOut = next.outputTokens ?? 0;

  if (nextOut > prevOut) {
    return {
      inputTokens: next.inputTokens ?? prev.inputTokens,
      cachedInputTokens: next.cachedInputTokens ?? prev.cachedInputTokens,
      cacheCreationTokens: next.cacheCreationTokens ?? prev.cacheCreationTokens,
      outputTokens: next.outputTokens,
      reasoningTokens: next.reasoningTokens ?? prev.reasoningTokens,
    };
  }

  if (nextOut < prevOut) {
    return {
      inputTokens: prev.inputTokens ?? next.inputTokens,
      cachedInputTokens: prev.cachedInputTokens ?? next.cachedInputTokens,
      cacheCreationTokens: prev.cacheCreationTokens ?? next.cacheCreationTokens,
      outputTokens: prev.outputTokens,
      reasoningTokens: prev.reasoningTokens ?? next.reasoningTokens,
    };
  }

  return {
    inputTokens: maxOptional(prev.inputTokens, next.inputTokens),
    cachedInputTokens: maxOptional(
      prev.cachedInputTokens,
      next.cachedInputTokens,
    ),
    cacheCreationTokens: maxOptional(
      prev.cacheCreationTokens,
      next.cacheCreationTokens,
    ),
    outputTokens: maxOptional(prev.outputTokens, next.outputTokens),
    reasoningTokens: maxOptional(prev.reasoningTokens, next.reasoningTokens),
  };
}

function buildAssistantDedupeKey(
  messageId: string | null,
  requestId: string | null,
  fileIndex: number,
  lineIndex: number,
): string {
  if (messageId !== null && requestId !== null) {
    return `mr:${messageId}\0${requestId}`;
  }
  if (messageId !== null) {
    return `m:${messageId}`;
  }
  if (requestId !== null) {
    return `r:${requestId}`;
  }
  return `l:${fileIndex}:${lineIndex}`;
}

function getOrCreateSession(
  sessionsById: Map<string, ClaudeSessionAccumulator>,
  sessionId: string,
): ClaudeSessionAccumulator {
  let existing = sessionsById.get(sessionId);
  if (!existing) {
    existing = {
      sessionId,
      rawWorkspacePath: null,
      startedAtMs: Number.POSITIVE_INFINITY,
      endedAtMs: Number.NEGATIVE_INFINITY,
      activityTimestampsMs: [],
      userMessageCount: 0,
      seenUserUuids: new Set<string>(),
      userHourCounts: {},
      seenToolUseIds: new Set<string>(),
      toolCalls: {},
      assistantTurns: new Map<string, ClaudeAssistantTurn>(),
    };
    sessionsById.set(sessionId, existing);
  }
  return existing;
}

function updateTimestampBounds(
  session: ClaudeSessionAccumulator,
  timestampMs: number | null,
): void {
  if (timestampMs === null) {
    return;
  }
  session.activityTimestampsMs.push(timestampMs);
  if (timestampMs < session.startedAtMs) {
    session.startedAtMs = timestampMs;
  }
  if (timestampMs > session.endedAtMs) {
    session.endedAtMs = timestampMs;
  }
}

export const claudeAdapter: ProviderAdapter = {
  id: "claude",
  providersCovered: ["claude"],

  detectRoots(
    env: NodeJS.ProcessEnv,
    homeDir: string,
  ): Promise<readonly string[]> {
    return detectAdapterRoots("claude", env, homeDir);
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

    const sessionsById = new Map<string, ClaudeSessionAccumulator>();

    for (let fileIndex = 0; fileIndex < files.length; fileIndex += 1) {
      const filePath = files[fileIndex]!;
      const fileLabel = path.basename(filePath);
      const fallbackSessionId = extractFileStem(filePath);

      let content: string;
      try {
        content = await readFile(filePath, "utf8");
      } catch {
        warnings.push(`claude: failed to read ${fileLabel}`);
        continue;
      }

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
            `claude: skipped malformed JSON line ${lineIndex + 1} in ${fileLabel}`,
          );
          continue;
        }

        if (!isRecord(parsed)) {
          continue;
        }

        const entryType = readNonEmptyString(parsed.type);
        const message = isRecord(parsed.message) ? parsed.message : null;
        const messageRole = message ? readNonEmptyString(message.role) : null;
        const isUser = entryType === "user";
        const isAssistant =
          entryType === "assistant" || messageRole === "assistant";

        const sessionId =
          readNonEmptyString(parsed.sessionId) ?? fallbackSessionId;
        if (sessionId.length === 0) {
          continue;
        }

        const session = getOrCreateSession(sessionsById, sessionId);
        const cwd = readNonEmptyString(parsed.cwd);
        if (cwd !== null && session.rawWorkspacePath === null) {
          session.rawWorkspacePath = cwd;
        }

        const timestampMs = parseTimestampMs(parsed.timestamp);
        if (isUser || isAssistant) {
          updateTimestampBounds(session, timestampMs);
        }

        if (isUser) {
          const uuid = readNonEmptyString(parsed.uuid);
          if (uuid === null || !session.seenUserUuids.has(uuid)) {
            if (uuid !== null) {
              session.seenUserUuids.add(uuid);
            }
            session.userMessageCount += 1;
            if (timestampMs !== null) {
              recordHourHit(
                session.userHourCounts,
                timestampMs,
                options.hostTimeZone,
              );
            }
          }
          continue;
        }

        if (!isAssistant || message === null) {
          continue;
        }

        const messageId = readNonEmptyString(message.id);
        const requestId = readNonEmptyString(parsed.requestId);
        const model = readNonEmptyString(message.model) ?? "unknown";
        const usage = extractClaudeUsage(message.usage);

        const anonymousToolNames: string[] = [];
        if (Array.isArray(message.content)) {
          for (const block of message.content) {
            if (!isRecord(block) || block.type !== "tool_use") {
              continue;
            }
            const toolName = readNonEmptyString(block.name);
            if (toolName === null) {
              continue;
            }
            const toolId = readNonEmptyString(block.id);
            if (toolId !== null) {
              if (!session.seenToolUseIds.has(toolId)) {
                session.seenToolUseIds.add(toolId);
                session.toolCalls[toolName] =
                  (session.toolCalls[toolName] ?? 0) + 1;
              }
            } else {
              anonymousToolNames.push(toolName);
            }
          }
        }

        const dedupeKey = buildAssistantDedupeKey(
          messageId,
          requestId,
          fileIndex,
          lineIndex,
        );
        const existingTurn = session.assistantTurns.get(dedupeKey);
        if (!existingTurn) {
          session.assistantTurns.set(dedupeKey, {
            model,
            usage,
            timestampMs,
            anonymousToolNames,
          });
        } else {
          const prevOut = existingTurn.usage?.outputTokens ?? -1;
          const nextOut = usage?.outputTokens ?? -1;

          if (usage !== null) {
            existingTurn.usage =
              existingTurn.usage === null
                ? usage
                : mergeClaudeUsage(existingTurn.usage, usage);
          }

          if (
            model !== "unknown" &&
            (existingTurn.model === "unknown" || nextOut >= prevOut)
          ) {
            existingTurn.model = model;
          }

          if (
            timestampMs !== null &&
            (existingTurn.timestampMs === null ||
              timestampMs > existingTurn.timestampMs)
          ) {
            existingTurn.timestampMs = timestampMs;
          }

          if (
            anonymousToolNames.length > 0 &&
            (existingTurn.anonymousToolNames.length === 0 ||
              nextOut >= prevOut)
          ) {
            existingTurn.anonymousToolNames = anonymousToolNames;
          }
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
      const toolCalls: Record<string, number> = { ...session.toolCalls };
      const hourCounts: Record<number, number> = { ...session.userHourCounts };
      let messageCount = session.userMessageCount;

      for (const turn of session.assistantTurns.values()) {
        messageCount += 1;
        if (turn.timestampMs !== null) {
          recordHourHit(hourCounts, turn.timestampMs, options.hostTimeZone);
        }
        for (const toolName of turn.anonymousToolNames) {
          toolCalls[toolName] = (toolCalls[toolName] ?? 0) + 1;
        }
        if (turn.usage !== null) {
          const normalized = normalizeTokens(turn.usage, "anthropic-split");
          const existing = models[turn.model];
          models[turn.model] = existing
            ? sumTokens(existing, normalized)
            : normalized;
        }
      }

      const record = buildSessionRecord({
        hostId: options.hostId,
        hostTimeZone: options.hostTimeZone,
        provider: "claude",
        source: "claude",
        sessionId: session.sessionId,
        rawWorkspacePath: session.rawWorkspacePath,
        startedAtMs: session.startedAtMs,
        endedAtMs: session.endedAtMs,
        activityTimestampsMs: session.activityTimestampsMs,
        models,
        tokenDefinitionApplied: "anthropic-split",
        behavior: {
          toolCalls,
          messageCount,
          hourCounts,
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
          provider: "claude",
          source: "claude",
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
