// Regenerates src/pricing/rates.snapshot.json from LiteLLM's public price table.
// Run it before a release, and add new models here instead of typing prices into the JSON.
//   node scripts/update-rates.mjs          write the snapshot and print what changed
//   node scripts/update-rates.mjs --check  exit 1 if the snapshot is out of date
import { readFile, writeFile } from "node:fs/promises";

const SOURCE = "https://raw.githubusercontent.com/BerriAI/litellm/main/model_prices_and_context_window.json";
const SNAPSHOT = new URL("../src/pricing/rates.snapshot.json", import.meta.url);

/** Tracked models by LiteLLM key prefix. A pair maps our id to a different LiteLLM id. */
const MODELS = {
  "": [
    "claude-opus-4-5", "claude-opus-4-6", "claude-opus-4-7", "claude-opus-4-8", "claude-opus-5", "claude-opus-5-5",
    "claude-sonnet-4-5", "claude-sonnet-4-6", "claude-sonnet-5", "claude-sonnet-5-5",
    "claude-haiku-4-5", "claude-haiku-5-5",
    "claude-fable-5", "claude-fable-5-1", "claude-fable-5-2",
    "gpt-4.1", "gpt-4.1-mini",
    "gpt-5", "gpt-5-mini", "gpt-5-codex", "gpt-5.1", "gpt-5.1-codex", "gpt-5.1-codex-max", "gpt-5.1-codex-mini",
    "gpt-5.2", "gpt-5.2-codex", "gpt-5.3-codex", "gpt-5.4", "gpt-5.4-mini", "gpt-5.5",
    "gpt-5.6-luna", "gpt-5.6-sol", "gpt-5.6-terra",
    "gpt-6-luna", "gpt-6-sol", "gpt-6-astra", "gpt-6.1-sol", "gpt-6.1-terra",
    "gpt-6.2-sol", "gpt-6.2-astra", "gpt-6.3-astra",
    "o3", "o4-mini",
  ],
  "gemini/": [
    "gemini-2.5-pro", "gemini-2.5-flash", ["gemini-3-flash", "gemini-3-flash-preview"],
    ["gemini-3.1-pro", "gemini-3.1-pro-preview"], "gemini-3.5-flash", "gemini-3.5-flash-lite",
    "gemini-3.6-flash", "gemini-3.7-flash", "gemini-3.8-flash",
    "gemini-4-neon", "gemini-4-argon", "gemini-4-hydrogen", "gemini-4-carbon",
  ],
  "vertex_ai/": [["gemini-3-pro", "gemini-3-pro-preview"]],
  "deepseek/": [
    "deepseek-chat", "deepseek-reasoner", ["deepseek-v4.1-flash", "deepseek-flash"], "deepseek-v4-pro", "deepseek-v4-flash",
  ],
  "xai/": ["grok-4.6", "grok-4.7"],
  "meta/": [
    "muse-spark-1.1", "muse-spark-1.2", "muse-spark-1.3", "muse-spark-1.2-contributor", "muse-spark-1.3-contributor",
    "muse-ember-1.0", "muse-wonder-1.0",
  ],
  "minimax/": [["minimax-m3", "MiniMax-M3"], ["minimax-m3.1-flash", "MiniMax-M3.1-Flash"]],
  "tencent/": ["hy4", "hy4-flash"],
  "zai/": ["glm-5", "glm-5.1", "glm-5.2", "glm-5.3", "glm-5.3-flash"],
  "moonshot/": ["kimi-k2.5", "kimi-k2.6", "kimi-k3", "kimi-k3.1-pro"],
  "dashscope/": ["qwen3.8-max", "qwen3.8-flash", "qwen4-max"],
  "xiaomi_mimo/": ["mimo-v2.6-pro", "mimo-v2.6-flash"],
};

/** Prices LiteLLM does not have right. Say where each one comes from. */
const OVERRIDES = {
  // models.dev, 2026-12-09. LiteLLM lists a launch promotion at 0.
  "muse-ember-1.1": rate(0.07, 0.002, 0, 0.35),
};

function rate(input, cached, cacheWrite, output) {
  return {
    inputPerMillion: input,
    cachedInputPerMillion: cached,
    cacheCreationPerMillion: cacheWrite,
    outputPerMillion: output,
  };
}

const perMillion = (usd) => Number((usd * 1e6).toFixed(6));

function fromLiteLlm(table, key) {
  const entry = table[key];
  const input = entry?.input_cost_per_token;
  const cached = entry?.cache_read_input_token_cost;
  const output = entry?.output_cost_per_token;
  if (![input, cached, output].every((usd) => typeof usd === "number" && usd > 0)) {
    throw new Error(`LiteLLM has no usable price for ${key}`);
  }
  return rate(perMillion(input), perMillion(cached), perMillion(entry.cache_creation_input_token_cost ?? 0), perMillion(output));
}

const response = await fetch(SOURCE);
if (!response.ok) throw new Error(`LiteLLM price table: HTTP ${response.status}`);
const table = await response.json();

const models = { ...OVERRIDES };
for (const [prefix, entries] of Object.entries(MODELS)) {
  for (const entry of entries) {
    const [id, sourceId] = Array.isArray(entry) ? entry : [entry, entry];
    models[id] = fromLiteLlm(table, prefix + sourceId);
  }
}

const current = JSON.parse(await readFile(SNAPSHOT, "utf8"));
const show = (r) => (r === undefined ? "none" : Object.values(r).join(" / "));
const changed = [...new Set([...Object.keys(current.models), ...Object.keys(models)])].filter(
  (id) => show(current.models[id]) !== show(models[id]),
);
for (const id of changed) console.log(`${id}: ${show(current.models[id])} -> ${show(models[id])}`);

if (changed.length === 0) {
  console.log("Rates are up to date.");
} else if (process.argv.includes("--check")) {
  process.exitCode = 1;
} else {
  const today = new Date().toISOString().slice(0, 10);
  const next = { ...current, pricingVersion: `litellm-${today}`, updatedAt: today, models };
  await writeFile(SNAPSHOT, JSON.stringify(next, null, 2) + "\n");
}
