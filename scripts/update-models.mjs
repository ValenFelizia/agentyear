// Regenerates src/pricing/models.snapshot.json from models.dev's public model catalog
// merged with tracked models from src/pricing/rates.snapshot.json.
//   node scripts/update-models.mjs          write the snapshot and print what changed
//   node scripts/update-models.mjs --check  exit 1 if the snapshot is out of date
import { readFile, writeFile } from "node:fs/promises";

const SOURCE = "https://models.dev/api.json";
const RATES_SNAPSHOT = new URL("../src/pricing/rates.snapshot.json", import.meta.url);
const MODELS_SNAPSHOT = new URL("../src/pricing/models.snapshot.json", import.meta.url);

/** Coding-agent model providers from models.dev, in display order. */
const PROVIDERS = [
  { apiId: "anthropic", provider: "anthropic", allow: /^claude-/ },
  { apiId: "openai", provider: "openai", allow: /^(?:gpt-|o\d|codex-)/ },
  { apiId: "google", provider: "google", allow: /^(?:gemini-|gemma-)/ },
  { apiId: "xai", provider: "xai", allow: /^grok-/ },
  { apiId: "deepseek", provider: "deepseek", allow: /^deepseek-/ },
  { apiId: "moonshotai", provider: "moonshot", allow: /^kimi-/ },
  { apiId: "zai", provider: "zai", allow: /^glm-/ },
  { apiId: "minimax", provider: "minimax", allow: /^minimax-/ },
  { apiId: "alibaba", provider: "qwen", allow: /^qwen/ },
  { apiId: "meta", provider: "meta", allow: /^(?:muse-|llama-)/ },
  { apiId: "mistral", provider: "mistral", allow: /^(?:mistral|ministral|codestral|magistral|devstral)-/ },
  { apiId: "xiaomi", provider: "xiaomi", allow: /^mimo-/ },
];

const PROVIDER_ORDER = new Map([
  ...PROVIDERS.map(({ provider }, index) => [provider, index]),
  ["tencent", PROVIDERS.length],
]);

/** Non-chat, non-coding, or domain-locked variants excluded from the catalog. */
const EXCLUDE_ID =
  /embed|tts|whisper|dall-e|imagen|veo|sora|moderation|rerank|transcribe|speech|audio|realtime|music|lyria|ocr|voxtral|-image\b|-live\b|-healthcare\b|-character\b|^qwen-mt-|-legal\b|deep-research|-customtools\b|-non-reasoning\b|-reasoning\b|-multi-agent\b/i;

/** Known models unpriced in rates.snapshot.json (mirrors src/domain/modelName.ts). */
const UNPRICED_MODELS = new Set(["grok-4.5", "composer-2.5"]);

/** Explicit source-id aliases (mirrors update-rates.mjs & modelName.ts). */
const SOURCE_ID_ALIASES = new Map([
  ["deepseek-flash", "deepseek-v4.1-flash"],
  ["deepseek-v4-1-flash-1017", "deepseek-v4.1-flash"],
]);

const RATE_VARIANT_TAIL = /-(?:low|medium|high|xhigh|fast|thinking|free|tiered|(?<!-codex-)max)$/;
const CATALOG_DEDUPE_TAIL = /-(?:highspeed|ultraspeed|preview|latest)$/;
const DATED_TAIL = /(?:@\d{8}|-\d{8}|-\d{4}-\d{2}-\d{2})$/;

function modelFamily(name) {
  const lower = name.trim().toLowerCase();
  if (lower.length === 0) return "other";
  if (/^(?:codex-|o\d)/.test(lower)) return "gpt";
  if (/^(?:mistral|ministral|codestral|magistral|devstral)(?:[-_\s]|$)/.test(lower)) return "mistral";
  const segments = lower.split(/[^a-z0-9]+/);
  for (const segment of segments) {
    if (segment === "opus") return "opus";
    if (segment === "sonnet") return "sonnet";
    if (segment === "haiku") return "haiku";
    if (segment === "fable") return "fable";
    if (segment === "gpt") return "gpt";
    if (segment === "gemini") return "gemini";
    if (segment === "grok") return "grok";
    if (segment === "deepseek") return "deepseek";
    if (segment === "kimi") return "kimi";
    if (segment === "glm") return "glm";
    if (segment === "minimax") return "minimax";
    if (/^qwen\d*$/.test(segment)) return "qwen";
    if (segment === "muse") return "muse";
    if (
      segment === "mistral" ||
      segment === "ministral" ||
      segment === "codestral" ||
      segment === "magistral" ||
      segment === "devstral"
    ) {
      return "mistral";
    }
  }
  return "other";
}

function inferProvider(id) {
  const lower = id.toLowerCase();
  if (lower.startsWith("claude-")) return "anthropic";
  if (/^(?:gpt-|o\d|codex-)/.test(lower)) return "openai";
  if (/^(?:gemini-|gemma-)/.test(lower)) return "google";
  if (lower.startsWith("grok-")) return "xai";
  if (lower.startsWith("deepseek-")) return "deepseek";
  if (lower.startsWith("kimi-")) return "moonshot";
  if (lower.startsWith("glm-")) return "zai";
  if (lower.startsWith("minimax-")) return "minimax";
  if (lower.startsWith("qwen")) return "qwen";
  if (/^(?:muse-|llama-)/.test(lower)) return "meta";
  if (/^(?:mistral|ministral|codestral|magistral|devstral)-/.test(lower)) return "mistral";
  if (lower.startsWith("mimo-")) return "xiaomi";
  if (/^hy\d/.test(lower)) return "tencent";
  return "other";
}

function formatFallbackLabel(id) {
  if (/^o\d/.test(id)) return id;
  if (id.startsWith("claude-")) {
    const rest = id.slice("claude-".length).replace(/(\d)-(?=\d)/g, "$1.");
    return (
      "Claude " +
      rest
        .split("-")
        .map((part) => (part ? part[0].toUpperCase() + part.slice(1) : ""))
        .join(" ")
    );
  }
  if (id.startsWith("gpt-")) {
    const [ver, ...tail] = id.slice("gpt-".length).split("-");
    const suffix = tail
      .map((part) => (part === "mini" || part === "nano" ? part : part[0].toUpperCase() + part.slice(1)))
      .join(" ");
    return suffix ? `GPT-${ver} ${suffix}` : `GPT-${ver}`;
  }
  if (id.startsWith("deepseek-")) {
    return (
      "DeepSeek " +
      id
        .slice("deepseek-".length)
        .split("-")
        .map((part) => (/^v\d/.test(part) ? part.toUpperCase() : part[0].toUpperCase() + part.slice(1)))
        .join(" ")
    );
  }
  if (id.startsWith("hy")) {
    return id
      .split("-")
      .map((part) => (/^hy\d/.test(part) ? part.toUpperCase() : part[0].toUpperCase() + part.slice(1)))
      .join(" ");
  }
  return id
    .split("-")
    .map((part) => (part ? part[0].toUpperCase() + part.slice(1) : ""))
    .join(" ");
}

function cleanLabel(rawName, id) {
  const name = String(rawName || id)
    .trim()
    .replace(/\s*\(latest\)$/i, "")
    .replace(/\s*\(\d{4}-\d{2}-\d{2}\)$/i, "")
    .replace(/\s+Latest$/i, "")
    .replace(/\s+Preview$/i, "")
    .replace(/\s+\d{4}$/, (match) => (id.endsWith(match.trim()) ? match : ""));
  return name.length > 0 ? name : formatFallbackLabel(id);
}

const rates = JSON.parse(await readFile(RATES_SNAPSHOT, "utf8"));
const pricedSet = new Set(Object.keys(rates.models));

function knownModel(name) {
  const spellings = [
    name,
    name.replace(/(\d)-(?=\d)/g, "$1."),
    name.replace(/(\d)\.(?=\d)/g, "$1-"),
  ];
  return spellings.find((s) => pricedSet.has(s) || UNPRICED_MODELS.has(s)) ?? null;
}

function resolveKnownModel(raw) {
  const aliased = SOURCE_ID_ALIASES.get(raw.trim().toLowerCase());
  if (aliased) return aliased;
  let name = raw
    .trim()
    .toLowerCase()
    .replace(/^cursor-(?=grok-)/, "")
    .replace(/^claude-(\d+(?:\.\d+)?)-(opus|sonnet|haiku|fable)(?=-|$)/, "claude-$2-$1");
  for (;;) {
    const known = knownModel(name);
    if (known !== null) return known;
    const shorter = name.replace(RATE_VARIANT_TAIL, "").replace(DATED_TAIL, "");
    if (shorter === name) return null;
    name = shorter;
  }
}

function normalizeCatalogId(raw) {
  const fromKnown = resolveKnownModel(raw);
  if (fromKnown !== null) return fromKnown;
  let name = raw
    .trim()
    .toLowerCase()
    .replace(/^cursor-(?=grok-)/, "")
    .replace(/^claude-(\d+(?:\.\d+)?)-(opus|sonnet|haiku|fable)(?=-|$)/, "claude-$2-$1");
  for (;;) {
    const shorter = name.replace(CATALOG_DEDUPE_TAIL, "").replace(DATED_TAIL, "");
    if (shorter === name) break;
    name = shorter;
  }
  return resolveKnownModel(name) ?? name;
}

const response = await fetch(SOURCE);
if (!response.ok) throw new Error(`models.dev API: HTTP ${response.status}`);
const api = await response.json();

/** @type {Map<string, { id: string, label: string, provider: string, family: string, rawId: string }>} */
const byId = new Map();

for (const { apiId, provider, allow } of PROVIDERS) {
  const entry = api[apiId];
  if (!entry?.models) {
    throw new Error(`models.dev API is missing expected provider "${apiId}"`);
  }
  for (const model of Object.values(entry.models)) {
    const rawId = String(model.id || "").trim();
    if (!rawId || rawId.includes("/")) continue;
    const lower = rawId.toLowerCase();
    if (!allow.test(lower)) continue;
    if (EXCLUDE_ID.test(lower)) continue;
    const inputMods = model.modalities?.input ?? [];
    const outputMods = model.modalities?.output ?? [];
    if (!inputMods.includes("text") || !outputMods.includes("text")) continue;
    if (outputMods.includes("image") || outputMods.includes("video") || outputMods.includes("audio")) continue;

    const id = normalizeCatalogId(rawId);
    const label = cleanLabel(model.name, id);
    const existing = byId.get(id);
    const isExactRaw = lower === id;
    const existingIsExact = existing ? existing.rawId.toLowerCase() === id : false;
    if (!existing || (isExactRaw && !existingIsExact) || (isExactRaw === existingIsExact && rawId.length < existing.rawId.length)) {
      byId.set(id, { id, label, provider, family: modelFamily(id), rawId });
    }
  }
}

for (const id of [...pricedSet, ...UNPRICED_MODELS]) {
  if (!byId.has(id)) {
    byId.set(id, {
      id,
      label: formatFallbackLabel(id),
      provider: inferProvider(id),
      family: modelFamily(id),
      rawId: id,
    });
  }
}

const models = [...byId.values()]
  .map(({ id, label, provider, family }) => ({ id, label, provider, family }))
  .sort((a, b) => {
    const pa = PROVIDER_ORDER.get(a.provider) ?? 999;
    const pb = PROVIDER_ORDER.get(b.provider) ?? 999;
    if (pa !== pb) return pa - pb;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });

let current = null;
try {
  current = JSON.parse(await readFile(MODELS_SNAPSHOT, "utf8"));
} catch {
  current = null;
}

const currentById = new Map((current?.models ?? []).map((m) => [m.id, m]));
const nextById = new Map(models.map((m) => [m.id, m]));
const allIds = [...new Set([...currentById.keys(), ...nextById.keys()])];
const show = (m) => (m === undefined ? "none" : `${m.label} (${m.provider}/${m.family})`);
const changed = allIds.filter((id) => JSON.stringify(currentById.get(id)) !== JSON.stringify(nextById.get(id)));

for (const id of changed) {
  console.log(`${id}: ${show(currentById.get(id))} -> ${show(nextById.get(id))}`);
}

const orderChanged =
  changed.length === 0 &&
  JSON.stringify(current?.models ?? []) !== JSON.stringify(models);

if (changed.length === 0 && !orderChanged) {
  console.log(`Model catalog is up to date (${models.length} models).`);
} else if (process.argv.includes("--check")) {
  if (orderChanged) console.log("Model catalog order changed.");
  process.exitCode = 1;
} else {
  const today = new Date().toISOString().slice(0, 10);
  const next = {
    catalogVersion: `models.dev-${today}`,
    updatedAt: today,
    models,
  };
  await writeFile(MODELS_SNAPSHOT, JSON.stringify(next, null, 2) + "\n");
  console.log(`Wrote ${models.length} models to src/pricing/models.snapshot.json.`);
}
