import { describe, expect, it } from "vitest";
import { aggregateRecap } from "../../src/domain/aggregate.js";
import { fewestDaysForHalf, selectNote } from "../../src/domain/notes.js";
import { EMPTY_TOKENS } from "../../src/domain/tokens.js";
import type { NormalizedSessionRecord, NormalizedTokens, Note } from "../../src/domain/types.js";

describe("fewestDaysForHalf", () => {
  it("takes the busiest days first and stops once they reach half", () => {
    expect(fewestDaysForHalf([1, 0, 50, 10, 0, 39])).toEqual({ days: 1, activeDays: 4 });
    expect(fewestDaysForHalf([30, 0, 30, 30, 10])).toEqual({ days: 2, activeDays: 4 });
  });

  it("counts exactly half as covered, and needs every day when usage is flat", () => {
    expect(fewestDaysForHalf([5, 5])).toEqual({ days: 1, activeDays: 2 });
    expect(fewestDaysForHalf([4, 4, 4])).toEqual({ days: 2, activeDays: 3 });
  });

  it("has no answer without positive usage", () => {
    expect(fewestDaysForHalf([])).toBeNull();
    expect(fewestDaysForHalf([0, 0, -3])).toBeNull();
  });
});

describe("selectNote", () => {
  const multiAgent: Note = { id: "multi-agent-days", line: "", value: 40, strength: 0.9, restates: "multi-agent-conductor" };
  const loyalty: Note = { id: "model-loyalty", line: "", value: 92, strength: 0.6, restates: "loyalist" };
  const peak: Note = { id: "peak-vs-typical", line: "", value: 4, strength: 0.3 };
  const notes = [multiAgent, loyalty, peak];

  it("picks the strongest note when it adds a fact beyond the persona", () => {
    expect(selectNote(notes, "night-owl")).toBe(multiAgent);
    expect(selectNote(notes, "loyalist")).toBe(multiAgent);
  });

  it("skips a note that restates the persona's own fact", () => {
    expect(selectNote(notes, "multi-agent-conductor")).toBe(loyalty);
    expect(selectNote([loyalty, peak], "loyalist")).toBe(peak);
  });

  it("selects nothing when every note restates the persona", () => {
    expect(selectNote([loyalty], "loyalist")).toBeNull();
    expect(selectNote([], "daily-builder")).toBeNull();
  });
});

function session(sessionId: string, models: Readonly<Record<string, number>>): NormalizedSessionRecord {
  const entries = Object.entries(models);
  const totals = entries.reduce(
    (sum, [, outputTokens]) => ({ ...sum, outputTokens: sum.outputTokens + outputTokens }),
    { ...EMPTY_TOKENS },
  );
  const modelTokens: Record<string, NormalizedTokens> = {};
  for (const [model, outputTokens] of entries) modelTokens[model] = { ...EMPTY_TOKENS, outputTokens };
  return {
    schemaVersion: 1,
    hostId: "host-1",
    hostTimeZone: "UTC",
    provider: "opencode",
    source: "opencode",
    sessionId,
    workspaceHash: "abc",
    startedAtUtc: "2026-06-15T12:00:00.000Z",
    endedAtUtc: "2026-06-15T12:30:00.000Z",
    localDay: "2026-06-15",
    primaryModel: entries[0]?.[0] ?? "unknown",
    models: modelTokens,
    totals,
    tokenDefinitionApplied: "anthropic-split",
    costUsd: 1,
    cacheSavingsUsd: 0,
    pricingVersion: "test",
    behavior: null,
  };
}

describe("model notes", () => {
  it("does not call three effort levels three models", () => {
    const report = aggregateRecap({
      year: 2026,
      hostTimeZone: "UTC",
      sessions: [
        session("a", {
          "grok-4.7-high": 200,
          "grok-4.7-medium": 200,
          "grok-4.7-xhigh": 200,
          "gpt-6.1-sol": 200,
          "gpt-6.2-sol": 200,
        }),
      ],
    });

    expect(report.models).toHaveLength(3);
    expect(report.notes.find((note) => note.id === "model-hopper")).toBeUndefined();
  });

  it("still withholds the sampler note when unnamed output could hide a model", () => {
    const report = aggregateRecap({
      year: 2026,
      hostTimeZone: "UTC",
      sessions: [
        session("named", {
          "gpt-6.1-sol": 80,
          "gpt-6.2-sol": 80,
          "gemini-3.5-flash": 80,
          "gemini-3.5-flash-lite": 80,
          "claude-opus-5-5": 80,
        }),
        session("unnamed", { unknown: 600, default: 0 }),
      ],
    });

    expect(report.models.map((model) => model.model)).not.toContain("unknown");
    expect(report.models.map((model) => model.model)).not.toContain("default");
    expect(report.models.reduce((sum, model) => sum + model.share, 0)).toBeCloseTo(0.4);
    expect(report.notes.find((note) => note.id === "model-hopper")).toBeUndefined();
  });

  it("counts folded variants toward loyalty", () => {
    const report = aggregateRecap({
      year: 2026,
      hostTimeZone: "UTC",
      sessions: [session("loyal", { "grok-4.7-high": 500, "grok-4.7-xhigh": 400, "gpt-6.2-sol": 100 })],
    });

    expect(report.notes.find((note) => note.id === "model-loyalty")).toMatchObject({
      line: "90% of your output came from grok-4.7. You know what you like.",
    });
  });
});
