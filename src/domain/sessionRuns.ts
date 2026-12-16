import { formatLocalDay, getLocalHour, MAX_TARGET_YEAR, MIN_TARGET_YEAR, parseUtcDayMs } from "./normalize.js";
import { EMPTY_TOKENS, sumDailyTokens, sumTokens, totalTokenCount } from "./tokens.js";
import type { ActivitySpan, NormalizedSessionRecord, NormalizedTokens, ProviderId, SourceId } from "./types.js";

const SESSION_IDLE_CUTOFF_MS = 30 * 60_000;
const MS_PER_DAY = 86_400_000;

export function activitySpansFromTimestamps(timestampsMs: readonly number[]): ActivitySpan[] {
  const spans: ActivitySpan[] = [];
  let start: number | undefined;
  let end = 0;
  for (const time of timestampsMs.toSorted((a, b) => a - b)) {
    if (start === undefined || time - end > SESSION_IDLE_CUTOFF_MS) {
      if (start !== undefined) spans.push([start, end]);
      start = time;
    }
    end = time;
  }
  if (start !== undefined) spans.push([start, end]);
  return spans;
}

export function connectActivitySpans(spans: readonly ActivitySpan[]): ActivitySpan[] {
  const connected: ActivitySpan[] = [];
  for (const span of spans.toSorted(([a], [b]) => a - b)) {
    const previous = connected[connected.length - 1];
    if (previous !== undefined && span[0] - previous[1] <= SESSION_IDLE_CUTOFF_MS) {
      if (span[1] > previous[1]) {
        connected[connected.length - 1] = [previous[0], span[1]];
      }
    } else {
      connected.push(span);
    }
  }
  return connected;
}

export function sumActivitySpans(spans: readonly ActivitySpan[]): number {
  return spans.reduce((duration, [start, end]) => duration + end - start, 0);
}

function longestActivitySpan(spans: readonly ActivitySpan[]): number {
  return spans.reduce((longest, [start, end]) => Math.max(longest, end - start), 0);
}

export function pickPrimaryModel(models: Readonly<Record<string, NormalizedTokens>>): string {
  let bestModel = "unknown";
  let bestTokens = -1;
  for (const [model, tokens] of Object.entries(models)) {
    const count = totalTokenCount(tokens);
    if (count > bestTokens || (count === bestTokens && model < bestModel)) {
      bestModel = model;
      bestTokens = count;
    }
  }
  return bestModel;
}

const YEAR_PIECE_SUFFIX = /@\d{4}$/;

/** Names the piece of a session that falls in a later local year than its first usage. */
export function yearPieceSessionId(sessionId: string, year: string): string {
  return `${sessionId}@${year}`;
}

/** Inverse of `yearPieceSessionId`: the session a yearly piece was split from. */
export function baseSessionId(sessionId: string): string {
  return sessionId.replace(YEAR_PIECE_SUFFIX, "");
}

/** A provider-reported charge counts as usage even when the row reports no tokens. */
export function hasRecordedUsage(
  record: Pick<NormalizedSessionRecord, "totals" | "costUsd" | "pricingVersion">,
): boolean {
  return totalTokenCount(record.totals) > 0 || (record.pricingVersion === "reported" && (record.costUsd ?? 0) > 0);
}

export function isSessionAncestorId(value: unknown): value is string {
  return typeof value === "string" && /^[\w-]+$/.test(value);
}

export function findAncestorIds(id: string, parents: ReadonlyMap<string, string>): string[] {
  const ancestors: string[] = [];
  const seen = new Set([id]);
  let parent = parents.get(id);
  while (parent !== undefined) {
    if (seen.has(parent)) {
      return [];
    }
    seen.add(parent);
    ancestors.push(parent);
    parent = parents.get(parent);
  }
  return ancestors;
}

export function withRunMetadata(
  record: NormalizedSessionRecord,
  other: NormalizedSessionRecord,
): NormalizedSessionRecord {
  const current = record.run?.ancestorIds ?? [];
  const found = other.run?.ancestorIds ?? [];
  const ancestorIds = found.length > current.length && current.every((id, index) => id === found[index])
    ? found : current;
  const withAncestry = ancestorIds === current ? record : { ...record, run: { ...record.run, ancestorIds } };
  const withSpans = withChildActivity(withAncestry, other.run?.childActivitySpans ?? []);
  const currentChildren = withSpans.run?.directChildRunCount;
  const foundChildren = other.run?.directChildRunCount;
  const directChildRunCount =
    currentChildren === undefined
      ? foundChildren
      : foundChildren === undefined
        ? currentChildren
        : Math.max(currentChildren, foundChildren);
  if (directChildRunCount === undefined || directChildRunCount === withSpans.run?.directChildRunCount) {
    return withSpans;
  }
  return {
    ...withSpans,
    run: { ...withSpans.run, ancestorIds: withSpans.run?.ancestorIds ?? [], directChildRunCount },
  };
}

function withChildActivity(record: NormalizedSessionRecord, spans: readonly ActivitySpan[]): NormalizedSessionRecord {
  if (spans.length === 0) return record;
  const previous = record.run?.childActivitySpans ?? [];
  const childActivitySpans = connectActivitySpans([...previous, ...spans]);
  if (childActivitySpans.length === previous.length && childActivitySpans.every(([start, end], index) =>
    previous[index]?.[0] === start && previous[index]?.[1] === end,
  )) return record;
  return { ...record, run: { ...record.run, ancestorIds: record.run?.ancestorIds ?? [], childActivitySpans } };
}

type GroupedSession = NormalizedSessionRecord & {
  readonly sources: readonly SourceId[];
  readonly longestStretchMs: number;
};

function findFamilyAnchor(rootId: string, members: readonly NormalizedSessionRecord[]): NormalizedSessionRecord {
  return members.find((member) => member.sessionId === rootId) ?? members.reduce((first, member) =>
    member.startedAtUtc < first.startedAtUtc ? member : first,
  );
}

function mergeFamily(rootId: string, members: readonly NormalizedSessionRecord[]): GroupedSession {
  const anchor = findFamilyAnchor(rootId, members);
  const sources = [...new Set(members.map((member) => member.source))];
  if (members.length === 1 && anchor.sessionId === rootId && anchor.run?.childActivitySpans === undefined) {
    const spans = anchor.run?.activitySpans;
    const longestStretchMs = spans === undefined
      ? anchor.activeDurationMs ?? 0
      : longestActivitySpan(connectActivitySpans(spans));
    return { ...anchor, sources, longestStretchMs };
  }

  const models: Record<string, NormalizedTokens> = Object.create(null);
  const toolCalls: Record<string, number> = Object.create(null);
  let totals = EMPTY_TOKENS;
  let costUsd: number | null = null;
  let cacheSavingsUsd: number | null = null;
  let hasBehavior = false;
  let endedAtUtc = anchor.endedAtUtc;
  let legacyDurationMs: number | undefined;
  let hasDuration = false;
  const activity: ActivitySpan[] = [];
  for (const member of members) {
    totals = sumTokens(totals, member.totals);
    if (member.costUsd !== null) costUsd = (costUsd ?? 0) + member.costUsd;
    if (member.cacheSavingsUsd !== null) cacheSavingsUsd = (cacheSavingsUsd ?? 0) + member.cacheSavingsUsd;
    if (member.endedAtUtc > endedAtUtc) endedAtUtc = member.endedAtUtc;
    for (const [model, tokens] of Object.entries(member.models)) {
      models[model] = sumTokens(models[model] ?? EMPTY_TOKENS, tokens);
    }
    for (const [tool, count] of Object.entries(member.behavior?.toolCalls ?? {})) {
      toolCalls[tool] = (toolCalls[tool] ?? 0) + count;
    }
    hasBehavior ||= member.behavior !== null;
    hasDuration ||= member.activeDurationMs !== undefined;
    if (member.run?.activitySpans !== undefined) {
      for (const span of member.run.activitySpans) activity.push(span);
    } else if (member.activeDurationMs !== undefined) {
      legacyDurationMs = Math.max(legacyDurationMs ?? 0, member.activeDurationMs);
    }
    for (const span of member.run?.childActivitySpans ?? []) {
      activity.push(span);
      hasDuration ||= span[0] < span[1];
      const end = new Date(span[1]).toISOString();
      if (end > endedAtUtc) endedAtUtc = end;
    }
  }
  // Pre-ancestry archives only have a duration total, so use it as a lower bound.
  const connected = connectActivitySpans(activity);
  const activeDurationMs = Math.max(legacyDurationMs ?? 0, sumActivitySpans(connected));
  const longestStretchMs = Math.max(legacyDurationMs ?? 0, longestActivitySpan(connected));
  const rootMember = members.find((member) => baseSessionId(member.sessionId) === rootId);
  let directChildRunCount = rootMember?.run?.directChildRunCount;
  if (directChildRunCount === undefined) {
    for (const member of members) {
      const count = member.run?.directChildRunCount;
      if (count !== undefined && (directChildRunCount === undefined || count > directChildRunCount)) {
        directChildRunCount = count;
      }
    }
  }
  const { run: _run, activeDurationMs: _anchorDuration, dailyTokens: _anchorDays, ...identity } = anchor;
  // Each run dates its own usage; a run without dates stays unattributed.
  const dailyTokens = sumDailyTokens(members.map((member) => member.dailyTokens));
  return {
    ...identity,
    ...(directChildRunCount === undefined ? {} : { run: { ancestorIds: [], directChildRunCount } }),
    ...(dailyTokens === undefined ? {} : { dailyTokens }),
    sources,
    sessionId: rootId,
    endedAtUtc,
    ...(hasDuration || activity.length > 1 ? { activeDurationMs } : {}),
    longestStretchMs,
    primaryModel: pickPrimaryModel(models),
    models,
    totals,
    costUsd,
    cacheSavingsUsd,
    behavior: hasBehavior ? {
      toolCalls,
      messageCount: anchor.behavior?.messageCount ?? 0,
      peakLocalHour: anchor.behavior?.peakLocalHour ?? getLocalHour(anchor.startedAtUtc, anchor.hostTimeZone),
    } : null,
  };
}

function collectSessionFamilies(records: readonly NormalizedSessionRecord[], byYear = false) {
  const scopes = new Map<string, { records: NormalizedSessionRecord[]; parents: Map<string, string> }>();
  for (const record of records) {
    const key = JSON.stringify([record.hostId, record.provider, byYear ? record.localDay.slice(0, 4) : null]);
    let scope = scopes.get(key);
    if (scope === undefined) {
      scope = { records: [], parents: new Map() };
      scopes.set(key, scope);
    }
    scope.records.push(record);
    const directParent = record.run?.ancestorIds[0];
    if (directParent !== undefined) scope.parents.set(record.sessionId, directParent);
  }

  const allFamilies: [string, NormalizedSessionRecord[]][] = [];
  for (const { records: scopedRecords, parents } of scopes.values()) {
    for (const record of scopedRecords) {
      const ancestors = record.run?.ancestorIds ?? [];
      for (const [index, ancestor] of ancestors.entries()) {
        const parent = ancestors[index + 1];
        if (parent !== undefined && !parents.has(ancestor)) parents.set(ancestor, parent);
      }
    }
    const families = new Map<string, NormalizedSessionRecord[]>();
    for (const record of scopedRecords) {
      const root = findAncestorIds(record.sessionId, parents).at(-1) ?? record.sessionId;
      const members = families.get(root);
      if (members === undefined) families.set(root, [record]);
      else members.push(record);
    }
    for (const family of families) allFamilies.push(family);
  }
  return allFamilies;
}

function hasUsage(record: NormalizedSessionRecord): boolean {
  return record.run === undefined || hasRecordedUsage(record);
}

function activityDays(
  session: NormalizedSessionRecord,
  firstDayMs: number,
  lastDayMs: number,
): Set<string> {
  const days = new Set<string>();
  const spans = [...(session.run?.activitySpans ?? []), ...(session.run?.childActivitySpans ?? [])];
  for (const [start, end] of spans) {
    let startDayMs: number | null;
    let endDayMs: number | null;
    try {
      startDayMs = parseUtcDayMs(formatLocalDay(new Date(start), session.hostTimeZone));
      endDayMs = start === end ? startDayMs : parseUtcDayMs(formatLocalDay(new Date(end), session.hostTimeZone));
    } catch {
      continue;
    }
    if (startDayMs === null || endDayMs === null) continue;
    // The UTC values label calendar dates. Stepping them avoids 23- or 25-hour local days.
    const lastSpanDayMs = Math.min(endDayMs, lastDayMs);
    for (let dayMs = Math.max(startDayMs, firstDayMs); dayMs <= lastSpanDayMs; dayMs += MS_PER_DAY) {
      days.add(new Date(dayMs).toISOString().slice(0, 10));
    }
  }
  if (spans.length === 0) {
    const dayMs = parseUtcDayMs(session.localDay);
    if (dayMs !== null && dayMs >= firstDayMs && dayMs <= lastDayMs) days.add(session.localDay);
  }
  return days;
}

/** Active session families per provider on each local calendar day. */
export type ActivityByDay = ReadonlyMap<string, ReadonlyMap<ProviderId, number>>;

export function collectActivityByDay(records: readonly NormalizedSessionRecord[], year?: number): ActivityByDay {
  const firstDayMs = Date.UTC(year ?? MIN_TARGET_YEAR, 0, 1);
  const lastDayMs = Date.UTC(year ?? MAX_TARGET_YEAR, 11, 31);
  const byDay = new Map<string, Map<ProviderId, number>>();
  for (const [, members] of collectSessionFamilies(records)) {
    const usage = members.find(hasUsage);
    if (usage === undefined) continue;
    const days = new Set<string>();
    for (const member of members) {
      for (const day of activityDays(member, firstDayMs, lastDayMs)) days.add(day);
    }
    for (const day of days) {
      let providers = byDay.get(day);
      if (providers === undefined) {
        providers = new Map();
        byDay.set(day, providers);
      }
      providers.set(usage.provider, (providers.get(usage.provider) ?? 0) + 1);
    }
  }
  return byDay;
}

export function groupSessionRuns(records: readonly NormalizedSessionRecord[]): GroupedSession[] {
  return collectSessionFamilies(records, true)
    .filter(([, members]) => members.some(hasUsage))
    .map(([root, members]) => mergeFamily(root, members));
}

export function compactSessionRunsForLedger(records: readonly NormalizedSessionRecord[]): NormalizedSessionRecord[] {
  const archived: NormalizedSessionRecord[] = [];
  for (const [root, members] of collectSessionFamilies(records, true)) {
    if (!members.some(hasUsage)) continue;
    const retained: NormalizedSessionRecord[] = [];
    const activity: ActivitySpan[] = [];
    const rootMember = members.find((member) => baseSessionId(member.sessionId) === root);
    let directChildRunCount = rootMember?.run?.directChildRunCount;
    for (const member of members) {
      if (directChildRunCount === undefined && member.run?.directChildRunCount !== undefined) {
        directChildRunCount = member.run.directChildRunCount;
      } else if (
        rootMember?.run?.directChildRunCount === undefined &&
        member.run?.directChildRunCount !== undefined &&
        directChildRunCount !== undefined &&
        member.run.directChildRunCount > directChildRunCount
      ) {
        directChildRunCount = member.run.directChildRunCount;
      }
      if (member.sessionId === root || hasUsage(member) ||
          Object.values(member.behavior?.toolCalls ?? {}).some((count) => count > 0)) {
        retained.push(member);
      } else {
        for (const span of member.run?.activitySpans ?? []) activity.push(span);
      }
    }
    const anchor = findFamilyAnchor(root, retained);
    for (const member of retained) {
      let out = member === anchor ? withChildActivity(member, activity) : member;
      if (
        member === anchor &&
        directChildRunCount !== undefined &&
        out.run?.directChildRunCount !== directChildRunCount
      ) {
        out = {
          ...out,
          run: { ...out.run, ancestorIds: out.run?.ancestorIds ?? [], directChildRunCount },
        };
      }
      archived.push(out);
    }
  }
  return archived;
}
