import { readFileSync } from "node:fs";
import { Script } from "node:vm";
import { describe, expect, it } from "vitest";
import { displayModelName } from "../../src/domain/modelName.js";
import {
  buildStudioQuiz,
  gradeModelGuess,
  isQuizGuess,
  MODEL_CATALOG,
  MODEL_FAMILIES,
  MODEL_QUICK_PICKS,
  modelFamily,
  parseGuess,
  quizQuestions,
  timeOfDay,
  type QuizReport,
} from "../../src/domain/quiz.js";
import type { ProviderId } from "../../src/domain/types.js";
import { DEFAULT_PRICING_SNAPSHOT } from "../../src/pricing/pricing.js";

function report(overrides: Partial<QuizReport> = {}): QuizReport {
  return {
    peakActivityHour: 22,
    topModel: { model: "claude-opus-4.5", share: 0.62 },
    providers: [
      provider("claude", 620),
      provider("codex", 380),
    ],
    ...overrides,
  };
}

function provider(id: ProviderId, outputTokens: number) {
  return {
    provider: id,
    share: outputTokens / 1000,
    tokens: { outputTokens },
  };
}

describe("parseGuess", () => {
  it("accepts three values, skip, and ignores case and surrounding spaces", () => {
    expect(parseGuess("night,opus,claude")).toEqual({ time: "night", model: "opus", agent: "claude" });
    // What npm's older PowerShell shims pass for an unquoted night,opus,claude.
    expect(parseGuess("night opus claude")).toEqual({ time: "night", model: "opus", agent: "claude" });
    expect(parseGuess(" Night , Opus , Claude ")).toEqual({ time: "night", model: "opus", agent: "claude" });
    expect(parseGuess("skip,SKIP,grok-build")).toEqual({ time: "skip", model: "skip", agent: "grok-build" });
  });

  it("names the bad part and lists the valid choices", () => {
    expect(() => parseGuess("dawn,opus,claude")).toThrow(
      'Invalid --guess time "dawn": expected one of morning, afternoon, evening, night, skip.',
    );
    expect(() => parseGuess("night,opus,unknown")).toThrow(
      'Invalid --guess agent "unknown": expected one of claude, codex, opencode, antigravity, pi, grok-build, grok-bot, copilot, droid, hermes, cursor, muse, devin, skip.',
    );
    expect(() => parseGuess("night,opus")).toThrow(
      /Invalid --guess "night,opus": expected three comma-separated values \(time, model, agent\)\.[\s\S]*morning, afternoon, evening, night, skip[\s\S]*opus, sonnet, haiku, fable, gpt, gemini, grok, other, skip[\s\S]*claude, codex, opencode, antigravity, pi, grok-build, grok-bot, copilot, droid, hermes, cursor, muse, devin, skip/,
    );
  });
  it("accepts concrete model ids, free-text names, and rejects paths, control chars, or overly long names", () => {
    expect(parseGuess("night,claude-opus-5-5,claude")).toEqual({
      time: "night",
      model: "claude-opus-5-5",
      agent: "claude",
    });
    expect(parseGuess("night,CLAUDE-OPUS-5.5,claude")).toEqual({
      time: "night",
      model: "claude-opus-5-5",
      agent: "claude",
    });
    expect(parseGuess("evening,gpt-6.2-sol,codex")).toEqual({
      time: "evening",
      model: "gpt-6.2-sol",
      agent: "codex",
    });
    expect(parseGuess("morning,gemini-4-neon,antigravity")).toEqual({
      time: "morning",
      model: "gemini-4-neon",
      agent: "antigravity",
    });
    expect(parseGuess("night,my-local-model,opencode")).toEqual({
      time: "night",
      model: "my-local-model",
      agent: "opencode",
    });

    for (const bad of ["../etc/passwd", "a/b", "a\\b", "foo\nbar", "foo\x00bar", "   ", "a".repeat(81)]) {
      expect(() => parseGuess(`night,${bad},claude`)).toThrow(/Invalid --guess model/);
      expect(isQuizGuess({ time: "night", model: bad, agent: "claude" })).toBe(false);
    }

    expect(isQuizGuess({ time: "night", model: "claude-opus-5-5", agent: "claude" })).toBe(true);
    expect(isQuizGuess({ time: "night", model: "opus", agent: "claude" })).toBe(true);
    expect(isQuizGuess({ time: "night", model: "skip", agent: "skip" })).toBe(true);
  });
});

describe("time of day and model family", () => {
  it("splits the day at 4/5, 11/12, 17/18 and 21/22", () => {
    expect(timeOfDay(4)).toBe("night");
    expect(timeOfDay(5)).toBe("morning");
    expect(timeOfDay(11)).toBe("morning");
    expect(timeOfDay(12)).toBe("afternoon");
    expect(timeOfDay(17)).toBe("afternoon");
    expect(timeOfDay(18)).toBe("evening");
    expect(timeOfDay(21)).toBe("evening");
    expect(timeOfDay(22)).toBe("night");
    expect(timeOfDay(0)).toBe("night");
    expect(timeOfDay(23)).toBe("night");
  });

  it("maps expanded model families, counts codex-* as gpt, and sends everything else to other", () => {
    expect(modelFamily("claude-opus-4.5")).toBe("opus");
    expect(modelFamily("claude-3-5-sonnet")).toBe("sonnet");
    expect(modelFamily("claude-haiku-4-5")).toBe("haiku");
    expect(modelFamily("claude-fable-5")).toBe("fable");
    expect(modelFamily("gpt-5.1-codex")).toBe("gpt");
    expect(modelFamily("codex-mini")).toBe("gpt");
    expect(modelFamily("o3")).toBe("gpt");
    expect(modelFamily("gemini-2.5-pro")).toBe("gemini");
    expect(modelFamily("grok-4")).toBe("grok");
    expect(modelFamily("deepseek-v4.1-flash")).toBe("deepseek");
    expect(modelFamily("kimi-k3.1-pro")).toBe("kimi");
    expect(modelFamily("glm-5.3-flash")).toBe("glm");
    expect(modelFamily("minimax-m3.1-flash")).toBe("minimax");
    expect(modelFamily("qwen3.8-max")).toBe("qwen");
    expect(modelFamily("muse-spark-1.3")).toBe("muse");
    expect(modelFamily("codestral-2508")).toBe("mistral");
    expect(modelFamily("mistral-large-4")).toBe("mistral");
    expect(modelFamily("Custom model 1")).toBe("other");
  });
});

describe("gradeModelGuess", () => {
  it("grades exact, same-family, and miss across concrete ids, preview/latest variants, labels, and legacy family slugs", () => {
    expect(gradeModelGuess("claude-opus-5-5", "claude-opus-5-5")).toBe("exact");
    expect(gradeModelGuess("CLAUDE-OPUS-5.5", "claude-opus-5-5-high")).toBe("exact");
    expect(gradeModelGuess("Claude Opus 5.5", "claude-opus-5-5")).toBe("exact");
    expect(gradeModelGuess("gemini-3-pro", "gemini-3-pro-preview")).toBe("exact");
    expect(gradeModelGuess("mistral-large", "mistral-large-latest")).toBe("exact");
    expect(gradeModelGuess("gpt-6.2-sol", "gpt-6.2-sol")).toBe("exact");
    expect(gradeModelGuess("my-custom-llm", "MY-CUSTOM-LLM")).toBe("exact");

    expect(gradeModelGuess("claude-opus-4-6", "claude-opus-5-5")).toBe("family");
    expect(gradeModelGuess("opus", "claude-opus-5-5")).toBe("family");
    expect(gradeModelGuess("deepseek-v4-pro", "deepseek-v4.1-flash")).toBe("family");
    expect(gradeModelGuess("qwen3.8-max", "qwen4-max")).toBe("family");
    expect(gradeModelGuess("codestral", "mistral-large-4")).toBe("family");

    expect(gradeModelGuess("claude-sonnet-5-5", "claude-opus-5-5")).toBe("miss");
    expect(gradeModelGuess("skip", "claude-opus-5-5")).toBe("miss");
    expect(gradeModelGuess("other", "Custom model 1")).toBe("miss");
    expect(gradeModelGuess("Custom model 1", "Custom model 2")).toBe("miss");
  });

  it("matches browser WrappedFlow.gradeModelGuess across catalog labels, variants, families, and custom models", () => {
    const source = readFileSync(new URL("../../src/studio/wrapped.js", import.meta.url), "utf8");
    const wrapped = new Script(`${source}\nWrappedFlow`).runInNewContext() as {
      gradeModelGuess: (guess: string, actual: string, catalog: typeof MODEL_CATALOG) => string;
      searchModelCatalog: (
        query: string,
        catalog: typeof MODEL_CATALOG,
        quickPicks: typeof MODEL_QUICK_PICKS,
        limit?: number,
      ) => readonly { id: string; label: string }[];
    };
    const pairs: readonly [string, string][] = [
      ["claude-opus-5-5", "claude-opus-5-5"],
      ["CLAUDE-OPUS-5.5", "claude-opus-5-5-high"],
      ["Claude Opus 5.5", "claude-opus-5-5"],
      ["gemini-3-pro", "gemini-3-pro-preview"],
      ["mistral-large", "mistral-large-latest"],
      ["my-custom-llm", "MY-CUSTOM-LLM"],
      ["claude-opus-4-6", "claude-opus-5-5"],
      ["opus", "claude-opus-5-5"],
      ["deepseek-v4-pro", "deepseek-v4.1-flash"],
      ["codestral", "mistral-large-4"],
      ["claude-sonnet-5-5", "claude-opus-5-5"],
      ["skip", "claude-opus-5-5"],
      ["other", "Custom model 1"],
      ["Custom model 1", "Custom model 2"],
    ];
    for (const [guess, actual] of pairs) {
      expect(wrapped.gradeModelGuess(guess, actual, MODEL_CATALOG)).toBe(gradeModelGuess(guess, actual));
    }
    // Exhaustive parity over every catalog entry across dated, effort, preview, label, and spelling variants.
    const mismatches: string[] = [];
    for (const entry of MODEL_CATALOG) {
      const variants = [
        entry.id,
        entry.label,
        `${entry.id}-high`,
        `${entry.id}-20260901`,
        `${entry.id}-preview`,
        entry.id.replace(/(\d)\.(\d)/g, "$1-$2"),
      ];
      for (const variant of variants) {
        const expected = gradeModelGuess(entry.id, variant);
        const browserGrade = wrapped.gradeModelGuess(entry.id, variant, MODEL_CATALOG);
        if (browserGrade !== expected) {
          mismatches.push(`${entry.id} vs ${variant}: server=${expected} browser=${browserGrade}`);
        }
        const revExpected = gradeModelGuess(variant, entry.id);
        const revBrowser = wrapped.gradeModelGuess(variant, entry.id, MODEL_CATALOG);
        if (revBrowser !== revExpected) {
          mismatches.push(`${variant} vs ${entry.id}: server=${revExpected} browser=${revBrowser}`);
        }
      }
    }
    expect(mismatches).toEqual([]);
    const found = wrapped.searchModelCatalog("opus 4-6", MODEL_CATALOG, MODEL_QUICK_PICKS, 5);
    expect(found[0]?.id).toBe("claude-opus-4-6");
  });
});

describe("MODEL_CATALOG snapshot", () => {
  it("is normalized, deduplicated, and includes all tracked pricing and known unpriced models", () => {
    const ids = new Set<string>();
    const families = new Set<string>(MODEL_FAMILIES);
    for (const entry of MODEL_CATALOG) {
      expect(entry.id.length).toBeGreaterThan(0);
      expect(entry.label.length).toBeGreaterThan(0);
      expect(entry.provider.length).toBeGreaterThan(0);
      expect(families.has(entry.family)).toBe(true);
      expect(entry.family).toBe(modelFamily(entry.id));
      expect(displayModelName(entry.id)).toBe(entry.id);
      expect(ids.has(entry.id)).toBe(false);
      ids.add(entry.id);
    }

    for (const pricedId of Object.keys(DEFAULT_PRICING_SNAPSHOT.models)) {
      expect(ids.has(pricedId)).toBe(true);
    }
    expect(ids.has("composer-2.5")).toBe(true);

    expect(MODEL_QUICK_PICKS.length).toBeGreaterThanOrEqual(6);
    for (const chip of MODEL_QUICK_PICKS) {
      expect(ids.has(chip.id)).toBe(true);
    }
  });
});

describe("quizQuestions", () => {
  it("drops a question the history cannot answer", () => {
    expect(quizQuestions(report({ peakActivityHour: null })).map((q) => q.id)).toEqual(["model", "agent"]);
    expect(quizQuestions(report({ topModel: null })).map((q) => q.id)).toEqual(["time", "agent"]);
    expect(quizQuestions(report({ providers: [provider("claude", 100)] })).map((q) => q.id)).toEqual([
      "time",
      "model",
    ]);
    expect(quizQuestions(report({ providers: [provider("claude", 100), provider("codex", 0)] })).map((q) => q.id)).toEqual([
      "time",
      "model",
    ]);

    expect(quizQuestions(report({
      peakActivityHour: null,
      topModel: null,
      providers: [provider("claude", 10)],
    }))).toEqual([]);
  });

  it("uses the busiest hour, the top model name, and the leading agent's label", () => {
    const questions = quizQuestions(report({ peakActivityHour: 4, topModel: { model: "Custom model 2", share: 0.4 } }));
    const time = questions.find((q) => q.id === "time");
    const model = questions.find((q) => q.id === "model");
    const agent = questions.find((q) => q.id === "agent");
    expect(time).toMatchObject({ answer: "night", detail: "04:00" });
    expect(model).toMatchObject({
      answer: "other",
      answerModel: "Custom model 2",
      detail: "Custom model 2, 40% of your output",
    });
    expect(agent).toMatchObject({ answer: "claude", detail: "62% of your output" });

    const studioQuiz = buildStudioQuiz(report(), { time: "night", model: "claude-opus-4-5", agent: "claude" });
    expect(studioQuiz.questions.find((q) => q.id === "model")?.answerModel).toBe("claude-opus-4-5");
    expect(studioQuiz.guess?.model).toBe("opus");
    expect(studioQuiz.modelGuess).toEqual({ raw: "claude-opus-4-5", grade: "exact" });

    // Non-legacy top models must stay answerable within MODEL_FAMILY_CHOICES until #35 replaces the UI.
    const deepseekQuiz = buildStudioQuiz(
      report({ topModel: { model: "deepseek-v4.1-flash", share: 0.7 } }),
      { time: "night", model: "kimi-k3.1-pro", agent: "claude" },
    );
    const deepseekModelQ = deepseekQuiz.questions.find((q) => q.id === "model");
    expect(deepseekModelQ?.answer).toBe("other");
    expect(deepseekModelQ?.choices.some((c) => c.id === deepseekModelQ.answer)).toBe(true);
    expect(deepseekQuiz.modelGuess).toEqual({ raw: "kimi-k3.1-pro", grade: "miss" });
    // Two different non-legacy models must not both collapse to "other" and falsely grade right.
    expect(deepseekQuiz.guess?.model).not.toBe("other");

    expect(agent?.choices.map((choice) => choice.label)).toContain("Claude Code");
    expect(agent?.choices.map((choice) => choice.id)).toEqual([
      "claude",
      "codex",
      "opencode",
      "antigravity",
      "pi",
      "grok-build",
      "grok-bot",
      "copilot",
      "droid",
      "hermes",
      "cursor",
      "muse",
      "devin",
    ]);
  });
});
