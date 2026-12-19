import { isDeepStrictEqual } from "node:util";
import { formatLocalDay } from "./normalize.js";
import { baseSessionId, hasRecordedUsage, withRunMetadata } from "./sessionRuns.js";
import type { NormalizedSessionRecord, RecordOrigin } from "./types.js";
import { compareStrings } from "./parse.js";

const ORIGIN_PRECEDENCE: Readonly<Record<RecordOrigin, number>> = {
  native: 3,
  ledger: 2,
  "t3-cache": 1,
};

export interface SessionSourceBatch {
  readonly origin: RecordOrigin;
  readonly sessions: readonly NormalizedSessionRecord[];
}

export interface TaggedSessionRecord {
  readonly origin: RecordOrigin;
  readonly record: NormalizedSessionRecord;
}

function compareIsoTimestamps(a: string, b: string): number {
  const aMs = Date.parse(a);
  const bMs = Date.parse(b);
  const aFinite = Number.isFinite(aMs);
  const bFinite = Number.isFinite(bMs);

  if (aFinite && bFinite) {
    return aMs - bMs;
  }
  if (aFinite !== bFinite) {
    return aFinite ? -1 : 1;
  }
  return compareStrings(a, b);
}

function effectivePrecedence(entry: TaggedSessionRecord): number {
  if (entry.origin === "ledger" && entry.record.source === "t3-cache") {
    return ORIGIN_PRECEDENCE["t3-cache"];
  }
  return ORIGIN_PRECEDENCE[entry.origin];
}

/**
 * Identifies a session's usage in one local year, so a source that saw the
 * whole session (`S` plus `S@2027`) and one that saw only its later turns
 * (`S` starting in 2027) dedupe against each other.
 */
export function sessionDedupeKey(
  record: Pick<NormalizedSessionRecord, "hostId" | "provider" | "sessionId" | "localDay">,
): string {
  return JSON.stringify([
    record.hostId, record.provider, baseSessionId(record.sessionId), record.localDay.slice(0, 4),
  ]);
}

function endsInLaterYear(record: NormalizedSessionRecord): boolean {
  try {
    return formatLocalDay(record.endedAtUtc, record.hostTimeZone).slice(0, 4) > record.localDay.slice(0, 4);
  } catch {
    return false;
  }
}

/**
 * Archives written before sessions were split by year hold a whole session
 * that crosses New Year under its start year. The start-year piece of a rescan
 * of that session replaces it, or the later years' pieces count twice.
 */
function replacesUnsplitArchive(split: TaggedSessionRecord, unsplit: TaggedSessionRecord): boolean {
  return split.record.sessionId === unsplit.record.sessionId &&
    effectivePrecedence(split) >= effectivePrecedence(unsplit) &&
    endsInLaterYear(unsplit.record) && !endsInLaterYear(split.record);
}

export function shouldReplaceSession(
  existing: TaggedSessionRecord,
  candidate: TaggedSessionRecord,
): boolean {
  if (replacesUnsplitArchive(candidate, existing)) return true;
  if (replacesUnsplitArchive(existing, candidate)) return false;
  if (existing.record.run !== undefined || candidate.record.run !== undefined) {
    const existingHasUsage = hasRecordedUsage(existing.record);
    const candidateHasUsage = hasRecordedUsage(candidate.record);
    if (existingHasUsage !== candidateHasUsage) return candidateHasUsage;
  }
  const existingPrecedence = effectivePrecedence(existing);
  const candidatePrecedence = effectivePrecedence(candidate);

  if (candidatePrecedence !== existingPrecedence) {
    return candidatePrecedence > existingPrecedence;
  }

  const existingEndMs = Date.parse(existing.record.endedAtUtc);
  const candidateEndMs = Date.parse(candidate.record.endedAtUtc);
  const existingEndValid = Number.isFinite(existingEndMs);
  const candidateEndValid = Number.isFinite(candidateEndMs);

  if (existingEndValid && candidateEndValid) {
    if (candidateEndMs !== existingEndMs) {
      return candidateEndMs > existingEndMs;
    }
  } else if (candidateEndValid !== existingEndValid) {
    return candidateEndValid;
  }

  if (
    candidate.record.totals.outputTokens !== existing.record.totals.outputTokens
  ) {
    return (
      candidate.record.totals.outputTokens > existing.record.totals.outputTokens
    );
  }

  if ((candidate.record.behavior === null) !== (existing.record.behavior === null)) {
    return candidate.record.behavior !== null;
  }

  return (
    candidate.record.activeDurationMs !== undefined &&
    existing.record.activeDurationMs === undefined
  );
}

export function mergeDuplicateSession(
  existing: TaggedSessionRecord | undefined,
  candidate: TaggedSessionRecord,
): TaggedSessionRecord {
  if (existing === undefined) return candidate;
  const [preferred, fallback] = shouldReplaceSession(existing, candidate)
    ? [candidate, existing] : [existing, candidate];
  return { ...preferred, record: withDailyTokens(withRunMetadata(preferred.record, fallback.record), fallback.record) };
}

/**
 * Gives a winner without daily detail (a legacy ledger row) the days of a
 * duplicate that saw the same usage over the same span; nothing else changes.
 */
function withDailyTokens(
  record: NormalizedSessionRecord,
  duplicate: NormalizedSessionRecord,
): NormalizedSessionRecord {
  if (
    record.dailyTokens !== undefined || duplicate.dailyTokens === undefined ||
    record.startedAtUtc !== duplicate.startedAtUtc || record.endedAtUtc !== duplicate.endedAtUtc ||
    !isDeepStrictEqual(record.totals, duplicate.totals)
  ) {
    return record;
  }
  return { ...record, dailyTokens: duplicate.dailyTokens };
}

/**
 * Monotonic, idempotent ledger-upsert predicate (ARCHITECTURE.md §4 & §5):
 * replaces an archived record only when the candidate has equal or higher
 * effective precedence, does not regress `endedAtUtc` (unless it corrects a
 * stale end while adding `activeDurationMs`), `totals.outputTokens`, or
 * `behavior`, and strictly improves at least one of end time, output tokens,
 * behavioral richness, active-time coverage, or source fidelity.
 */
export function shouldUpsertLedgerSession(
  existing: TaggedSessionRecord,
  candidate: TaggedSessionRecord,
): boolean {
  if (existing.record.usageUnavailable === true && hasRecordedUsage(candidate.record)) return true;
  if (replacesUnsplitArchive(candidate, existing)) {
    return true;
  }
  const existingPrecedence = effectivePrecedence(existing);
  const candidatePrecedence = effectivePrecedence(candidate);

  if (candidatePrecedence < existingPrecedence) {
    return false;
  }

  const existingEndMs = Date.parse(existing.record.endedAtUtc);
  const candidateEndMs = Date.parse(candidate.record.endedAtUtc);
  const existingEndValid = Number.isFinite(existingEndMs);
  const candidateEndValid = Number.isFinite(candidateEndMs);
  const existingOutput = existing.record.totals.outputTokens;
  const candidateOutput = candidate.record.totals.outputTokens;
  if (
    candidate.record.run !== undefined &&
    !hasRecordedUsage(candidate.record) &&
    hasRecordedUsage(existing.record)
  ) {
    return false;
  }

  const addsActiveDuration =
    candidate.record.activeDurationMs !== undefined &&
    existing.record.activeDurationMs === undefined;
  // Pre-active-time archives took their end from trailing metadata (OpenCode
  // `time_updated`, Codex `thread_settings_applied`), so it can be later than
  // the true end. A rescan that adds active time carries the corrected end.
  const correctsStaleEnd =
    addsActiveDuration &&
    existingEndValid &&
    candidateEndValid &&
    candidateEndMs < existingEndMs;
  const isOlderEnd =
    (existingEndValid && !candidateEndValid) ||
    (existingEndValid &&
      candidateEndValid &&
      candidateEndMs < existingEndMs &&
      !correctsStaleEnd);
  if (isOlderEnd || candidateOutput < existingOutput) {
    return false;
  }

  if (existing.record.behavior !== null && candidate.record.behavior === null) {
    return false;
  }

  const isNewerEnd =
    existingEndValid && candidateEndValid
      ? candidateEndMs > existingEndMs
      : candidateEndValid && !existingEndValid;

  if (isNewerEnd || candidateOutput > existingOutput) {
    return true;
  }

  if (candidate.record.behavior !== null && existing.record.behavior === null) {
    return true;
  }

  if (addsActiveDuration) {
    return true;
  }

  return (
    existing.record.source === "t3-cache" &&
    candidate.record.source !== "t3-cache"
  );
}

export function mergeSessionRecords(
  batches: readonly SessionSourceBatch[],
): readonly NormalizedSessionRecord[] {
  const merged = new Map<string, TaggedSessionRecord>();

  for (const batch of batches) {
    for (const record of batch.sessions) {
      const key = sessionDedupeKey(record);
      const candidate: TaggedSessionRecord = { origin: batch.origin, record };
      const existing = merged.get(key);

      merged.set(key, mergeDuplicateSession(existing, candidate));
    }
  }

  // The Cursor CLI store only describes the conversation. T3 bills the same
  // session under Grok Build or Grok Bot. Keep both billing streams distinct.
  for (const { record } of merged.values()) {
    if (record.source !== "t3-cache" || (record.provider !== "grok-build" && record.provider !== "grok-bot")) continue;
    const { hostId, sessionId, localDay } = record;
    const key = sessionDedupeKey({ hostId, provider: "cursor", sessionId, localDay });
    if (merged.get(key)?.record.usageUnavailable) merged.delete(key);
  }

  return Array.from(merged.values(), (entry) => entry.record).sort((a, b) => {
    const startDiff = compareIsoTimestamps(a.startedAtUtc, b.startedAtUtc);
    if (startDiff !== 0) {
      return startDiff;
    }

    const providerDiff = compareStrings(a.provider, b.provider);
    if (providerDiff !== 0) {
      return providerDiff;
    }

    const sessionDiff = compareStrings(a.sessionId, b.sessionId);
    if (sessionDiff !== 0) {
      return sessionDiff;
    }

    return compareStrings(a.hostId, b.hostId);
  });
}
