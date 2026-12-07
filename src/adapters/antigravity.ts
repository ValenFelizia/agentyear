import { readdir, readFile, stat } from "node:fs/promises";
import path from "node:path";
import { hashWorkspacePath, normalizeTokens } from "../domain/normalize.js";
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
} from "./shared.js";

const SKIP_DIRS = new Set([
  "steps",
  "scratch",
  ".user_uploaded",
  "node_modules",
  ".git",
  "code_tracker",
  "annotations",
  "browser_recordings",
]);

interface SessionTranscriptCandidates {
  readonly primary: string[];
  readonly full: string[];
  readonly chunks: string[];
}

type JsonRecord = Record<string, unknown>;

function isJsonRecord(value: unknown): value is JsonRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function firstNonEmptyString(...values: readonly unknown[]): string | null {
  for (const value of values) {
    if (typeof value === "string") {
      const trimmed = value.trim();
      if (trimmed.length > 0) {
        return trimmed;
      }
    }
  }
  return null;
}

function firstNumber(...values: readonly unknown[]): number | undefined {
  for (const value of values) {
    if (typeof value === "number" && Number.isFinite(value)) {
      return value;
    }
  }
  return undefined;
}

function parseTimestampMs(value: unknown): number | null {
  if (typeof value === "number") {
    if (!Number.isFinite(value) || value <= 0) {
      return null;
    }
    return value < 1e11 ? Math.floor(value * 1000) : Math.floor(value);
  }
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (trimmed.length === 0) {
      return null;
    }
    const parsed = Date.parse(trimmed);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
  }
  return null;
}

function formatError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

const SESSION_UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Only `brain/<uuid>/` yields a trusted, opaque session id. Any other layout
// falls back to a hash of the session directory so raw directory names (which
// may be repo names) never reach the ledger or studio payload.
function deriveSessionId(filePath: string): string {
  const resolved = path.resolve(filePath);
  const segments = resolved.split(/[\\/]/).filter((segment) => segment.length > 0);

  for (let i = segments.length - 2; i >= 0; i -= 1) {
    if (segments[i] === "brain") {
      const next = segments[i + 1];
      if (next !== undefined && SESSION_UUID_PATTERN.test(next)) {
        return next;
      }
    }
  }

  return `ag-${hashWorkspacePath(deriveFallbackSessionDir(resolved)) ?? "unknown"}`;
}

function deriveFallbackSessionDir(resolvedFilePath: string): string {
  const parentDir = path.dirname(resolvedFilePath);

  const segments = resolvedFilePath.split(/[\\/]/);
  const systemIndex = segments.lastIndexOf(".system_generated");
  if (systemIndex >= 1) {
    return segments.slice(0, systemIndex).join("/");
  }

  if (path.basename(parentDir) === "transcript") {
    const chunksDir = path.dirname(parentDir);
    if (path.basename(chunksDir) === "chunks") {
      const aboveChunks = path.dirname(chunksDir);
      return path.basename(aboveChunks) === "logs"
        ? path.dirname(aboveChunks)
        : aboveChunks;
    }
  }

  return parentDir;
}

function getOrCreateCandidates(
  map: Map<string, SessionTranscriptCandidates>,
  sessionId: string,
): SessionTranscriptCandidates {
  let entry = map.get(sessionId);
  if (entry === undefined) {
    entry = { primary: [], full: [], chunks: [] };
    map.set(sessionId, entry);
  }
  return entry;
}

function classifyAndRegister(
  filePath: string,
  fileName: string,
  candidatesBySession: Map<string, SessionTranscriptCandidates>,
): void {
  const segments = path
    .resolve(filePath)
    .split(/[\\/]/)
    .filter((segment) => segment.length > 0);
  const parent = segments[segments.length - 2];
  const grandParent = segments[segments.length - 3];

  if (grandParent === "chunks" && parent === "transcript") {
    if (fileName.endsWith(".jsonl")) {
      const sessionId = deriveSessionId(filePath);
      getOrCreateCandidates(candidatesBySession, sessionId).chunks.push(
        filePath,
      );
    }
    return;
  }

  if (segments.includes("chunks")) {
    return;
  }

  if (fileName === "transcript.jsonl") {
    const sessionId = deriveSessionId(filePath);
    getOrCreateCandidates(candidatesBySession, sessionId).primary.push(
      filePath,
    );
  } else if (fileName === "transcript_full.jsonl") {
    const sessionId = deriveSessionId(filePath);
    getOrCreateCandidates(candidatesBySession, sessionId).full.push(filePath);
  }
}

async function discoverTranscriptCandidates(
  roots: readonly string[],
): Promise<Map<string, SessionTranscriptCandidates>> {
  const candidatesBySession = new Map<string, SessionTranscriptCandidates>();

  async function visit(currentDir: string): Promise<void> {
    let entries;
    try {
      entries = await readdir(currentDir, { withFileTypes: true });
    } catch {
      return;
    }

    for (const entry of entries) {
      const fullPath = path.join(currentDir, entry.name);
      if (entry.isDirectory()) {
        if (SKIP_DIRS.has(entry.name)) {
          continue;
        }
        if (
          entry.name === "transcript_full" &&
          path.basename(currentDir) === "chunks"
        ) {
          continue;
        }
        await visit(fullPath);
      } else if (entry.isFile() && entry.name.endsWith(".jsonl")) {
        classifyAndRegister(fullPath, entry.name, candidatesBySession);
      }
    }
  }

  for (const root of roots) {
    let rootStat;
    try {
      rootStat = await stat(root);
    } catch {
      continue;
    }

    if (rootStat.isFile()) {
      classifyAndRegister(root, path.basename(root), candidatesBySession);
    } else if (rootStat.isDirectory()) {
      await visit(root);
    }
  }

  return candidatesBySession;
}

function selectSessionFiles(
  candidates: SessionTranscriptCandidates,
): readonly string[] {
  const sortStrings = (list: string[]): string[] =>
    [...list].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));

  if (candidates.primary.length > 0) {
    const sorted = sortStrings(candidates.primary);
    const first = sorted[0];
    return first !== undefined ? [first] : [];
  }
  if (candidates.full.length > 0) {
    const sorted = sortStrings(candidates.full);
    const first = sorted[0];
    return first !== undefined ? [first] : [];
  }
  return sortStrings(candidates.chunks);
}

async function parseSessionFiles(
  sessionId: string,
  files: readonly string[],
  options: ProviderScanOptions,
  warnings: string[],
): Promise<NormalizedSessionRecord | null> {
  let startedAtMs: number | null = null;
  let endedAtMs: number | null = null;
  const activityTimestampsMs: number[] = [];
  let messageCount = 0;
  let rawWorkspacePath: string | null = null;
  let lastSeenModel: string | null = null;
  const models: Record<string, NormalizedTokens> = {};
  const toolCalls: Record<string, number> = {};
  const hourCounts: Record<number, number> = {};

  for (const filePath of files) {
    let content: string;
    try {
      content = await readFile(filePath, "utf8");
    } catch {
      warnings.push(
        `Failed to read Antigravity transcript (${sessionId}/${path.basename(filePath)}).`,
      );
      continue;
    }

    const lines = content.split(/\r?\n/);
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i]?.trim();
      if (!line) {
        continue;
      }

      let parsed: unknown;
      try {
        parsed = JSON.parse(line);
      } catch {
        warnings.push(
          `Skipping corrupt JSONL line ${i + 1} in Antigravity session ${sessionId}.`,
        );
        continue;
      }

      if (!isJsonRecord(parsed)) {
        warnings.push(
          `Skipping non-object JSONL line ${i + 1} in Antigravity session ${sessionId}.`,
        );
        continue;
      }

      if (rawWorkspacePath === null) {
        rawWorkspacePath = firstNonEmptyString(
          parsed["cwd"],
          parsed["workspace"],
          parsed["workspace_path"],
        );
      }

      const timestampMs = parseTimestampMs(
        parsed["created_at"] ?? parsed["createdAt"] ?? parsed["timestamp"],
      );
      if (timestampMs !== null) {
        activityTimestampsMs.push(timestampMs);
        if (startedAtMs === null || timestampMs < startedAtMs) {
          startedAtMs = timestampMs;
        }
        if (endedAtMs === null || timestampMs > endedAtMs) {
          endedAtMs = timestampMs;
        }
      }

      const stepType = firstNonEmptyString(parsed["type"]);
      const isDialogueStep =
        stepType === "USER_INPUT" || stepType === "PLANNER_RESPONSE";
      if (isDialogueStep) {
        messageCount += 1;
        if (timestampMs !== null) {
          recordHourHit(hourCounts, timestampMs, options.hostTimeZone);
        }
      }

      const rawToolCalls = parsed["tool_calls"];
      if (Array.isArray(rawToolCalls)) {
        for (const call of rawToolCalls) {
          if (!isJsonRecord(call)) {
            continue;
          }
          const toolName = firstNonEmptyString(call["name"], call["tool_name"]);
          if (toolName !== null) {
            toolCalls[toolName] = (toolCalls[toolName] ?? 0) + 1;
          }
        }
      }

      const stepModel = firstNonEmptyString(parsed["model"]);
      if (stepModel !== null) {
        lastSeenModel = stepModel;
      }

      const usageObj = isJsonRecord(parsed["usage"]) ? parsed["usage"] : null;
      const rawInput = firstNumber(
        parsed["input_tokens"],
        usageObj?.["input_tokens"],
      );
      const rawCacheRead = firstNumber(
        parsed["cache_read_tokens"],
        usageObj?.["cache_read_tokens"],
      );
      const rawCacheCreate = firstNumber(
        parsed["cache_creation_tokens"],
        parsed["cache_write_tokens"],
        usageObj?.["cache_creation_tokens"],
        usageObj?.["cache_write_tokens"],
      );
      const rawOutput = firstNumber(
        parsed["output_tokens"],
        usageObj?.["output_tokens"],
      );
      const rawReasoning = firstNumber(
        parsed["reasoning_tokens"],
        parsed["thinking_tokens"],
        usageObj?.["reasoning_tokens"],
        usageObj?.["thinking_tokens"],
      );

      if (
        rawInput !== undefined ||
        rawCacheRead !== undefined ||
        rawCacheCreate !== undefined ||
        rawOutput !== undefined ||
        rawReasoning !== undefined
      ) {
        // Real Antigravity transcript.jsonl logs report `input_tokens` (uncached)
        // and `cache_read_tokens` (cached) as separate split buckets (so cached
        // reads routinely exceed `input_tokens` on warm turns).
        const normalized = normalizeTokens(
          {
            inputTokens: rawInput,
            cachedInputTokens: rawCacheRead,
            cacheCreationTokens: rawCacheCreate,
            outputTokens: rawOutput,
            reasoningTokens: rawReasoning,
          },
          "anthropic-split",
        );

        if (totalTokenCount(normalized) > 0) {
          const modelId = stepModel ?? lastSeenModel ?? "unknown";
          const existing = models[modelId];
          models[modelId] = existing
            ? sumTokens(existing, normalized)
            : normalized;

          if (!isDialogueStep && timestampMs !== null) {
            recordHourHit(hourCounts, timestampMs, options.hostTimeZone);
          }
        }
      }
    }
  }

  if (startedAtMs === null || endedAtMs === null) {
    return null;
  }

  if (
    !isWithinWindow(
      startedAtMs,
      endedAtMs,
      options.sinceUtcMs,
      options.untilUtcMs,
    )
  ) {
    return null;
  }

  return buildSessionRecord({
    hostId: options.hostId,
    hostTimeZone: options.hostTimeZone,
    provider: "antigravity",
    source: "antigravity",
    sessionId,
    rawWorkspacePath,
    startedAtMs,
    endedAtMs,
    activityTimestampsMs,
    models,
    tokenDefinitionApplied: "anthropic-split",
    behavior: {
      toolCalls,
      messageCount,
      hourCounts,
    },
  });
}

export const antigravityAdapter: ProviderAdapter = {
  id: "antigravity",
  providersCovered: ["antigravity"],

  detectRoots(
    env: NodeJS.ProcessEnv,
    homeDir: string,
  ): Promise<readonly string[]> {
    return detectAdapterRoots("antigravity", env, homeDir);
  },

  async scan(options: ProviderScanOptions): Promise<ProviderScanResult> {
    const warnings: string[] = [];
    const sessions: NormalizedSessionRecord[] = [];
    const candidatesBySession = await discoverTranscriptCandidates(
      options.roots,
    );

    const sortedSessionIds = [...candidatesBySession.keys()].sort((a, b) =>
      a < b ? -1 : a > b ? 1 : 0,
    );

    for (const sessionId of sortedSessionIds) {
      const candidates = candidatesBySession.get(sessionId);
      if (candidates === undefined) {
        continue;
      }
      const selectedFiles = selectSessionFiles(candidates);
      if (selectedFiles.length === 0) {
        continue;
      }
      const record = await parseSessionFiles(
        sessionId,
        selectedFiles,
        options,
        warnings,
      );
      if (record !== null) {
        sessions.push(record);
      }
    }

    sessions.sort((a, b) =>
      a.startedAtUtc !== b.startedAtUtc
        ? a.startedAtUtc < b.startedAtUtc
          ? -1
          : 1
        : a.sessionId < b.sessionId
          ? -1
          : a.sessionId > b.sessionId
            ? 1
            : 0,
    );

    return {
      sessions,
      coverage: [
        deriveProviderCoverage({
          provider: "antigravity",
          source: "antigravity",
          sessions,
          partial: warnings.length > 0,
          partialReason: "Skipped malformed transcript data",
        }),
      ],
      warnings,
    };
  },
};
