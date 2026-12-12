import { DEFAULT_PRICING_SNAPSHOT } from "../pricing/pricing.js";

const PRICED_MODELS: ReadonlySet<string> = new Set(Object.keys(DEFAULT_PRICING_SNAPSHOT.models));

/** Models the report groups even though the price snapshot has no row for them. */
const UNPRICED_MODELS: ReadonlySet<string> = new Set(["grok-4.5", "composer-2.5"]);

/** One dated build, named here because any other four-digit tail may be a private name. */
const BUILD_NAMES: ReadonlyMap<string, string> = new Map([
  ["deepseek-v4-1-flash-1017", "deepseek-v4.1-flash"],
]);

/** Effort, speed, thinking and free hosting. On a Codex model `max` is a tier, so it stays. */
const VARIANT_TAIL = /-(?:low|medium|high|xhigh|fast|thinking|free|tiered|(?<!-codex-)max)$/;
const DATED_TAIL = /(?:@\d{8}|-\d{8}|-\d{4}-\d{2}-\d{2})$/;

function knownModel(name: string): string | null {
  const spellings = [
    name,
    name.replace(/(\d)-(?=\d)/g, "$1."),
    name.replace(/(\d)\.(?=\d)/g, "$1-"),
  ];
  return spellings.find((s) => PRICED_MODELS.has(s) || UNPRICED_MODELS.has(s)) ?? null;
}

/** The known model `raw` is a variant of, or null when agentyear does not recognize it. */
function resolveModel(raw: string): string | null {
  let name = raw
    .replace(/^cursor-(?=grok-)/, "")
    .replace(/^claude-(\d+(?:\.\d+)?)-(opus|sonnet|haiku|fable)(?=-|$)/, "claude-$2-$1");
  for (;;) {
    const known = BUILD_NAMES.get(name) ?? knownModel(name);
    if (known !== null) return known;
    const shorter = name.replace(VARIANT_TAIL, "").replace(DATED_TAIL, "");
    if (shorter === name) return null;
    name = shorter;
  }
}

/**
 * The name the report groups a raw model id under. Pricing aliases are not
 * used, because some of them jump versions. An unrecognized name is unchanged.
 */
export function displayModelName(raw: string): string {
  return resolveModel(raw.trim().toLowerCase()) ?? raw;
}

/** Case-sensitive on purpose: an unusual spelling may be a private name. */
export function isKnownModelVariant(raw: string): boolean {
  return resolveModel(raw) !== null;
}

/** False for the labels sources use when the log names no model. */
export function isNamedModel(name: string): boolean {
  return name !== "unknown" && name !== "default";
}
