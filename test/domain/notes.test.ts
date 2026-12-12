import { describe, expect, it } from "vitest";
import { fewestDaysForHalf, selectNote } from "../../src/domain/notes.js";
import type { Note } from "../../src/domain/types.js";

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
