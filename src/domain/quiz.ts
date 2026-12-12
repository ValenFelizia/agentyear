import providerPalette from "../studio/provider-palette.json" with { type: "json" };
import { PROVIDER_IDS, type ProviderId } from "./types.js";

const palette = providerPalette satisfies Record<ProviderId, { readonly label: string }>;

export const TIME_OF_DAY = ["morning", "afternoon", "evening", "night"] as const;
export type TimeOfDay = (typeof TIME_OF_DAY)[number];

export const MODEL_FAMILIES = ["opus", "sonnet", "haiku", "fable", "gpt", "gemini", "grok", "other"] as const;
export type ModelFamily = (typeof MODEL_FAMILIES)[number];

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
  readonly detail: string;
}

export interface QuizGuess {
  readonly time: TimeOfDay | "skip";
  readonly model: ModelFamily | "skip";
  readonly agent: ProviderId | "skip";
}

export interface QuizScore {
  readonly right: number;
  readonly total: number;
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

export interface StudioQuiz {
  readonly questions: readonly QuizQuestion[];
  readonly guess: QuizGuess | null;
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

const FAMILY_TOKENS = ["opus", "sonnet", "haiku", "fable", "gpt", "gemini", "grok"] as const;

/** Local hour 0..23 to the part of day the card's peak hour falls in. */
export function timeOfDay(hour: number): TimeOfDay | null {
  if (!Number.isInteger(hour) || hour < 0 || hour > 23) return null;
  if (hour >= 5 && hour <= 11) return "morning";
  if (hour >= 12 && hour <= 17) return "afternoon";
  if (hour >= 18 && hour <= 21) return "evening";
  return "night";
}

/** Family of a model name as the report shows it. `codex-*` counts as gpt. */
export function modelFamily(name: string): ModelFamily {
  const lower = name.trim().toLowerCase();
  if (lower.startsWith("codex-")) return "gpt";
  const segments = lower.split(/[^a-z0-9]+/);
  for (const family of FAMILY_TOKENS) {
    if (segments.includes(family)) return family;
  }
  return "other";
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

/** `--guess time,model,agent`. `skip` may stand in for any of the three. */
export function parseGuess(raw: string): QuizGuess {
  const parts = raw.split(",").map((part) => part.trim());
  if (parts.length !== 3) {
    throw new Error(
      `Invalid --guess "${raw}": expected three comma-separated values (time, model, agent). Time: ${choiceList(TIME_OF_DAY)}. Model: ${choiceList(MODEL_FAMILIES)}. Agent: ${choiceList(PROVIDER_IDS)}.`,
    );
  }
  return {
    time: parsePart("time", parts[0] ?? "", TIME_OF_DAY),
    model: parsePart("model", parts[1] ?? "", MODEL_FAMILIES),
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
    (model === "skip" || (typeof model === "string" && (MODEL_FAMILIES as readonly string[]).includes(model))) &&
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

function picked(guess: QuizGuess, id: QuizId): string {
  return guess[id];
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
  if (report.topModel !== null && modelName.length > 0) {
    questions.push({
      id: "model",
      prompt: QUIZ_PROMPTS.model,
      choices: MODEL_FAMILY_CHOICES,
      answer: modelFamily(modelName),
      detail: modelName,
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

/**
 * Right/total over questions that were both answered and answerable.
 * A skip, or a guess for a dropped question, is not scored. Null when nothing is.
 */
export function gradeQuiz(report: QuizReport, guess: QuizGuess): QuizScore | null {
  let right = 0;
  let total = 0;
  for (const question of quizQuestions(report)) {
    const choice = picked(guess, question.id);
    if (choice === "skip") continue;
    total += 1;
    if (choice === question.answer) right += 1;
  }
  return total === 0 ? null : { right, total };
}

export function buildStudioQuiz(report: QuizReport, guess: QuizGuess | null): StudioQuiz {
  return { questions: quizQuestions(report), guess };
}
