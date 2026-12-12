import { describe, expect, it } from "vitest";
import {
  gradeQuiz,
  modelFamily,
  parseGuess,
  quizQuestions,
  timeOfDay,
  type QuizReport,
} from "../../src/domain/quiz.js";
import type { ProviderId } from "../../src/domain/types.js";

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
    expect(parseGuess(" Night , Opus , Claude ")).toEqual({ time: "night", model: "opus", agent: "claude" });
    expect(parseGuess("skip,SKIP,grok-build")).toEqual({ time: "skip", model: "skip", agent: "grok-build" });
  });

  it("names the bad part and lists the valid choices", () => {
    expect(() => parseGuess("night,nope,claude")).toThrow(
      'Invalid --guess model "nope": expected one of opus, sonnet, haiku, fable, gpt, gemini, grok, other, skip.',
    );
    expect(() => parseGuess("dawn,opus,claude")).toThrow(
      'Invalid --guess time "dawn": expected one of morning, afternoon, evening, night, skip.',
    );
    expect(() => parseGuess("night,opus,cursor")).toThrow(
      'Invalid --guess agent "cursor": expected one of claude, codex, opencode, antigravity, grok-build, grok-bot, skip.',
    );
    expect(() => parseGuess("night,opus")).toThrow(
      /Invalid --guess "night,opus": expected three comma-separated values \(time, model, agent\)\.[\s\S]*morning, afternoon, evening, night, skip[\s\S]*opus, sonnet, haiku, fable, gpt, gemini, grok, other, skip[\s\S]*claude, codex, opencode, antigravity, grok-build, grok-bot, skip/,
    );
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

  it("maps model families, counts codex-* as gpt, and sends everything else to other", () => {
    expect(modelFamily("claude-opus-4.5")).toBe("opus");
    expect(modelFamily("claude-3-5-sonnet")).toBe("sonnet");
    expect(modelFamily("claude-haiku-4-5")).toBe("haiku");
    expect(modelFamily("claude-fable-5")).toBe("fable");
    expect(modelFamily("gpt-5.1-codex")).toBe("gpt");
    expect(modelFamily("codex-mini")).toBe("gpt");
    expect(modelFamily("gemini-2.5-pro")).toBe("gemini");
    expect(modelFamily("grok-4")).toBe("grok");
    expect(modelFamily("Custom model 1")).toBe("other");
    expect(modelFamily("deepseek-v4.1-flash")).toBe("other");
  });
});

describe("gradeQuiz", () => {
  it("scores only questions that were both answered and answerable", () => {
    const full = report();
    expect(gradeQuiz(full, parseGuess("night,opus,claude"))).toEqual({ right: 3, total: 3 });
    expect(gradeQuiz(full, parseGuess("morning,gpt,codex"))).toEqual({ right: 0, total: 3 });
    expect(gradeQuiz(full, parseGuess("night,skip,codex"))).toEqual({ right: 1, total: 2 });
    expect(gradeQuiz(full, parseGuess("skip,skip,skip"))).toBeNull();
  });

  it("drops a question the history cannot answer and does not score a guess for it", () => {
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

    const droppedTime = report({ peakActivityHour: null });
    expect(gradeQuiz(droppedTime, parseGuess("morning,opus,claude"))).toEqual({ right: 2, total: 2 });
    expect(quizQuestions(report({
      peakActivityHour: null,
      topModel: null,
      providers: [provider("claude", 10)],
    }))).toEqual([]);
    expect(gradeQuiz(report({
      peakActivityHour: null,
      topModel: null,
      providers: [provider("claude", 10)],
    }), parseGuess("night,opus,claude"))).toBeNull();
  });

  it("uses the busiest hour, the top model name, and the leading agent's label", () => {
    const questions = quizQuestions(report({ peakActivityHour: 4, topModel: { model: "Custom model 2", share: 0.4 } }));
    const time = questions.find((q) => q.id === "time");
    const model = questions.find((q) => q.id === "model");
    const agent = questions.find((q) => q.id === "agent");
    expect(time).toMatchObject({ answer: "night", detail: "04:00" });
    expect(model).toMatchObject({ answer: "other", detail: "Custom model 2" });
    expect(agent).toMatchObject({ answer: "claude", detail: "62% of your output" });
    expect(agent?.choices.map((choice) => choice.label)).toContain("Claude Code");
    expect(agent?.choices.map((choice) => choice.id)).toEqual([
      "claude",
      "codex",
      "opencode",
      "antigravity",
      "grok-build",
      "grok-bot",
    ]);
  });
});
