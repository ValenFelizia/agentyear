import { DEFAULT_PRICING_SNAPSHOT } from "../pricing/pricing.js";

/**
 * Maps a raw model id to the name shown in the report.
 * Folds effort, speed, thinking, free-host, and dated tails only when the
 * remainder is a known model. Pricing aliases that jump versions are not used,
 * and an unrecognized name is returned unchanged.
 */
const PRICED_MODELS: ReadonlySet<string> = new Set(Object.keys(DEFAULT_PRICING_SNAPSHOT.models));

/** Families the report names even when the price snapshot has no row for them. */
const UNPRICED_FAMILIES: ReadonlySet<string> = new Set(["grok-4.5", "composer-2.5"]);

const EXPLICIT_NAMES: Readonly<Record<string, string>> = {
  "claude-4.5-sonnet": "claude-sonnet-4-5",
  "kimi-k3-max": "kimi-k3",
};

const EFFORT_TAGS: ReadonlySet<string> = new Set(["low", "medium", "high", "xhigh", "fast"]);
const HOST_TAGS: ReadonlySet<string> = new Set(["thinking", "free"]);

const DATED_TAILS: readonly RegExp[] = [/@\d{8}$/, /-\d{4}-\d{2}-\d{2}$/, /-\d{8}$/];

const NON_MODELS: ReadonlySet<string> = new Set(["unknown", "default"]);

function isKnownBase(name: string): boolean {
  return PRICED_MODELS.has(name) || UNPRICED_FAMILIES.has(name);
}

function canonicalKnown(name: string): string | null {
  const explicit = EXPLICIT_NAMES[name];
  if (explicit !== undefined && isKnownBase(explicit)) return explicit;
  if (isKnownBase(name)) return name;
  const dotted = name.replace(/(\d)-(?=\d)/g, "$1.");
  if (dotted !== name && isKnownBase(dotted)) return dotted;
  const dashed = name.replace(/(\d)\.(?=\d)/g, "$1-");
  if (dashed !== name && isKnownBase(dashed)) return dashed;
  return null;
}

function stripDatedTails(value: string): string {
  let current = value;
  let changed = true;
  while (changed) {
    changed = false;
    for (const pattern of DATED_TAILS) {
      const next = current.replace(pattern, "");
      if (next !== current) {
        current = next;
        changed = true;
      }
    }
  }
  return current;
}

function stripTrailingTags(value: string): string {
  const parts = value.split("-");
  let removedEffort = false;
  while (parts.length > 1) {
    const last = parts[parts.length - 1]!;
    if (EFFORT_TAGS.has(last) || HOST_TAGS.has(last)) {
      if (EFFORT_TAGS.has(last)) removedEffort = true;
      parts.pop();
      continue;
    }
    if (last === "tiered" && removedEffort) {
      parts.pop();
      continue;
    }
    break;
  }
  return parts.join("-");
}

function stripBuildTail(value: string): string {
  const base = /^(.*)-\d{4}$/.exec(value)?.[1];
  if (base === undefined || base.length === 0 || canonicalKnown(base) === null) return value;
  return base;
}

export function displayModelName(raw: string): string {
  const trimmed = raw.trim();
  if (NON_MODELS.has(trimmed)) return trimmed;
  const lower = trimmed.toLowerCase();
  const direct = canonicalKnown(lower);
  if (direct !== null) return direct;

  let value = lower;
  if (value.startsWith("cursor-grok-")) value = value.slice("cursor-".length);
  value = stripDatedTails(value);
  value = stripTrailingTags(value);
  value = stripBuildTail(value);
  return canonicalKnown(value) ?? trimmed;
}

/** True when the id is a catalog model or a variant of one. */
export function isCatalogModelName(raw: string): boolean {
  return isKnownBase(displayModelName(raw.trim()));
}
