import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { chromium, type Browser } from "playwright-core";
import { afterAll, describe, expect, it } from "vitest";
import { aggregateRecap } from "../../src/domain/aggregate.js";
import type { NormalizedSessionRecord, PeriodTokens, ProviderId, RecapReport } from "../../src/domain/types.js";
import { startStudioServer } from "../../src/studio/server.js";

const builtTemplate = new URL("../../dist/studio/template.html", import.meta.url);
const browser: Browser | null = await chromium
  .launch({ channel: "chrome", headless: true })
  .catch(() => null);
afterAll(() => browser?.close());

const MUTED = "#9a978f";

function session(provider: ProviderId, day: number, outputTokens: number): NormalizedSessionRecord {
  const localDay = new Date(Date.UTC(2026, 0, 1) + day * 86_400_000).toISOString().slice(0, 10);
  const totals = { uncachedInputTokens: 30_000, cachedInputTokens: 900_000, cacheCreationTokens: 0, outputTokens, reasoningTokens: 0 };
  return {
    schemaVersion: 1,
    hostId: "host",
    hostTimeZone: "UTC",
    provider,
    source: provider,
    sessionId: `${provider}-${day}`,
    workspaceHash: null,
    startedAtUtc: `${localDay}T10:00:00.000Z`,
    endedAtUtc: `${localDay}T10:30:00.000Z`,
    activeDurationMs: 1_800_000,
    localDay,
    dailyTokens: { [localDay]: 930_000 + outputTokens },
    primaryModel: "model",
    models: { model: totals },
    totals,
    tokenDefinitionApplied: "anthropic-split",
    costUsd: 1,
    cacheSavingsUsd: 1,
    pricingVersion: "test",
    behavior: null,
  };
}

// Codex works all year; Claude Code's history starts in March. The single busiest day (Jul 20)
// sits in a quieter week and month than Nov 2–8, a run of merely busy days.
function report(): RecapReport {
  const sessions: NormalizedSessionRecord[] = [];
  for (let day = 0; day < 365; day += 2) sessions.push(session("codex", day, 20_000));
  for (let day = 60; day < 365; day += 3) sessions.push(session("claude", day, 20_000));
  sessions.push(session("claude", 200, 30_000_000));
  for (let day = 305; day <= 311; day += 1) sessions.push(session("claude", day, 8_000_000));
  return aggregateRecap({
    year: 2026,
    hostTimeZone: "UTC",
    generatedAtUtc: "2026-12-31T23:59:59Z",
    sessions,
    coverage: [
      { provider: "codex", sources: ["codex"], sessionCount: 0, earliestDay: null, latestDay: null, partial: false, partialReason: null },
      { provider: "claude", sources: ["claude"], sessionCount: 0, earliestDay: "2026-03-02", latestDay: null, partial: true, partialReason: "Older transcripts were pruned" },
    ],
  });
}

interface Shape { x: number; y: number; w: number; h: number; op: "fill" | "stroke"; style: string }

describe.skipIf(!browser)("Numbers period chart in Chrome", () => {
  it("accents the period holding the busiest day and draws no outline for missing history", async () => {
    const recap = report();
    const peakDay = recap.dailyPeak!.localDay;
    expect(peakDay).toBe("2026-07-20");
    const studio = await startStudioServer({
      report: recap,
      templateHtml: existsSync(builtTemplate) ? await readFile(builtTemplate, "utf8") : undefined,
      skipQuiz: true,
    });
    const page = await browser!.newPage();
    try {
      await page.addInitScript({
        content: `
          globalThis.shapes = [];
          let pending = [];
          const proto = CanvasRenderingContext2D.prototype;
          const { fillRect, roundRect, beginPath, fill, stroke } = proto;
          proto.fillRect = function (x, y, w, h) {
            if (this.canvas.id === "card" && x === 0 && y === 0 && w === this.canvas.width && h === this.canvas.height) globalThis.shapes = [];
            return fillRect.call(this, x, y, w, h);
          };
          proto.beginPath = function () { pending = []; return beginPath.call(this); };
          proto.roundRect = function (x, y, w, h, ...rest) {
            if (this.canvas.id === "card") pending.push({ x, y, w, h });
            return roundRect.call(this, x, y, w, h, ...rest);
          };
          proto.fill = function (...args) {
            const style = String(this.fillStyle);
            pending.forEach((r) => globalThis.shapes.push({ ...r, op: "fill", style }));
            return fill.apply(this, args);
          };
          proto.stroke = function (...args) {
            const style = String(this.strokeStyle);
            pending.forEach((r) => globalThis.shapes.push({ ...r, op: "stroke", style }));
            return stroke.apply(this, args);
          };
        `,
      });
      await page.goto(studio.url);
      await page.getByRole("button", { name: "Numbers", exact: true }).click();
      for (const [periodLabel, periods] of [["Weekly", recap.byWeek], ["Monthly", recap.byMonth]] as [string, readonly PeriodTokens[]][]) {
        const expected = periods.findIndex((p) => p.startDay <= peakDay && peakDay <= p.endDay);
        const tallest = periods.reduce((best, p, i) => (p.totalTokens > periods[best]!.totalTokens ? i : best), 0);
        expect(expected, periodLabel).not.toBe(tallest);
        expect(periods.some((p) => (p.partialProviders?.length ?? 0) > 0), periodLabel).toBe(true);
        for (const format of ["Horizontal", "Story"]) {
          await page.getByRole("button", { name: format, exact: true }).click();
          await page.getByRole("button", { name: periodLabel, exact: true }).click();
          const shapes: Shape[] = await page.evaluate("globalThis.shapes");
          const key = `${format} ${periodLabel}`;
          // A full-height outline once stood in for each period without full history.
          expect(shapes.filter((s) => s.op === "stroke" && s.h > 20), key).toEqual([]);
          if (format !== "Story") continue;
          const muted = shapes.filter((s) => s.op === "fill" && s.style === MUTED);
          const bw = muted[0]!.w;
          const bottom = muted[0]!.y + muted[0]!.h;
          const bars = shapes
            .filter((s) => s.op === "fill" && Math.abs(s.w - bw) < 0.01 && Math.abs(s.y + s.h - bottom) < 0.01)
            .sort((a, b) => a.x - b.x);
          expect(bars, key).toHaveLength(periods.length);
          const accented = bars.flatMap((s, i) => (s.style === MUTED ? [] : [i]));
          expect(accented, key).toEqual([expected]);
        }
      }
    } finally {
      await page.close();
      await studio.close();
    }
  });
});
