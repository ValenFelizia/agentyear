import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { chromium, type Browser } from "playwright-core";
import { afterAll, describe, expect, it } from "vitest";
import { aggregateRecap } from "../../src/domain/aggregate.js";
import type { ProviderId, NormalizedSessionRecord, RecapReport } from "../../src/domain/types.js";
import { startStudioServer } from "../../src/studio/server.js";

const builtTemplate = new URL("../../dist/studio/template.html", import.meta.url);
const browser: Browser | null = await chromium
  .launch({ channel: "chrome", headless: true })
  .catch(() => null);
afterAll(() => browser?.close());

const AGENTS: [ProviderId, string][] = [
  ["claude", "claude-opus-5-5"],
  ["codex", "gpt-6.2-sol"],
  ["antigravity", "gemini-4-neon"],
  ["opencode", "deepseek-v4.1-flash"],
  ["grok-build", "grok-build-1"],
  ["grok-bot", "grok-bot-1"],
];

// Every agent works every active day, so the persona is Multi-Agent Conductor, and every agent's
// history is partial, so the coverage footer wraps to several lines.
function conductorReport(agentCount: number): RecapReport {
  const sessions: NormalizedSessionRecord[] = [];
  for (let day = 0; day < 365; day += 2) {
    const localDay = new Date(Date.UTC(2026, 0, 1) + day * 86_400_000).toISOString().slice(0, 10);
    AGENTS.slice(0, agentCount).forEach(([provider, model], i) => {
      const totals = {
        uncachedInputTokens: 30_000,
        cachedInputTokens: 900_000,
        cacheCreationTokens: 0,
        outputTokens: 20_000 + i * 1_000,
        reasoningTokens: 0,
      };
      sessions.push({
        schemaVersion: 1,
        hostId: "host",
        hostTimeZone: "UTC",
        provider,
        source: provider,
        sessionId: `${provider}-${day}`,
        workspaceHash: null,
        startedAtUtc: `${localDay}T1${i}:00:00.000Z`,
        endedAtUtc: `${localDay}T1${i}:30:00.000Z`,
        activeDurationMs: 1_800_000,
        localDay,
        primaryModel: model,
        models: { [model]: totals },
        totals,
        tokenDefinitionApplied: "anthropic-split",
        costUsd: 1,
        cacheSavingsUsd: 1,
        pricingVersion: "test",
        behavior: null,
      });
    });
  }
  return aggregateRecap({
    year: 2026,
    hostTimeZone: "UTC",
    generatedAtUtc: "2026-12-31T23:59:59Z",
    sessions,
    coverage: AGENTS.slice(0, agentCount).map(([provider]) => ({
      provider,
      sources: [provider],
      sessionCount: 0,
      earliestDay: null,
      latestDay: null,
      partial: true,
      partialReason: "Older transcripts were pruned",
    })),
  });
}

describe.skipIf(!browser)("Story persona card in Chrome", () => {
  it.each([4, 6])("keeps every line of a %i-agent Conductor above the coverage footer", async (agentCount) => {
    const report = conductorReport(agentCount);
    expect(report.persona.id).toBe("multi-agent-conductor");
    const studio = await startStudioServer({
      report,
      templateHtml: existsSync(builtTemplate) ? await readFile(builtTemplate, "utf8") : undefined,
    });
    const page = await browser!.newPage();
    try {
      // Records every text box and 1px rule the 1080x1920 Story canvas draws, in draw order.
      await page.addInitScript({
        content: `
          globalThis.draws = [];
          const proto = CanvasRenderingContext2D.prototype;
          const { fillText, fillRect } = proto;
          proto.fillText = function (text, x, y, ...rest) {
            if (this.canvas.height === 1920) {
              const m = this.measureText(String(text));
              globalThis.draws.push({ text: String(text), bottom: y + m.actualBoundingBoxDescent });
            }
            return fillText.call(this, text, x, y, ...rest);
          };
          proto.fillRect = function (x, y, width, height) {
            if (this.canvas.height === 1920 && height === 1) globalThis.draws.push({ ruleY: y });
            return fillRect.call(this, x, y, width, height);
          };
        `,
      });
      await page.goto(studio.url);
      for (const theme of ["poster", "boring-v0"]) {
        await page.getByLabel("Theme").selectOption(theme);
        await page.getByRole("button", { name: "Horizontal" }).click();
        await page.evaluate("globalThis.draws = []");
        await page.getByRole("button", { name: "Story" }).click();
        const draws: { text?: string; bottom?: number; ruleY?: number }[] = await page.evaluate("globalThis.draws");
        // drawStory draws the footer first: its rule, the coverage lines, then the command.
        const coverageAt = draws.findIndex((d) => d.text?.startsWith("Coverage:"));
        const footerEnd = draws.findIndex((d) => d.text === "npx agentyear");
        const ruleY = draws[coverageAt - 1]!.ruleY!;
        expect(footerEnd - coverageAt, `${theme} coverage lines`).toBeGreaterThanOrEqual(3);
        expect(draws.map((d) => d.text)).toContain("TOP MODELS");
        const crossing = draws.filter((d, i) => i > footerEnd && d.bottom! > ruleY).map((d) => d.text);
        expect(crossing, `${theme} text below the footer rule`).toEqual([]);
      }
    } finally {
      await page.close();
      await studio.close();
    }
  });
});
