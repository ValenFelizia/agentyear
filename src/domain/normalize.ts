import { createHash } from "node:crypto";
import type { NormalizedTokens, TokenDefinition } from "./types.js";

const MIN_TARGET_YEAR = 2000;
const MAX_TARGET_YEAR = 2100;

export interface RawTokenUsage {
  readonly inputTokens?: number | null | undefined;
  readonly cachedInputTokens?: number | null | undefined;
  readonly cacheCreationTokens?: number | null | undefined;
  readonly outputTokens?: number | null | undefined;
  readonly reasoningTokens?: number | null | undefined;
}

const yearMonthFormatters = new Map<string, Intl.DateTimeFormat>();
const localDayFormatters = new Map<string, Intl.DateTimeFormat>();
const localHourFormatters = new Map<string, Intl.DateTimeFormat>();

function getYearMonthFormatter(timeZone: string): Intl.DateTimeFormat {
  let formatter = yearMonthFormatters.get(timeZone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat("en-US", {
      timeZone,
      year: "numeric",
      month: "numeric",
    });
    yearMonthFormatters.set(timeZone, formatter);
  }
  return formatter;
}

function getLocalDayFormatter(timeZone: string): Intl.DateTimeFormat {
  let formatter = localDayFormatters.get(timeZone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat("en-US", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    });
    localDayFormatters.set(timeZone, formatter);
  }
  return formatter;
}

function getLocalHourFormatter(timeZone: string): Intl.DateTimeFormat {
  let formatter = localHourFormatters.get(timeZone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat("en-US", {
      timeZone,
      hour: "2-digit",
      hourCycle: "h23",
    });
    localHourFormatters.set(timeZone, formatter);
  }
  return formatter;
}

function sanitizeTokenCount(value: number | null | undefined): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
    return 0;
  }
  return Math.floor(value);
}

function parseValidDate(input: string | Date): Date {
  if (input instanceof Date) {
    if (Number.isNaN(input.getTime())) {
      throw new RangeError("Invalid date input");
    }
    return input;
  }
  if (typeof input !== "string" || input.trim().length === 0) {
    throw new RangeError("Invalid date input");
  }
  const parsed = new Date(input);
  if (Number.isNaN(parsed.getTime())) {
    throw new RangeError(`Invalid date input: ${input}`);
  }
  return parsed;
}

function readPart(
  parts: readonly Intl.DateTimeFormatPart[],
  type: Intl.DateTimeFormatPartTypes,
): string {
  const value = parts.find((part) => part.type === type)?.value;
  if (value === undefined) {
    throw new Error(`Missing "${type}" part from Intl.DateTimeFormat`);
  }
  return value;
}

export function normalizeTokens(
  raw: RawTokenUsage,
  definition: TokenDefinition,
): NormalizedTokens {
  const inputTokens = sanitizeTokenCount(raw.inputTokens);
  const rawCachedInputTokens = sanitizeTokenCount(raw.cachedInputTokens);
  const cacheCreationTokens = sanitizeTokenCount(raw.cacheCreationTokens);
  const outputTokens = sanitizeTokenCount(raw.outputTokens);
  const rawReasoningTokens = sanitizeTokenCount(raw.reasoningTokens);

  let uncachedInputTokens: number;
  let cachedInputTokens: number;
  switch (definition) {
    case "openai-inclusive":
      cachedInputTokens = Math.min(rawCachedInputTokens, inputTokens);
      uncachedInputTokens = inputTokens - cachedInputTokens;
      break;
    case "anthropic-split":
      cachedInputTokens = rawCachedInputTokens;
      uncachedInputTokens = inputTokens;
      break;
    default: {
      const exhaustive: never = definition;
      throw new RangeError(`Unsupported token definition: ${String(exhaustive)}`);
    }
  }

  const reasoningTokens = Math.min(rawReasoningTokens, outputTokens);

  return {
    uncachedInputTokens,
    cachedInputTokens,
    cacheCreationTokens,
    outputTokens,
    reasoningTokens,
  };
}

export function hashWorkspacePath(
  rawPath: string | null | undefined,
): string | null {
  if (rawPath == null) {
    return null;
  }
  const trimmed = rawPath.trim();
  if (trimmed.length === 0) {
    return null;
  }

  const normalizedSlashes = trimmed
    .replaceAll("\\", "/")
    .replace(/^([a-z]):(?=\/|$)/, (_, drive: string) => `${drive.toUpperCase()}:`);
  const withoutTrailingSlashes = normalizedSlashes.replace(/\/+$/, "");
  const canonicalPath =
    withoutTrailingSlashes.length === 0 ? "/" : withoutTrailingSlashes;

  return createHash("sha256")
    .update(canonicalPath, "utf8")
    .digest("hex")
    .slice(0, 16);
}

export function resolveTargetYear(
  now: Date,
  explicitYear?: number,
  timeZone?: string,
): number {
  if (explicitYear !== undefined) {
    if (
      !Number.isSafeInteger(explicitYear) ||
      explicitYear < MIN_TARGET_YEAR ||
      explicitYear > MAX_TARGET_YEAR
    ) {
      throw new RangeError(
        `Invalid target year "${explicitYear}": must be an integer between ${MIN_TARGET_YEAR} and ${MAX_TARGET_YEAR}.`,
      );
    }
    return explicitYear;
  }

  const validNow = parseValidDate(now);
  const resolvedTimeZone = timeZone ?? "UTC";
  const parts = getYearMonthFormatter(resolvedTimeZone).formatToParts(validNow);
  const year = Number(readPart(parts, "year"));
  const month = Number(readPart(parts, "month"));

  return month === 1 ? year - 1 : year;
}

export function parseUtcDayMs(day: string): number | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  if (!match) return null;

  const year = Number(match[1]);
  const month = Number(match[2]);
  const date = Number(match[3]);
  const utcMs = Date.UTC(year, month - 1, date);
  const verify = new Date(utcMs);

  if (
    verify.getUTCFullYear() !== year ||
    verify.getUTCMonth() !== month - 1 ||
    verify.getUTCDate() !== date
  ) {
    return null;
  }

  return utcMs;
}

export function formatLocalDay(
  utcInput: string | Date,
  timeZone: string,
): string {
  const date = parseValidDate(utcInput);
  const parts = getLocalDayFormatter(timeZone).formatToParts(date);
  const year = readPart(parts, "year").padStart(4, "0");
  const month = readPart(parts, "month").padStart(2, "0");
  const day = readPart(parts, "day").padStart(2, "0");
  return `${year}-${month}-${day}`;
}

export function getLocalHour(
  utcInput: string | Date,
  timeZone: string,
): number {
  const date = parseValidDate(utcInput);
  const parts = getLocalHourFormatter(timeZone).formatToParts(date);
  const rawHour = Number(readPart(parts, "hour"));
  // Some Intl implementations format midnight as 24 instead of 0.
  const normalizedHour = rawHour === 24 ? 0 : rawHour;
  if (!Number.isInteger(normalizedHour) || normalizedHour < 0 || normalizedHour > 23) {
    throw new RangeError(`Unexpected local hour "${rawHour}" for time zone "${timeZone}"`);
  }
  return normalizedHour;
}
