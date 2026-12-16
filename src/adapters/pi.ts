import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { normalizeTokens } from "../domain/normalize.js";
import {
  compareStrings,
  fileStem,
  isRecord,
  parseTimestampMs,
} from "../domain/parse.js";
import type { NormalizedSessionRecord } from "../domain/types.js";
import type {
  ProviderAdapter,
  ProviderScanOptions,
  ProviderScanResult,
} from "./interface.js";
import { detectAdapterRoots } from "./locations.js";
import {
  buildSessionRecords,
  deriveProviderCoverage,
  isWithinWindow,
  recordHourHit,
  walkFiles,
  type UsageEntry,
} from "./shared.js";

/**
 * Pi keeps one JSONL session per file under
 * `<sessionDir>/<encoded-cwd>/<utc-start-ts>_<session-id>.jsonl`.
 *
 * Usage may appear on assistant `message` entries, `toolResult` messages/entries,
 * standalone `usage` entries, and `compaction` / `branch_summary` entries.
 * Pi reports `usage: { input, output, cacheRead, cacheWrite, reasoning }` where
 * `input` is uncached input and the four buckets are mutually exclusive
 * (anthropic-split), while `reasoning` is a subset of `output`.
 *
 * Forked/cloned sessions record `parentSession` on the `session` header and copy
 * ancestor entries verbatim with the same entry `id`s. When the parent file is
 * readable on disk, copied entries are dropped so they are counted once on the
 * parent; when the parent file is missing or unreadable, the fork retains them.
 *
 * Privacy: Pi-generated UUID session IDs are kept verbatim, while custom
 * `--session-id` values and file-stem fallbacks are SHA-256 hashed. `cwd` is
 * hashed into `workspaceHash` by `buildSessionRecords`.
 */

const SESSION_UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

interface PiRawUsage {
  readonly inputTokens: number | undefined;
  readonly cachedInputTokens: number | undefined;
  readonly cacheCreationTokens: number | undefined;
  readonly outputTokens: number | undefined;
  readonly reasoningTokens: number | undefined;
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
  readonly seenEntryIds: Set<string>;
  messageCount: number;
  /** Keyed by entry `id`, so replayed lines for an entry never double count. */
  readonly keyedUsage: Map<string, UsageEntry>;
  /** Fallback for usage-bearing entries that carry no entry `id`. */
  readonly unkeyedUsage: UsageEntry[];
}

/** Keeps Pi-generated UUID session IDs and SHA-256 hashes any other ID. */
export function opaquePiSessionId(rawId: string): string {
  const trimmed = rawId.trim();
  if (SESSION_UUID_PATTERN.test(trimmed)) {
    return trimmed;
  }
  const digest = createHash("sha256")
    .update(trimmed, "utf8")
    .digest("hex")
    .slice(0, 16);
  return `pi-${digest}`;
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

function normalizePathKey(targetPath: string): string {
  const resolved = path.resolve(targetPath);
  return process.platform === "win32" ? resolved.toLowerCase() : resolved;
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

function extractToolResultUsage(
  parsed: Record<string, unknown>,
  message: Record<string, unknown> | null,
): PiRawUsage | null {
  if (message !== null) {
    const fromMessage = extractPiUsage(message.usage);
    if (fromMessage !== null) {
      return fromMessage;
    }
    if (isRecord(message.toolResult)) {
      const fromNested = extractPiUsage(message.toolResult.usage);
      if (fromNested !== null) {
        return fromNested;
      }
    }
  }
  if (isRecord(parsed.toolResult)) {
    const fromParsed = extractPiUsage(parsed.toolResult.usage);
    if (fromParsed !== null) {
      return fromParsed;
    }
  }
  return extractPiUsage(parsed.usage);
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
      seenEntryIds: new Set<string>(),
      messageCount: 0,
      keyedUsage: new Map<string, UsageEntry>(),
      unkeyedUsage: [],
    };
    sessionsById.set(sessionId, existing);
  }
  return existing;
}

function updateTimestampBounds(
  session: PiSessionAccumulator,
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

function recordEntryActivity(
  session: PiSessionAccumulator,
  entryId: string | null,
  timestampMs: number | null,
  hostTimeZone: string,
): boolean {
  const isDuplicate = entryId !== null && session.seenEntryIds.has(entryId);
  if (entryId !== null) {
    session.seenEntryIds.add(entryId);
  }
  if (!isDuplicate && timestampMs !== null) {
    updateTimestampBounds(session, timestampMs);
    recordHourHit(session.hourCounts, timestampMs, hostTimeZone);
  }
  return isDuplicate;
}

function recordUsage(
  session: PiSessionAccumulator,
  entryId: string | null,
  timestampMs: number | null,
  model: string,
  rawUsage: PiRawUsage,
): void {
  const entry: UsageEntry = {
    atMs: timestampMs,
    model,
    tokens: normalizeTokens(rawUsage, "anthropic-split"),
  };
  if (entryId !== null) {
    session.keyedUsage.set(entryId, entry);
  } else {
    session.unkeyedUsage.push(entry);
  }
}

function collectEntryIdsFromLines(lines: readonly string[]): Set<string> {
  const ids = new Set<string>();
  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (trimmed.length === 0) {
      continue;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      continue;
    }
    if (!isRecord(parsed) || readNonEmptyString(parsed.type) === "session") {
      continue;
    }
    const id = readNonEmptyString(parsed.id);
    if (id !== null) {
      ids.add(id);
    }
  }
  return ids;
}

async function loadParentEntryIds(
  parentFilePath: string,
  cache: Map<string, ReadonlySet<string> | null>,
): Promise<ReadonlySet<string> | null> {
  const key = normalizePathKey(parentFilePath);
  const cached = cache.get(key);
  if (cached !== undefined) {
    return cached;
  }
  let content: string;
  try {
    content = await readFile(parentFilePath, "utf8");
  } catch {
    cache.set(key, null);
    return null;
  }
  const ids = collectEntryIdsFromLines(content.split(/\r?\n/));
  cache.set(key, ids);
  return ids;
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
        const key = normalizePathKey(filePath);
        if (!seenFiles.has(key)) {
          seenFiles.add(key);
          files.push(filePath);
        }
      }
    }

    const sessionsById = new Map<string, PiSessionAccumulator>();
    const entryIdsByFile = new Map<string, ReadonlySet<string> | null>();

    for (const filePath of files) {
      const fileLabel = path.basename(filePath);
      const fileKey = normalizePathKey(filePath);
      const fallbackSessionId = opaquePiSessionId(fileStem(filePath, [".jsonl"]));

      let content: string;
      try {
        content = await readFile(filePath, "utf8");
      } catch {
        warnings.push(`pi: failed to read ${fileLabel}`);
        continue;
      }

      const lines = content.split(/\r?\n/);
      const parsedEntries: Record<string, unknown>[] = [];
      const ownEntryIds = new Set<string>();
      let parentRef: string | null = null;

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
        parsedEntries.push(parsed);

        const entryType = readNonEmptyString(parsed.type);
        if (entryType === "session") {
          if (parentRef === null) {
            parentRef = readNonEmptyString(parsed.parentSession);
          }
        } else {
          const entryId = readNonEmptyString(parsed.id);
          if (entryId !== null) {
            ownEntryIds.add(entryId);
          }
        }
      }

      entryIdsByFile.set(fileKey, ownEntryIds);

      let parentEntryIds: ReadonlySet<string> | null = null;
      if (parentRef !== null) {
        const resolvedParent = path.resolve(path.dirname(filePath), parentRef);
        if (normalizePathKey(resolvedParent) !== fileKey) {
          parentEntryIds = await loadParentEntryIds(
            resolvedParent,
            entryIdsByFile,
          );
        }
      }

      let session: PiSessionAccumulator | null = null;
      let currentModel: string | null = null;

      for (const parsed of parsedEntries) {
        const entryType = readNonEmptyString(parsed.type);
        // Session-entry timestamps are naive in some builds; normalize here so a
        // malformed offset can never drag the session bounds out of the window.
        const entryTimestampMs = parseTimestampMs(
          parsed.timestamp,
          "milliseconds",
        );

        if (entryType === "session") {
          const rawId = readNonEmptyString(parsed.id);
          if (rawId === null) {
            continue;
          }
          session = getOrCreateSession(sessionsById, opaquePiSessionId(rawId));
          if (session.rawWorkspacePath === null) {
            const cwd = readNonEmptyString(parsed.cwd);
            if (cwd !== null) {
              session.rawWorkspacePath = cwd;
            }
          }
          updateTimestampBounds(session, entryTimestampMs);
          continue;
        }

        // Track the active model even across entries copied from a parent session
        // so fork-only compaction/usage/toolResult entries inherit the right model.
        if (entryType === "model_change") {
          const nextModel =
            readNonEmptyString(parsed.modelId) ??
            readNonEmptyString(parsed.model);
          if (nextModel !== null) {
            currentModel = nextModel;
          }
          continue;
        }

        const message =
          entryType === "message" && isRecord(parsed.message)
            ? parsed.message
            : null;
        const role = message !== null ? readNonEmptyString(message.role) : null;
        if (role === "assistant" && message !== null) {
          const msgModel = readNonEmptyString(message.model);
          if (msgModel !== null) {
            currentModel = msgModel;
          }
        }

        const entryId = readNonEmptyString(parsed.id);
        if (entryId !== null && parentEntryIds?.has(entryId)) {
          continue;
        }

        if (entryType === "message" && message !== null) {
          session ??= getOrCreateSession(sessionsById, fallbackSessionId);
          const isDuplicate = recordEntryActivity(
            session,
            entryId,
            entryTimestampMs,
            options.hostTimeZone,
          );

          if (!isDuplicate && (role === "user" || role === "assistant")) {
            session.messageCount += 1;
          }

          if (role === "assistant") {
            if (!isDuplicate && Array.isArray(message.content)) {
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
                  session.toolCalls[toolName] =
                    (session.toolCalls[toolName] ?? 0) + 1;
                }
              }
            }

            const usage = extractPiUsage(message.usage);
            if (usage !== null) {
              const model =
                readNonEmptyString(message.model) ??
                readNonEmptyString(parsed.model) ??
                currentModel ??
                "unknown";
              recordUsage(session, entryId, entryTimestampMs, model, usage);
            }
          } else if (role === "toolResult") {
            const usage = extractToolResultUsage(parsed, message);
            if (usage !== null) {
              const model =
                readNonEmptyString(message.model) ??
                readNonEmptyString(parsed.model) ??
                currentModel ??
                "unknown";
              recordUsage(session, entryId, entryTimestampMs, model, usage);
            }
          }
          continue;
        }

        if (entryType === "usage") {
          const usage =
            extractPiUsage(parsed.usage) ?? extractPiUsage(parsed);
          if (usage === null) {
            continue;
          }
          session ??= getOrCreateSession(sessionsById, fallbackSessionId);
          recordEntryActivity(
            session,
            entryId,
            entryTimestampMs,
            options.hostTimeZone,
          );
          const model =
            readNonEmptyString(parsed.model) ??
            (isRecord(parsed.usage)
              ? readNonEmptyString(parsed.usage.model)
              : null) ??
            currentModel ??
            "unknown";
          recordUsage(session, entryId, entryTimestampMs, model, usage);
          continue;
        }

        if (entryType === "compaction" || entryType === "branch_summary") {
          const usage = extractPiUsage(parsed.usage);
          if (usage === null) {
            continue;
          }
          session ??= getOrCreateSession(sessionsById, fallbackSessionId);
          recordEntryActivity(
            session,
            entryId,
            entryTimestampMs,
            options.hostTimeZone,
          );
          const model =
            readNonEmptyString(parsed.model) ?? currentModel ?? "unknown";
          recordUsage(session, entryId, entryTimestampMs, model, usage);
          continue;
        }

        if (entryType === "toolResult" || isRecord(parsed.toolResult)) {
          const usage = extractToolResultUsage(parsed, null);
          if (usage === null) {
            continue;
          }
          session ??= getOrCreateSession(sessionsById, fallbackSessionId);
          recordEntryActivity(
            session,
            entryId,
            entryTimestampMs,
            options.hostTimeZone,
          );
          const model =
            readNonEmptyString(parsed.model) ??
            (isRecord(parsed.toolResult)
              ? readNonEmptyString(parsed.toolResult.model)
              : null) ??
            currentModel ??
            "unknown";
          recordUsage(session, entryId, entryTimestampMs, model, usage);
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

      const usage: UsageEntry[] = [
        ...session.keyedUsage.values(),
        ...session.unkeyedUsage,
      ];

      sessions.push(
        ...buildSessionRecords({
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
          usage,
          tokenDefinitionApplied: "anthropic-split",
          behavior: {
            toolCalls: session.toolCalls,
            messageCount: session.messageCount,
            hourCounts: session.hourCounts,
          },
        }),
      );
    }

    sessions.sort((a, b) => {
      if (a.startedAtUtc !== b.startedAtUtc) {
        return compareStrings(a.startedAtUtc, b.startedAtUtc);
      }
      return compareStrings(a.sessionId, b.sessionId);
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
