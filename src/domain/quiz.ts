import rawModelCatalog from "../pricing/models.snapshot.json" with { type: "json" };
import providerPalette from "../studio/provider-palette.json" with { type: "json" };
import { displayModelName } from "./modelName.js";
import { PROVIDER_IDS, type ProviderId } from "./types.js";

const palette = providerPalette satisfies Record<ProviderId, { readonly label: string }>;

export const TIME_OF_DAY = ["morning", "afternoon", "evening", "night"] as const;
export type TimeOfDay = (typeof TIME_OF_DAY)[number];

export const LEGACY_MODEL_FAMILIES = [
  "opus",
  "sonnet",
  "haiku",
  "fable",
  "gpt",
  "gemini",
  "grok",
  "other",
] as const;
export type LegacyModelFamily = (typeof LEGACY_MODEL_FAMILIES)[number];

const LEGACY_FAMILY_SET: ReadonlySet<string> = new Set(LEGACY_MODEL_FAMILIES);

export const MODEL_FAMILIES = [
  "opus",
  "sonnet",
  "haiku",
  "fable",
  "gpt",
  "gemini",
  "grok",
  "deepseek",
  "kimi",
  "glm",
  "minimax",
  "qwen",
  "muse",
  "mistral",
  "other",
] as const;
export type ModelFamily = (typeof MODEL_FAMILIES)[number];

export type ModelGuessGrade = "exact" | "family" | "miss";

export interface ModelCatalogEntry {
  readonly id: string;
  readonly label: string;
  readonly provider: string;
  readonly family: ModelFamily;
}

export interface ModelCatalogSnapshot {
  readonly catalogVersion: string;
  readonly updatedAt: string;
  readonly models: readonly ModelCatalogEntry[];
}

export const MODEL_CATALOG: readonly ModelCatalogEntry[] = (rawModelCatalog as ModelCatalogSnapshot).models;

const QUICK_PICK_IDS: readonly string[] = [
  "claude-opus-5-5",
  "claude-sonnet-5-5",
  "claude-fable-5-2",
  "gpt-6.2-sol",
  "gpt-6-luna",
  "gpt-5.3-codex",
  "gemini-4-neon",
  "grok-4.7",
  "deepseek-v4.1-flash",
  "kimi-k3.1-pro",
];

const catalogById = new Map<string, ModelCatalogEntry>(MODEL_CATALOG.map((entry) => [entry.id, entry]));
const catalogByLabel = new Map<string, ModelCatalogEntry>(
  MODEL_CATALOG.map((entry) => [entry.label.trim().toLowerCase(), entry]),
);

const CATALOG_VARIANT_TAIL = /-(?:low|medium|high|xhigh|fast|thinking|free|tiered)$/;
const CATALOG_DATED_TAIL = /(?:@\d{8}|-\d{8}|-\d{4}-\d{2}-\d{2})$/;
const CATALOG_DEDUPE_TAIL = /-(?:highspeed|ultraspeed|preview|latest)$/;

function resolveCatalogOrKnownModel(rawLower: string): string {
  const fromDisplay = displayModelName(rawLower).trim().toLowerCase();
  if (fromDisplay !== rawLower || catalogById.has(fromDisplay)) {
    return fromDisplay;
  }
  let name = rawLower
    .replace(/^cursor-(?=grok-)/, "")
    .replace(/^claude-(\d+(?:\.\d+)?)-(opus|sonnet|haiku|fable)(?=-|$)/, "claude-$2-$1");
  for (;;) {
    const spellings = [
      name,
      name.replace(/(\d)-(?=\d)/g, "$1."),
      name.replace(/(\d)\.(?=\d)/g, "$1-"),
    ];
    for (const candidate of spellings) {
      if (catalogById.has(candidate)) return candidate;
    }
    let shorter = name;
    if (/-max$/.test(shorter) && !/-codex-max$/.test(shorter)) {
      shorter = shorter.slice(0, -4);
    } else {
      shorter = shorter.replace(CATALOG_VARIANT_TAIL, "");
    }
    shorter = shorter.replace(CATALOG_DATED_TAIL, "");
    if (shorter === name) return rawLower;
    name = shorter;
  }
}

function canonicalModelId(raw: string): string {
  const trimmed = raw.trim();
  const byLabel = catalogByLabel.get(trimmed.toLowerCase());
  const base = byLabel ? byLabel.id : trimmed;
  let normalized = resolveCatalogOrKnownModel(base.trim().toLowerCase());
  for (;;) {
    const shorter = normalized.replace(CATALOG_DEDUPE_TAIL, "");
    if (shorter === normalized) break;
    normalized = resolveCatalogOrKnownModel(shorter);
  }
  return normalized;
}

export const MODEL_QUICK_PICKS: readonly ModelCatalogEntry[] = QUICK_PICK_IDS.flatMap((id) => {
  const entry = catalogById.get(id);
  return entry === undefined ? [] : [entry];
});

export const QUIZ_IDS = ["time", "model", "agent"] as const;
export type QuizId = (typeof QUIZ_IDS)[number];

export interface QuizChoice {
  readonly id: string;
  readonly label: string;
}

export interface QuizQuestion {
  readonly id: QuizId;
  readonly prompt: string;
  readonly choices: readonly QuizChoice[];
  readonly answer: string;
  readonly answerModel?: string | undefined;
  readonly detail: string;
}

export interface QuizGuess {
  readonly time: TimeOfDay | "skip";
  readonly model: string;
  readonly agent: ProviderId | "skip";
}

export interface QuizReport {
  readonly peakActivityHour: number | null;
  readonly topModel: { readonly model: string; readonly share: number } | null;
  readonly providers: readonly {
    readonly provider: ProviderId;
    readonly share: number;
    readonly tokens: { readonly outputTokens: number };
  }[];
}

export interface StudioModelGuess {
  readonly raw: string;
  readonly grade: ModelGuessGrade;
}

export interface StudioQuiz {
  readonly questions: readonly QuizQuestion[];
  readonly guess: QuizGuess | null;
  readonly modelGuess?: StudioModelGuess | null | undefined;
  readonly catalog: readonly ModelCatalogEntry[];
  readonly quickPicks: readonly ModelCatalogEntry[];
}

export const TIME_OF_DAY_CHOICES: readonly QuizChoice[] = [
  { id: "morning", label: "Morning" },
  { id: "afternoon", label: "Afternoon" },
  { id: "evening", label: "Evening" },
  { id: "night", label: "Night" },
];

export const MODEL_FAMILY_CHOICES: readonly QuizChoice[] = [
  { id: "opus", label: "Opus" },
  { id: "sonnet", label: "Sonnet" },
  { id: "haiku", label: "Haiku" },
  { id: "fable", label: "Fable" },
  { id: "gpt", label: "GPT" },
  { id: "gemini", label: "Gemini" },
  { id: "grok", label: "Grok" },
  { id: "other", label: "Other" },
];

export const AGENT_CHOICES: readonly QuizChoice[] = PROVIDER_IDS.map((id) => ({
  id,
  label: palette[id].label,
}));

export const QUIZ_PROMPTS: Readonly<Record<QuizId, string>> = {
  time: "What time of day do you code the most?",
  model: "Which model was your model of the year?",
  agent: "Which agent did you use the most?",
};

const MAX_MODEL_GUESS_LENGTH = 80;
const UNSAFE_MODEL_GUESS = /[\/\\,]|\.\.|[\u0000-\u001f\u007f]/;

/** Local hour 0..23 to the part of day the card's peak hour falls in. */
export function timeOfDay(hour: number): TimeOfDay | null {
  if (!Number.isInteger(hour) || hour < 0 || hour > 23) return null;
  if (hour >= 5 && hour <= 11) return "morning";
  if (hour >= 12 && hour <= 17) return "afternoon";
  if (hour >= 18 && hour <= 21) return "evening";
  return "night";
}

/** Family of a model name as the report shows it. `codex-*` and the o-series count as gpt. */
export function modelFamily(name: string): ModelFamily {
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

/** Legacy 8-bucket family matching `MODEL_FAMILY_CHOICES` for backwards-compatible Studio/site choices. */
export function legacyModelFamily(name: string): LegacyModelFamily {
  const family = modelFamily(name);
  return LEGACY_FAMILY_SET.has(family) ? (family as LegacyModelFamily) : "other";
}

/**
 * Two-tier grading for a model guess against the actual top model:
 * - `"exact"` when normalized `displayModelName` (minus preview/latest/speed tails) matches (case-insensitive)
 * - `"family"` when not exact, but both map to the same non-`"other"` family
 * - `"miss"` otherwise
 */
export function gradeModelGuess(guess: string, actualModel: string): ModelGuessGrade {
  const trimmedGuess = guess.trim();
  const trimmedActual = actualModel.trim();
  if (trimmedGuess.length === 0 || trimmedActual.length === 0) return "miss";
  if (trimmedGuess.toLowerCase() === "skip") return "miss";

  const normalizedGuess = canonicalModelId(trimmedGuess);
  const normalizedActual = canonicalModelId(trimmedActual);
  if (normalizedGuess === normalizedActual) return "exact";

  const guessFamily = modelFamily(normalizedGuess);
  const actualFamily = modelFamily(normalizedActual);
  if (guessFamily !== "other" && guessFamily === actualFamily) return "family";
  return "miss";
}

function isValidModelGuess(value: string): boolean {
  const trimmed = value.trim();
  if (trimmed.length === 0 || trimmed.length > MAX_MODEL_GUESS_LENGTH) return false;
  if (trimmed !== value) return false;
  if (UNSAFE_MODEL_GUESS.test(trimmed)) return false;
  return true;
}

function choiceList(choices: readonly string[]): string {
  return [...choices, "skip"].join(", ");
}

function parsePart<T extends string>(part: string, raw: string, choices: readonly T[]): T | "skip" {
  const normalized = raw.toLowerCase();
  if (normalized === "skip") return "skip";
  if ((choices as readonly string[]).includes(normalized)) return normalized as T;
  throw new Error(`Invalid --guess ${part} "${raw}": expected one of ${choiceList(choices)}.`);
}

function parseModelPart(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.length === 0 || trimmed.length > MAX_MODEL_GUESS_LENGTH || UNSAFE_MODEL_GUESS.test(trimmed)) {
    throw new Error(
      `Invalid --guess model "${raw}": expected a model id, family (${choiceList(LEGACY_MODEL_FAMILIES)}), or skip (max ${MAX_MODEL_GUESS_LENGTH} chars, no paths or control characters).`,
    );
  }
  const lower = trimmed.toLowerCase();
  if (lower === "skip") return "skip";
  return canonicalModelId(trimmed);
}

/** `--guess time,model,agent`. `skip` may stand in for any of the three. */
export function parseGuess(raw: string): QuizGuess {
  const trimmed = raw.trim();
  // PowerShell reads unquoted commas as a list, and some npm shims pass it on joined by spaces.
  const parts = trimmed.includes(",") ? trimmed.split(/\s*,\s*/) : trimmed.split(/\s+/);
  if (parts.length !== 3) {
    throw new Error(
      `Invalid --guess "${raw}": expected three comma-separated values (time, model, agent). Time: ${choiceList(TIME_OF_DAY)}. Model: any model id or ${choiceList(LEGACY_MODEL_FAMILIES)}. Agent: ${choiceList(PROVIDER_IDS)}.`,
    );
  }
  return {
    time: parsePart("time", parts[0] ?? "", TIME_OF_DAY),
    model: parseModelPart(parts[1] ?? ""),
    agent: parsePart("agent", parts[2] ?? "", PROVIDER_IDS),
  };
}

export function isQuizGuess(value: unknown): value is QuizGuess {
  if (typeof value !== "object" || value === null) return false;
  const guess = value as Record<string, unknown>;
  if (Object.keys(guess).length !== 3) return false;
  const time = guess["time"];
  const model = guess["model"];
  const agent = guess["agent"];
  return (
    (time === "skip" || (typeof time === "string" && (TIME_OF_DAY as readonly string[]).includes(time))) &&
    (model === "skip" || (typeof model === "string" && isValidModelGuess(model))) &&
    (agent === "skip" || (typeof agent === "string" && (PROVIDER_IDS as readonly string[]).includes(agent)))
  );
}

function formatHour(hour: number): string {
  return `${String(hour).padStart(2, "0")}:00`;
}

function formatShare(share: number): string {
  if (share > 0 && share < 0.005) return "<1%";
  return `${Math.round(share * 100)}%`;
}

/** Questions the history can answer, in time, model, agent order. */
export function quizQuestions(report: QuizReport): QuizQuestion[] {
  const questions: QuizQuestion[] = [];
  const hour = report.peakActivityHour;
  const part = hour === null ? null : timeOfDay(hour);
  if (part !== null && hour !== null) {
    questions.push({
      id: "time",
      prompt: QUIZ_PROMPTS.time,
      choices: TIME_OF_DAY_CHOICES,
      answer: part,
      detail: formatHour(hour),
    });
  }
  const modelName = report.topModel?.model ?? "";
  if (report.topModel !== null && modelName.length > 0 && report.topModel.share > 0) {
    questions.push({
      id: "model",
      prompt: QUIZ_PROMPTS.model,
      choices: MODEL_FAMILY_CHOICES,
      answer: legacyModelFamily(modelName),
      answerModel: displayModelName(modelName),
      detail: `${modelName}, ${formatShare(report.topModel.share)} of your output`,
    });
  }
  const withOutput = report.providers.filter((provider) => provider.tokens.outputTokens > 0);
  const top = withOutput[0];
  if (top !== undefined && withOutput.length >= 2) {
    questions.push({
      id: "agent",
      prompt: QUIZ_PROMPTS.agent,
      choices: AGENT_CHOICES,
      answer: top.provider,
      detail: `${formatShare(top.share)} of your output`,
    });
  }
  return questions;
}

export function buildStudioQuiz(report: QuizReport, guess: QuizGuess | null): StudioQuiz {
  const questions = quizQuestions(report);
  const modelQuestion = questions.find((question) => question.id === "model");
  if (guess === null || guess.model === "skip" || modelQuestion?.answerModel === undefined) {
    return {
      questions,
      guess,
      modelGuess: null,
      catalog: MODEL_CATALOG,
      quickPicks: MODEL_QUICK_PICKS,
    };
  }

  const grade = gradeModelGuess(guess.model, modelQuestion.answerModel);
  const compatModel =
    grade !== "miss"
      ? modelQuestion.answer
      : guess.model === "other"
        ? "other"
        : legacyModelFamily(guess.model) === modelQuestion.answer
          ? guess.model
          : legacyModelFamily(guess.model);

  return {
    questions,
    guess: { ...guess, model: compatModel },
    modelGuess: { raw: guess.model, grade },
    catalog: MODEL_CATALOG,
    quickPicks: MODEL_QUICK_PICKS,
  };
}
