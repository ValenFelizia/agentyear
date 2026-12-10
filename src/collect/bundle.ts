import { CURSOR_ACCOUNT_PROVIDER_IDS } from "../adapters/t3CursorAccount.js";
import { MAX_TARGET_YEAR, MIN_TARGET_YEAR, parseUtcDayMs } from "../domain/normalize.js";
import { compareStrings, isRecord } from "../domain/parse.js";
import { baseSessionId } from "../domain/sessionRuns.js";
import { sumTokens, totalTokenCount } from "../domain/tokens.js";
import {
  PROVIDER_IDS,
  type NormalizedSessionRecord,
  type NormalizedTokens,
  type ProviderCoverage,
  type ProviderId,
  type SourceId,
} from "../domain/types.js";
import {
  parseSessionRecord,
  SAFE_HOST_ID_PATTERN,
  sanitizeRecordForLedger,
} from "../ledger/store.js";

export const COLLECT_FORMAT = "agentyear-collect";
export const COLLECT_VERSION = 1;

/**
 * What `agentyear collect` prints: one machine's normalized session records
 * for one recap year. It carries no conversation text, paths or repo names,
 * only what the ledger already stores.
 */
export interface CollectBundle {
  readonly format: typeof COLLECT_FORMAT;
  readonly version: typeof COLLECT_VERSION;
  readonly agentyearVersion: string;
  /** A random id kept in this machine's local state, outside `AGENTYEAR_HOME`; never the hostname. */
  readonly hostId: string;
  /** A salted hash of the hostname and OS user, never the raw values: tells apart machines that share a copied `hostId`. */
  readonly machine: string;
  readonly hostTimeZone: string;
  readonly year: number;
  readonly generatedAtUtc: string;
  readonly records: readonly NormalizedSessionRecord[];
  readonly coverage: readonly ProviderCoverage[];
}

export function buildCollectBundle(input: Omit<CollectBundle, "format" | "version">): CollectBundle {
  return {
    format: COLLECT_FORMAT,
    version: COLLECT_VERSION,
    agentyearVersion: input.agentyearVersion,
    hostId: input.hostId,
    machine: input.machine,
    hostTimeZone: input.hostTimeZone,
    year: input.year,
    generatedAtUtc: input.generatedAtUtc,
    records: input.records.map(sanitizeRecordForLedger),
    coverage: input.coverage.map(copyCoverage),
  };
}

/** Ceilings for an untrusted bundle, far above a year of real use. */
export const MAX_BUNDLE_BYTES = 64 * 1024 * 1024;
export const MAX_BUNDLE_RECORDS = 200_000;

export type ParseBundleResult =
  | { readonly ok: true; readonly bundle: CollectBundle }
  | { readonly ok: false; readonly reason: string };

const BUNDLE_KEYS = new Set([
  "format", "version", "agentyearVersion", "hostId", "machine", "hostTimeZone", "year", "generatedAtUtc", "records", "coverage",
]);
const PROVIDER_ID_SET: ReadonlySet<string> = new Set(PROVIDER_IDS);
const SOURCE_ID_SET: ReadonlySet<string> = new Set<SourceId>([...PROVIDER_IDS, "t3-cache"]);

/** A real `YYYY-MM-DD` date: no Feb 30. */
function isCalendarDay(day: unknown): day is string {
  return typeof day === "string" && parseUtcDayMs(day) !== null;
}

/**
 * Why a parsed record's days are not trustworthy, or null. The ledger reader
 * forgives a malformed `dailyTokens`; a bundle from another machine must not.
 */
function dayProblem(raw: unknown, record: NormalizedSessionRecord): string | null {
  if (!isCalendarDay(record.localDay)) return "localDay is not a calendar date";
  if (!isRecord(raw) || raw["dailyTokens"] === undefined) return null;
  if (record.dailyTokens === undefined) return "malformed dailyTokens";
  const days = Object.entries(record.dailyTokens);
  if (!days.every(([day]) => isCalendarDay(day))) return "dailyTokens has a day that is not a calendar date";
  const dated = days.reduce((sum, [, tokens]) => sum + tokens, 0);
  return dated > totalTokenCount(record.totals) ? "dailyTokens adds up to more than the record's tokens" : null;
}

function isCoverage(value: unknown): value is ProviderCoverage {
  if (!isRecord(value)) return false;
  const { provider, sources, sessionCount, earliestDay, latestDay, partial, partialReason } = value;
  const isDay = (day: unknown): boolean => day === null || isCalendarDay(day);
  return typeof provider === "string" && PROVIDER_ID_SET.has(provider) &&
    Array.isArray(sources) && sources.every((source) => typeof source === "string" && SOURCE_ID_SET.has(source)) &&
    typeof sessionCount === "number" && Number.isSafeInteger(sessionCount) && sessionCount >= 0 &&
    isDay(earliestDay) && isDay(latestDay) &&
    typeof partial === "boolean" &&
    (partialReason === null || typeof partialReason === "string");
}

function copyCoverage(coverage: ProviderCoverage): ProviderCoverage {
  return {
    provider: coverage.provider,
    sources: [...coverage.sources],
    sessionCount: coverage.sessionCount,
    earliestDay: coverage.earliestDay,
    latestDay: coverage.latestDay,
    partial: coverage.partial,
    partialReason: coverage.partialReason,
  };
}

/** Parses a bundle from untrusted JSON text. Any unknown format, version, key or malformed record rejects it whole. */
export function parseCollectBundle(text: string): ParseBundleResult {
  if (Buffer.byteLength(text, "utf8") > MAX_BUNDLE_BYTES) {
    return { ok: false, reason: `larger than ${MAX_BUNDLE_BYTES / 1024 / 1024} MB` };
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { ok: false, reason: "not JSON" };
  }
  if (!isRecord(raw)) return { ok: false, reason: "not a JSON object" };
  if (raw["format"] !== COLLECT_FORMAT) {
    return { ok: false, reason: `not an ${COLLECT_FORMAT} file` };
  }
  if (raw["version"] !== COLLECT_VERSION) {
    return {
      ok: false,
      reason: `unsupported ${COLLECT_FORMAT} version ${JSON.stringify(raw["version"])}; this agentyear reads version ${COLLECT_VERSION}`,
    };
  }
  const unknownKey = Object.keys(raw).find((key) => !BUNDLE_KEYS.has(key));
  if (unknownKey !== undefined) return { ok: false, reason: `unknown field "${unknownKey}"` };

  const { agentyearVersion, hostId, machine, hostTimeZone, year, generatedAtUtc, records, coverage } = raw;
  if (typeof agentyearVersion !== "string" || agentyearVersion.length === 0) {
    return { ok: false, reason: "missing agentyearVersion" };
  }
  if (typeof hostId !== "string" || !SAFE_HOST_ID_PATTERN.test(hostId)) {
    return { ok: false, reason: "invalid hostId" };
  }
  if (typeof machine !== "string" || !/^[0-9a-f]{16}$/.test(machine)) {
    return { ok: false, reason: "invalid machine" };
  }
  if (typeof hostTimeZone !== "string" || hostTimeZone.length === 0) {
    return { ok: false, reason: "invalid hostTimeZone" };
  }
  if (typeof year !== "number" || !Number.isInteger(year) || year < MIN_TARGET_YEAR || year > MAX_TARGET_YEAR) {
    return { ok: false, reason: "invalid year" };
  }
  if (typeof generatedAtUtc !== "string" || !Number.isFinite(Date.parse(generatedAtUtc))) {
    return { ok: false, reason: "invalid generatedAtUtc" };
  }
  if (!Array.isArray(records)) return { ok: false, reason: "records is not an array" };
  if (records.length > MAX_BUNDLE_RECORDS) {
    return { ok: false, reason: `too many records (${records.length}; at most ${MAX_BUNDLE_RECORDS})` };
  }
  if (!Array.isArray(coverage) || !coverage.every(isCoverage)) {
    return { ok: false, reason: "invalid coverage" };
  }
  const parsedRecords: NormalizedSessionRecord[] = [];
  for (const [index, value] of records.entries()) {
    const record = parseSessionRecord(value);
    if (record === null) return { ok: false, reason: `invalid record at index ${index}` };
    const problem = dayProblem(value, record);
    if (problem !== null) return { ok: false, reason: `invalid record at index ${index}: ${problem}` };
    parsedRecords.push(record);
  }
  return {
    ok: true,
    bundle: {
      format: COLLECT_FORMAT,
      version: COLLECT_VERSION,
      agentyearVersion,
      hostId,
      machine,
      hostTimeZone,
      year,
      generatedAtUtc,
      records: parsedRecords,
      coverage: coverage.map(copyCoverage),
    },
  };
}

export type SourceInput =
  | { readonly name: string; readonly status: "ok"; readonly bundle: CollectBundle }
  | { readonly name: string; readonly status: "missing" | "invalid"; readonly reason: string };

export type SourceStatus = "ok" | "missing" | "invalid" | "superseded";

export interface SourceReport {
  readonly name: string;
  readonly status: SourceStatus;
  readonly hostId: string | null;
  readonly generatedAtUtc: string | null;
  readonly coverage: readonly ProviderCoverage[];
  /** Why a source is missing, invalid or superseded. */
  readonly reason?: string;
}

/**
 * Usage the merge kept apart because it could not prove two records are the
 * same session, or merged only by keeping the larger of two partial copies.
 */
export interface PossibleOverlap {
  readonly provider: ProviderId;
  readonly sources: readonly string[];
  readonly sessionCount: number;
  readonly reason: string;
}

export interface CombinedCollection {
  readonly year: number | null;
  readonly sessions: readonly NormalizedSessionRecord[];
  readonly coverage: readonly ProviderCoverage[];
  readonly sources: readonly SourceReport[];
  /** True when any named source is missing or invalid. */
  readonly partial: boolean;
  readonly possibleOverlap: readonly PossibleOverlap[];
}

interface TaggedRecord {
  readonly source: string;
  readonly bundle: CollectBundle;
  readonly record: NormalizedSessionRecord;
}

const ACCOUNT_SCOPED_PROVIDERS: ReadonlySet<ProviderId> = new Set(CURSOR_ACCOUNT_PROVIDER_IDS);

/** Account-scoped caches hold the same account history on every machine, keyed by the account's own session id. */
function isAccountScoped(record: NormalizedSessionRecord): boolean {
  return ACCOUNT_SCOPED_PROVIDERS.has(record.provider) && record.source === "t3-cache";
}

const TOKEN_FIELDS: readonly (keyof NormalizedTokens)[] = [
  "uncachedInputTokens", "cachedInputTokens", "cacheCreationTokens", "outputTokens", "reasoningTokens",
];

function spansOverlap(a: NormalizedSessionRecord, b: NormalizedSessionRecord): boolean {
  return Date.parse(a.startedAtUtc) <= Date.parse(b.endedAtUtc) && Date.parse(b.startedAtUtc) <= Date.parse(a.endedAtUtc);
}

function compareGenerated(a: CollectBundle, b: CollectBundle): number {
  return Date.parse(a.generatedAtUtc) - Date.parse(b.generatedAtUtc);
}

/** A machine is its host id and its discriminator, so a copied host id never hides another machine. */
function machineKey(bundle: CollectBundle): string {
  return sessionKey(bundle.hostId, bundle.machine);
}

function sessionKey(...parts: string[]): string {
  return JSON.stringify(parts);
}

/**
 * Merges several machines' bundles into one set of session records before any
 * total is computed:
 * - bundles from the same host keep only the newest whole, so collecting twice counts once;
 * - records keep their `(hostId, provider, sessionId)` identity, so two machines
 *   that reuse a session id both count;
 * - account-scoped caches (T3's Cursor account cache) dedupe on the account's
 *   session id across machines, keeping the copy that holds the other's usage.
 */
export function combineCollections(inputs: readonly SourceInput[]): CombinedCollection {
  const newestByHost = new Map<string, { name: string; bundle: CollectBundle }>();
  for (const input of inputs) {
    if (input.status !== "ok") continue;
    const key = machineKey(input.bundle);
    const current = newestByHost.get(key);
    if (current === undefined || compareGenerated(input.bundle, current.bundle) > 0) {
      newestByHost.set(key, { name: input.name, bundle: input.bundle });
    }
  }

  const sources: SourceReport[] = inputs.map((input) => {
    if (input.status !== "ok") {
      return { name: input.name, status: input.status, hostId: null, generatedAtUtc: null, coverage: [], reason: input.reason };
    }
    const kept = newestByHost.get(machineKey(input.bundle))!;
    const base = {
      name: input.name,
      hostId: input.bundle.hostId,
      generatedAtUtc: input.bundle.generatedAtUtc,
      coverage: input.bundle.coverage,
    };
    return kept.name === input.name
      ? { ...base, status: "ok" }
      : { ...base, status: "superseded", reason: `same machine as "${kept.name}", which was collected later` };
  });

  const kept = Array.from(newestByHost.values());
  const years = new Set(kept.map(({ bundle }) => bundle.year));
  const possibleOverlap: PossibleOverlap[] = [];

  // A copied machine-local state dir (a cloned disk or VM) carries one host id onto two machines.
  const machinesByHostId = new Map<string, { name: string; bundle: CollectBundle }[]>();
  for (const entry of kept) {
    machinesByHostId.set(entry.bundle.hostId, [...(machinesByHostId.get(entry.bundle.hostId) ?? []), entry]);
  }
  for (const group of machinesByHostId.values()) {
    if (group.length < 2) continue;
    for (const provider of new Set(group.flatMap(({ bundle }) => bundle.records.map((record) => record.provider)))) {
      possibleOverlap.push({
        provider,
        sources: group.map(({ name }) => name).sort(compareStrings),
        sessionCount: new Set(group.flatMap(({ bundle }) => bundle.records
          .filter((record) => record.provider === provider)
          .map((record) => sessionKey(record.hostId, record.sessionId)))).size,
        reason: "Different machines share a host id, possibly a copied state folder; sessions with the same id counted once",
      });
    }
  }

  // A ledger synced between machines can carry another host's records; the host's own bundle wins.
  const byIdentity = new Map<string, TaggedRecord>();
  for (const { name, bundle } of kept) {
    for (const record of bundle.records) {
      const key = sessionKey(record.hostId, record.provider, record.sessionId);
      const existing = byIdentity.get(key);
      const candidate = { source: name, bundle, record };
      if (existing === undefined || prefers(candidate, existing)) {
        byIdentity.set(key, candidate);
      }
    }
  }

  // Each host splits a session at its own local New Year, so match whole families before picking pieces.
  const accountFamilies = new Map<string, Map<string, TaggedRecord[]>>();
  const hostRecords: TaggedRecord[] = [];
  for (const tagged of byIdentity.values()) {
    if (isAccountScoped(tagged.record)) {
      const key = sessionKey(tagged.record.provider, baseSessionId(tagged.record.sessionId));
      const family = accountFamilies.get(key) ?? new Map<string, TaggedRecord[]>();
      family.set(tagged.record.hostId, [...(family.get(tagged.record.hostId) ?? []), tagged]);
      accountFamilies.set(key, family);
    } else {
      hostRecords.push(tagged);
    }
  }

  const overlapCounts = new Map<string, { provider: ProviderId; sources: string[]; reason: string; count: number }>();
  const noteOverlap = (provider: ProviderId, group: readonly TaggedRecord[], reason: string): void => {
    const names = Array.from(new Set(group.map((tagged) => tagged.source))).sort(compareStrings);
    const key = sessionKey(provider, reason, ...names);
    const entry = overlapCounts.get(key) ?? { provider, sources: names, reason, count: 0 };
    entry.count += 1;
    overlapCounts.set(key, entry);
  };

  const sessions: NormalizedSessionRecord[] = hostRecords.map((tagged) => tagged.record);
  for (const family of accountFamilies.values()) {
    // One host's pieces, in that host's calendar: the most usage wins, then the newest collection, then the host id.
    const copies = Array.from(family.entries(), ([hostId, pieces]) => ({
      hostId,
      pieces,
      totals: pieces.map((tagged) => tagged.record.totals).reduce(sumTokens),
      generatedMs: Math.max(...pieces.map((tagged) => Date.parse(tagged.bundle.generatedAtUtc))),
    }));
    copies.sort((a, b) => totalTokenCount(b.totals) - totalTokenCount(a.totals) ||
      b.generatedMs - a.generatedMs || compareStrings(a.hostId, b.hostId));
    const winner = copies[0]!;
    if (!copies.every((copy) => TOKEN_FIELDS.every((field) => winner.totals[field] >= copy.totals[field]))) {
      noteOverlap(
        winner.pieces[0]!.record.provider,
        copies.flatMap((copy) => copy.pieces),
        "Account history seen on several machines with different usage for the same session; kept the largest copy",
      );
    }
    sessions.push(...winner.pieces.map((tagged) => tagged.record));
  }

  // Native sessions copied between machines (a synced history folder) keep their ids and timestamps,
  // even when one copy has more turns. Both copies count, since the data cannot prove them the same.
  const sameSession = new Map<string, TaggedRecord[]>();
  for (const tagged of hostRecords) {
    const key = sessionKey(tagged.record.provider, baseSessionId(tagged.record.sessionId));
    sameSession.set(key, [...(sameSession.get(key) ?? []), tagged]);
  }
  for (const group of sameSession.values()) {
    const overlapping = group.filter((tagged) => group.some((other) =>
      other.record.hostId !== tagged.record.hostId && spansOverlap(tagged.record, other.record)));
    if (overlapping.length > 0) {
      noteOverlap(
        overlapping[0]!.record.provider,
        overlapping,
        "The same session id at overlapping times on several machines, possibly a synced history folder; counted on each machine",
      );
    }
  }
  for (const entry of overlapCounts.values()) {
    possibleOverlap.push({ provider: entry.provider, sources: entry.sources, sessionCount: entry.count, reason: entry.reason });
  }

  const coverage = kept.flatMap(({ name, bundle }) => bundle.coverage.map((entry) => ({
    ...entry,
    partialReason: entry.partialReason === null ? null : `${name}: ${entry.partialReason}`,
  })));

  return {
    year: years.size === 1 ? Array.from(years)[0]! : null,
    sessions,
    coverage,
    sources,
    partial: inputs.some((input) => input.status !== "ok"),
    possibleOverlap,
  };
}

function prefers(candidate: TaggedRecord, existing: TaggedRecord): boolean {
  const candidateOwn = candidate.bundle.hostId === candidate.record.hostId;
  const existingOwn = existing.bundle.hostId === existing.record.hostId;
  if (candidateOwn !== existingOwn) return candidateOwn;
  return compareGenerated(candidate.bundle, existing.bundle) > 0;
}
