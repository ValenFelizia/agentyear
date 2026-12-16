import { createReadStream } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import { formatLocalDay, normalizeTokens } from "../domain/normalize.js";
import { baseSessionId, groupSessionRuns, isSessionAncestorId } from "../domain/sessionRuns.js";
import { totalTokenCount } from "../domain/tokens.js";
import type { CodexQuotaTurn, WeeklyQuotaReading } from "../domain/quota.js";
import type { NormalizedSessionRecord } from "../domain/types.js";
import type {
  ProviderAdapter,
  ProviderScanOptions,
  ProviderScanResult,
} from "./interface.js";
import {
  decompressRollout,
  decompressRolloutHeader,
  parseRolloutLine,
  ROLLOUT_LIMITS,
  RolloutLimitError,
  type RolloutLimits,
} from "./codexRollout.js";
import { detectAdapterRoots } from "./locations.js";
import {
  buildSessionRecords,
  deriveProviderCoverage,
  isWithinWindow,
  recordHourHit,
  walkFiles,
  withSessionAncestors,
  type UsageEntry,
} from "./shared.js";
import { fileStem, isRecord, parseTimestampMs } from "../domain/parse.js";

const FILE_TIME_SLACK_MS = 24 * 60 * 60 * 1000;

type RolloutRead =
  | { kind: "content"; content: Buffer }
  | { kind: "warning"; warning: string };

async function readRollout(filePath: string, limits: RolloutLimits): Promise<RolloutRead> {
  const compressed = filePath.endsWith(".jsonl.zst");
  const fileLabel = path.basename(filePath);
  try {
    if (!compressed) return { kind: "content", content: await readFile(filePath) };
    if ((await stat(filePath)).size > limits.maxCompressedBytes) {
      throw new RolloutLimitError("archive", limits.maxCompressedBytes);
    }
    return { kind: "content", content: decompressRollout(await readFile(filePath), limits) };
  } catch (error) {
    if (error instanceof RolloutLimitError) {
      return { kind: "warning", warning: `codex: skipped ${fileLabel}: ${error.message}` };
    }
    const operation = compressed ? "decompress" : "read";
    return { kind: "warning", warning: `codex: failed to ${operation} ${fileLabel}` };
  }
}

interface CodexTokenCounts {
  readonly inputTokens: number;
  readonly cachedInputTokens: number;
  readonly cacheCreationTokens: number;
  readonly outputTokens: number;
  readonly reasoningTokens: number;
}

function readNonEmptyString(value: unknown): string | null {
  if (typeof value !== "string") {
    return null;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function readParentId(payload: Record<string, unknown>): string | undefined {
  const source = isRecord(payload.source) ? payload.source : null;
  const subagent = isRecord(source?.subagent) ? source.subagent : null;
  const threadSpawn = isRecord(subagent?.thread_spawn) ? subagent.thread_spawn : null;
  const parentId = payload.parent_thread_id ?? threadSpawn?.parent_thread_id;
  return isSessionAncestorId(parentId) ? parentId : undefined;
}

function readThreadSpawnParentId(payload: Record<string, unknown>): string | undefined {
  const source = isRecord(payload.source) ? payload.source : null;
  const subagent = isRecord(source?.subagent) ? source.subagent : null;
  const threadSpawn = isRecord(subagent?.thread_spawn) ? subagent.thread_spawn : null;
  if (threadSpawn === null) return undefined;
  const parentId = threadSpawn.parent_thread_id ?? payload.parent_thread_id;
  return isSessionAncestorId(parentId) ? parentId : undefined;
}

// Throws RolloutLimitError so a skipped header is reported like a skipped scan.
async function readRolloutHeader(filePath: string, limits: RolloutLimits): Promise<unknown> {
  try {
    if (filePath.endsWith(".zst")) {
      if ((await stat(filePath)).size > limits.maxCompressedBytes) {
        throw new RolloutLimitError("archive", limits.maxCompressedBytes);
      }
      const header = decompressRolloutHeader(await readFile(filePath), limits);
      return parseRolloutLine(header, 0, header.length);
    }
    const chunks: Buffer[] = [];
    let length = 0;
    for await (const chunk of createReadStream(filePath)) {
      const newline = chunk.indexOf(10);
      const line = newline === -1 ? chunk : chunk.subarray(0, newline);
      chunks.push(line);
      length += line.length;
      if (length > limits.maxRecordBytes) {
        throw new RolloutLimitError("first line", limits.maxRecordBytes);
      }
      if (newline !== -1) break;
    }
    const firstLine = Buffer.concat(chunks, length);
    return parseRolloutLine(firstLine, 0, firstLine.length);
  } catch (error) {
    if (error instanceof RolloutLimitError) throw error;
    // Unreadable out-of-window headers contribute no ancestry.
  }
  return null;
}

function readNonNegativeInt(value: unknown): number | undefined {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
    return undefined;
  }
  return Math.floor(value);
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

const WEEK_MINUTES = 7 * 24 * 60;

/** The weekly meter of the main Codex limit. Other limits meter separate models. */
function readWeeklyQuota(rateLimits: unknown): WeeklyQuotaReading | null {
  if (!isRecord(rateLimits)) return null;
  const limitId = readNonEmptyString(rateLimits.limit_id);
  if (limitId !== null && limitId !== "codex") return null;
  const planType = readNonEmptyString(rateLimits.plan_type);
  for (const window of [rateLimits.primary, rateLimits.secondary]) {
    if (!isRecord(window) || window.window_minutes !== WEEK_MINUTES) continue;
    const { used_percent: usedPercent, resets_at: resetsAt } = window;
    if (typeof usedPercent !== "number" || typeof resetsAt !== "number") continue;
    if (!(usedPercent >= 0 && usedPercent <= 100) || !Number.isFinite(resetsAt)) continue;
    return {
      usedPercent,
      resetsAtMs: resetsAt * 1000,
      planType: planType !== null && PLAN_TYPE.test(planType) ? planType : null,
    };
  }
  return null;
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
    const rollouts = await findCodexRollouts(options);
    const scan = await scanCodexRollouts(options, rollouts);
    return mergeCodexRolloutScans([scan]);
  },
};

interface CodexRollout {
  readonly filePath: string;
  readonly size: number;
  readonly metadataOnly: boolean;
}

export async function findCodexRollouts(options: ProviderScanOptions): Promise<CodexRollout[]> {
  const files = new Map<string, string>();
  for (const root of options.roots) {
    const found = await walkFiles(
      root,
      (_, name) => name.endsWith(".jsonl") || name.endsWith(".jsonl.zst"),
    );
    for (const filePath of found) {
      const resolved = path.resolve(filePath);
      if (!files.has(resolved)) {
        files.set(resolved, filePath);
      }
    }
  }

  return Promise.all([...files.values()].map(async (filePath) => {
    try {
      // Codex appends activity as it happens. Metadata changes also catch
      // copies and restores that preserved mtime.
      const { mtimeMs, ctimeMs, birthtimeMs, size } = await stat(filePath);
      // One day of slack covers coarse filesystem timestamps and clock skew.
      const metadataOnly = Math.max(mtimeMs, ctimeMs, birthtimeMs) < options.sinceUtcMs - FILE_TIME_SLACK_MS;
      return { filePath, size: metadataOnly ? 0 : size, metadataOnly };
    } catch {
      // Let the read report inaccessible files.
      return { filePath, size: 0, metadataOnly: false };
    }
  }));
}

export interface CodexScanBatch {
  readonly options: ProviderScanOptions;
  readonly files: readonly CodexRollout[];
}

export interface CodexThreadSpawn {
  readonly hostId: string;
  readonly sessionId: string;
  readonly parentId: string;
  readonly localDay: string;
}

export interface CodexRolloutScan {
  readonly sessions: readonly NormalizedSessionRecord[];
  readonly warnings: readonly string[];
  readonly parents: ReadonlyMap<string, string>;
  readonly threadSpawns?: readonly CodexThreadSpawn[];
  /** `rate_limits.plan_type` event counts per local month. */
  readonly planTypes: PlanTypeCounts;
  readonly quotaTurns: readonly CodexQuotaTurn[];
}

type PlanTypeCounts = Record<string, Record<string, number>>;

const PLAN_TYPE = /^[a-z][a-z0-9_]{0,31}$/;

function addPlanTypes(target: PlanTypeCounts, source: Readonly<PlanTypeCounts>): void {
  for (const [month, counts] of Object.entries(source)) {
    const into = (target[month] ??= {});
    for (const [planType, count] of Object.entries(counts)) {
      into[planType] = (into[planType] ?? 0) + count;
    }
  }
}

export async function scanCodexRollouts(
  options: ProviderScanOptions,
  files: readonly CodexRollout[],
  limits: RolloutLimits = ROLLOUT_LIMITS,
): Promise<CodexRolloutScan> {
  const warnings: string[] = [];
  const sessions: NormalizedSessionRecord[] = [];
  const parents = new Map<string, string>();
  const threadSpawns: CodexThreadSpawn[] = [];
  const planTypes: PlanTypeCounts = {};
  const quotaTurns: CodexQuotaTurn[] = [];
  rollouts: for (const { filePath, metadataOnly } of files) {
    if (metadataOnly) {
      let header: unknown;
      try {
        header = await readRolloutHeader(filePath, limits);
      } catch (error) {
        warnings.push(`codex: skipped ${path.basename(filePath)}: ${(error as Error).message}`);
        continue;
      }
      if (isRecord(header) && header.type === "session_meta" && isRecord(header.payload)) {
        const id = readNonEmptyString(header.payload.id) ?? readNonEmptyString(header.payload.session_id);
        const parentId = readParentId(header.payload);
        if (id !== null && parentId !== undefined) parents.set(id, parentId);
        const spawnParentId = readThreadSpawnParentId(header.payload);
        const ts =
          parseTimestampMs(header.timestamp, "milliseconds") ??
          parseTimestampMs(header.payload.timestamp, "milliseconds");
        if (id !== null && spawnParentId !== undefined && ts !== null) {
          threadSpawns.push({
            hostId: options.hostId,
            sessionId: id,
            parentId: spawnParentId,
            localDay: formatLocalDay(new Date(ts), options.hostTimeZone),
          });
        }
      }
      continue;
    }
    const result = await readRollout(filePath, limits);
    if (result.kind === "warning") {
      warnings.push(result.warning);
      continue;
    }
    const fileLabel = path.basename(filePath);
    const { content } = result;

    let sessionId = fileStem(filePath, [".jsonl.zst", ".jsonl"]);
    let rawWorkspacePath: string | null = null;
    let activeModel = "unknown";
    let startedAtMs = Number.POSITIVE_INFINITY;
    let endedAtMs = Number.NEGATIVE_INFINITY;
    const activityTimestampsMs: number[] = [];
    let messageCount = 0;
    const hourCounts: Record<number, number> = {};
    const toolCalls: Record<string, number> = {};
    const seenCallIds = new Set<string>();
    const usage: UsageEntry[] = [];
    // Published only once the whole file passes the record limit.
    const fileParents = new Map<string, string>();
    let seenFirstSessionMeta = false;
    let firstMetaSessionId: string | null = null;
    let firstMetaSpawnParentId: string | undefined;
    let firstMetaTimestampMs: number | null = null;
    let lastTotalSignature: string | null = null;
    let prevTotalUsage: CodexTokenCounts | null = null;
    const filePlanTypes: PlanTypeCounts = {};
    const fileQuotaTurns: CodexQuotaTurn[] = [];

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

    let lineEnd = -1;
    for (let lineNumber = 1; lineEnd < content.length; lineNumber += 1) {
      const lineStart = lineEnd + 1;
      const newline = content.indexOf(10, lineStart);
      lineEnd = newline === -1 ? content.length : newline;
      const jsonEnd = content[lineEnd - 1] === 13 ? lineEnd - 1 : lineEnd;
      if (jsonEnd <= lineStart) {
        continue;
      }
      if (jsonEnd - lineStart > limits.maxRecordBytes) {
        const { message } = new RolloutLimitError(`line ${lineNumber}`, limits.maxRecordBytes);
        warnings.push(`codex: skipped ${fileLabel}: ${message}`);
        continue rollouts;
      }

      let parsed: unknown;
      try {
        parsed = parseRolloutLine(content, lineStart, jsonEnd);
      } catch {
        warnings.push(
          `codex: skipped malformed JSON line ${lineNumber} in ${fileLabel}`,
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
      const entryTimestampMs = parseTimestampMs(parsed.timestamp, "milliseconds");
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
          const parentId = readParentId(payload);
          if (parentId !== undefined) fileParents.set(sessionId, parentId);
          const payloadTsMs = parseTimestampMs(payload.timestamp, "milliseconds");
          if (!seenFirstSessionMeta) {
            seenFirstSessionMeta = true;
            firstMetaSessionId = metaId;
            firstMetaSpawnParentId = readThreadSpawnParentId(payload);
            firstMetaTimestampMs = payloadTsMs ?? entryTimestampMs;
          }
          const metaCwd = readNonEmptyString(payload.cwd);
          if (metaCwd !== null && rawWorkspacePath === null) {
            rawWorkspacePath = metaCwd;
          }
          const metaModel = readNonEmptyString(payload.model);
          if (metaModel !== null && activeModel === "unknown") {
            activeModel = metaModel;
          }
          touchTimestamp(payloadTsMs);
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
            const planType = isRecord(payload.rate_limits)
              ? readNonEmptyString(payload.rate_limits.plan_type)
              : null;
            if (planType !== null && PLAN_TYPE.test(planType) && entryTimestampMs !== null) {
              const month = formatLocalDay(new Date(entryTimestampMs), options.hostTimeZone).slice(0, 7);
              addPlanTypes(filePlanTypes, { [month]: { [planType]: 1 } });
            }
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

            const model =
              activeModel !== "unknown"
                ? activeModel
                : (readNonEmptyString(info.model) ??
                  readNonEmptyString(payload.model) ??
                  "unknown");
            const tokens = normalizeTokens(delta, "openai-inclusive");
            usage.push({ atMs: entryTimestampMs, model, tokens });
            const weekly = readWeeklyQuota(payload.rate_limits);
            if (weekly !== null && entryTimestampMs !== null) {
              fileQuotaTurns.push({ atMs: entryTimestampMs, model, tokens, weekly });
            }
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
    for (const [child, parent] of fileParents) parents.set(child, parent);
    addPlanTypes(planTypes, filePlanTypes);
    for (const turn of fileQuotaTurns) quotaTurns.push(turn);

    if (!Number.isFinite(startedAtMs) || !Number.isFinite(endedAtMs)) {
      continue;
    }

    if (!isWithinWindow(startedAtMs, endedAtMs, options.sinceUtcMs, options.untilUtcMs)) {
      continue;
    }

    const built = buildSessionRecords({
      hostId: options.hostId,
      hostTimeZone: options.hostTimeZone,
      provider: "codex",
      source: "codex",
      sessionId,
      rawWorkspacePath,
      startedAtMs,
      endedAtMs,
      activityTimestampsMs,
      trackRun: true,
      usage,
      tokenDefinitionApplied: "openai-inclusive",
      behavior: {
        toolCalls,
        messageCount,
        hourCounts,
      },
    });
    if (firstMetaSpawnParentId !== undefined && built.length > 0) {
      const spawnSessionId = firstMetaSessionId ?? baseSessionId(built[0]!.sessionId);
      const spawnLocalDay =
        firstMetaTimestampMs !== null
          ? formatLocalDay(new Date(firstMetaTimestampMs), options.hostTimeZone)
          : built[0]!.localDay;
      threadSpawns.push({
        hostId: options.hostId,
        sessionId: spawnSessionId,
        parentId: firstMetaSpawnParentId,
        localDay: spawnLocalDay,
      });
    }
    sessions.push(...built);
  }
  return { sessions, warnings, parents, threadSpawns, planTypes, quotaTurns };
}

function attachDirectChildRunCounts(
  records: readonly NormalizedSessionRecord[],
  parents: ReadonlyMap<string, string>,
  scans: readonly CodexRolloutScan[],
): NormalizedSessionRecord[] {
  // Distinct (hostId, sessionId) before year splitting, attributed to the child's launch localDay.
  const seenChildren = new Map<string, { hostId: string; parentId: string; year: string }>();
  for (const scan of scans) {
    for (const spawn of scan.threadSpawns ?? []) {
      const childKey = JSON.stringify([spawn.hostId, baseSessionId(spawn.sessionId)]);
      const year = spawn.localDay.slice(0, 4);
      const existing = seenChildren.get(childKey);
      if (existing === undefined || year < existing.year) {
        seenChildren.set(childKey, { hostId: spawn.hostId, parentId: spawn.parentId, year });
      }
    }
  }
  const countsByParentYear = new Map<string, number>();
  for (const { hostId, parentId, year } of seenChildren.values()) {
    const key = JSON.stringify([hostId, parentId, year]);
    countsByParentYear.set(key, (countsByParentYear.get(key) ?? 0) + 1);
  }

  const rootPresentKeys = new Set<string>();
  const orphanAnchors = new Map<string, { index: number; startedAtUtc: string; rootId: string; hostId: string; year: string }>();

  const out = records.map((record, index) => {
    const base = baseSessionId(record.sessionId);
    const year = record.localDay.slice(0, 4);
    if (!parents.has(base)) {
      const key = JSON.stringify([record.hostId, base, year]);
      rootPresentKeys.add(key);
      const directChildRunCount = countsByParentYear.get(key) ?? 0;
      return {
        ...record,
        run: { ...record.run, ancestorIds: record.run?.ancestorIds ?? [], directChildRunCount },
      };
    }
    const rootId = record.run?.ancestorIds.at(-1);
    if (rootId !== undefined && !parents.has(rootId)) {
      const key = JSON.stringify([record.hostId, rootId, year]);
      const prev = orphanAnchors.get(key);
      if (prev === undefined || record.startedAtUtc < prev.startedAtUtc) {
        orphanAnchors.set(key, { index, startedAtUtc: record.startedAtUtc, rootId, hostId: record.hostId, year });
      }
    }
    return record;
  });

  // When a root session had no turns of its own in a year (e.g. started in the prior year),
  // carry its year's direct child count on the earliest child record of that family.
  for (const [key, anchor] of orphanAnchors) {
    if (rootPresentKeys.has(key)) continue;
    const directChildRunCount = countsByParentYear.get(key) ?? 0;
    const target = out[anchor.index]!;
    out[anchor.index] = {
      ...target,
      run: { ...target.run, ancestorIds: target.run?.ancestorIds ?? [], directChildRunCount },
    };
  }
  return out;
}

export function mergeCodexRolloutScans(
  scans: readonly CodexRolloutScan[],
): ProviderScanResult {
  const sessionsById = new Map<string, NormalizedSessionRecord>();
  const parents = new Map<string, string>();
  const planTypes: PlanTypeCounts = {};
  for (const scan of scans) {
    for (const [child, parent] of scan.parents) parents.set(child, parent);
    addPlanTypes(planTypes, scan.planTypes);
    const { sessions } = scan;
    for (const session of sessions) {
      const existing = sessionsById.get(session.sessionId);
      if (!existing || isRicherRecord(session, existing)) {
        sessionsById.set(session.sessionId, session);
      }
    }
  }
  const warnings = scans.flatMap((scan) => scan.warnings);
  const sessionRuns = attachDirectChildRunCounts(
    withSessionAncestors([...sessionsById.values()], parents),
    parents,
    scans,
  );
  const sessions = groupSessionRuns(sessionRuns).sort((a, b) => {
    if (a.startedAtUtc !== b.startedAtUtc) {
      return a.startedAtUtc < b.startedAtUtc ? -1 : 1;
    }
    return a.sessionId < b.sessionId ? -1 : a.sessionId > b.sessionId ? 1 : 0;
  });

  return {
    sessions,
    sessionRuns,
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
    codexPlanTypes: planTypes,
  };
}
