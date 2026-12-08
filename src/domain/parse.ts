import path from "node:path";

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export function fileStem(filePath: string, extensions: readonly string[]): string {
  const base = path.basename(filePath);
  const extension = extensions.find((candidate) => base.endsWith(candidate));
  return extension === undefined ? base : base.slice(0, -extension.length);
}

/**
 * How a source writes timestamps:
 * - `milliseconds`: numbers are already epoch milliseconds, passed through unchanged.
 * - `secondsOrMilliseconds`: positive numbers below 1e11 are epoch seconds; others are milliseconds.
 * - `secondsOrMillisecondsLoose`: as above, and also accepts bigint and numeric strings.
 * Non-numeric strings are parsed with `Date.parse` under every policy.
 */
export type TimestampPolicy = "milliseconds" | "secondsOrMilliseconds" | "secondsOrMillisecondsLoose";

const SECONDS_CUTOFF = 1e11;

export function parseTimestampMs(value: unknown, policy: TimestampPolicy): number | null {
  if (policy === "milliseconds") {
    if (typeof value === "number" && Number.isFinite(value)) {
      return value;
    }
    if (typeof value === "string" && value.trim().length > 0) {
      const parsed = Date.parse(value);
      return Number.isFinite(parsed) ? parsed : null;
    }
    return null;
  }

  const loose = policy === "secondsOrMillisecondsLoose";
  if (loose && typeof value === "bigint") {
    return parseTimestampMs(Number(value), policy);
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value) || value <= 0) {
      return null;
    }
    return value < SECONDS_CUTOFF ? Math.floor(value * 1000) : Math.floor(value);
  }
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (trimmed.length === 0) {
      return null;
    }
    if (loose && /^\d+(?:\.\d+)?$/.test(trimmed)) {
      return parseTimestampMs(Number(trimmed), policy);
    }
    const parsed = Date.parse(trimmed);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
  }
  return null;
}
