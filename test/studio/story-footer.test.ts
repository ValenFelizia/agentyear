import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { chromium, type Browser } from "playwright-core";
import { afterAll, describe, expect, it } from "vitest";
import { aggregateRecap } from "../../src/domain/aggregate.js";
import type { ProviderId, NormalizedSessionRecord, RecapReport } from "../../src/domain/types.js";
import { startStudioServer } from "../../src/studio/server.js";

const builtTemplate = new URL("../../dist/studio/template.html", import.meta.url);
// What main drew for the 3-agent Conductor, a Story that already fit: [text, font, x, y] or ["rule", y].
const mainDraws = new URL("../fixtures/studio/story-conductor-3-main.json", import.meta.url);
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
const THEMES = ["poster", "boring-v0"];

function session(agent: number, day: number, outputTokens: number, hour = 10 + agent): NormalizedSessionRecord {
  const [provider, model] = AGENTS[agent]!;
  const localDay = new Date(Date.UTC(2026, 0, 1) + day * 86_400_000).toISOString().slice(0, 10);
  const totals = {
    uncachedInputTokens: 30_000,
    cachedInputTokens: 900_000,
    cacheCreationTokens: 0,
    outputTokens,
    reasoningTokens: 0,
  };
  return {
    schemaVersion: 1,
    hostId: "host",
    hostTimeZone: "UTC",
    provider,
    source: provider,
    sessionId: `${provider}-${day}`,
    workspaceHash: null,
    startedAtUtc: `${localDay}T${String(hour).padStart(2, "0")}:00:00.000Z`,
    endedAtUtc: `${localDay}T${String(hour).padStart(2, "0")}:30:00.000Z`,
    activeDurationMs: 1_800_000,
    localDay,
    dailyTokens: { [localDay]: 930_000 + outputTokens },
    primaryModel: model,
    models: { [model]: totals },
    totals,
    tokenDefinitionApplied: "anthropic-split",
    costUsd: 1,
    cacheSavingsUsd: 1,
    pricingVersion: "test",
    behavior: null,
  };
}

// Every agent's history is partial, so the coverage footer wraps to several lines.
function recap(agentCount: number, sessions: NormalizedSessionRecord[]): RecapReport {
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

// Every agent works every active day, so the persona is Multi-Agent Conductor.
function conductorReport(agentCount: number): RecapReport {
  const sessions: NormalizedSessionRecord[] = [];
  for (let day = 0; day < 365; day += 2) {
    for (let i = 0; i < agentCount; i += 1) sessions.push(session(i, day, 20_000 + i * 1_000));
  }
  return recap(agentCount, sessions);
}

// One agent a day, rotating through six, every day of the year, with one day far busier than
// the rest: a Relentless Shipper with a busiest-day note and an Agent mix below its streak grid.
function shipperReport(): RecapReport {
  const sessions: NormalizedSessionRecord[] = [];
  for (let day = 0; day < 365; day += 1) sessions.push(session(day % 6, day, day === 200 ? 30_000_000 : 20_000));
  return recap(6, sessions);
}

// The same rotation every other day, late at night: a Night Owl, whose bar chart is the tallest
// evidence a single-line title carries.
function nightOwlReport(): RecapReport {
  const sessions: NormalizedSessionRecord[] = [];
  for (let day = 0; day < 365; day += 2) sessions.push(session((day / 2) % 6, day, day === 200 ? 30_000_000 : 20_000, 23));
  return recap(6, sessions);
}

interface Draw {
  text?: string;
  font?: string;
  x?: number;
  y?: number;
  top?: number;
  bottom?: number;
  ruleY?: number;
}

// Renders the report's Story card on each theme and returns every text box and 1px rule the
// 1080x1920 canvas draws, in draw order.
async function storyDraws(report: RecapReport): Promise<Record<string, Draw[]>> {
  const studio = await startStudioServer({
    report,
    templateHtml: existsSync(builtTemplate) ? await readFile(builtTemplate, "utf8") : undefined,
  });
  const page = await browser!.newPage();
  try {
    await page.addInitScript({
      content: `
        globalThis.draws = [];
        const proto = CanvasRenderingContext2D.prototype;
        const { fillText, fillRect } = proto;
        proto.fillText = function (text, x, y, ...rest) {
          if (this.canvas.height === 1920) {
            const m = this.measureText(String(text));
            globalThis.draws.push({
              text: String(text), font: this.font, x, y,
              top: y - m.actualBoundingBoxAscent, bottom: y + m.actualBoundingBoxDescent,
            });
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
    const out: Record<string, Draw[]> = {};
    for (const theme of THEMES) {
      await page.getByLabel("Theme").selectOption(theme);
      await page.getByRole("button", { name: "Horizontal" }).click();
      await page.evaluate("globalThis.draws = []");
      await page.getByRole("button", { name: "Story" }).click();
      out[theme] = await page.evaluate("globalThis.draws");
    }
    return out;
  } finally {
    await page.close();
    await studio.close();
  }
}

describe.skipIf(!browser)("Story persona card in Chrome", () => {
  it.each([
    ["4-agent Conductor", () => conductorReport(4), "multi-agent-conductor", "TOP MODELS"],
    ["6-agent Conductor", () => conductorReport(6), "multi-agent-conductor", "TOP MODELS"],
    ["6-agent Relentless Shipper with a note", shipperReport, "relentless-shipper", "AGENT MIX"],
    ["6-agent Night Owl with a note", nightOwlReport, "night-owl", "AGENT MIX"],
  ])("keeps every line of a %s above the coverage footer", async (_, makeReport, persona, sideLabel) => {
    const report = makeReport();
    expect(report.persona.id).toBe(persona);
    const draws = await storyDraws(report);
    for (const theme of THEMES) {
      const d = draws[theme]!;
      // drawStory draws the footer first: its rule, the coverage lines, then the command.
      const coverageAt = d.findIndex((x) => x.text?.startsWith("Coverage:"));
      const footerEnd = d.findIndex((x) => x.text === "npx agentyear");
      const ruleY = d[coverageAt - 1]?.ruleY;
      expect(ruleY, `${theme} footer rule`).toBeTypeOf("number");
      expect(footerEnd - coverageAt, `${theme} coverage lines`).toBeGreaterThanOrEqual(3);
      const footer = d.slice(coverageAt, footerEnd + 1);
      const body = d.slice(footerEnd + 1).filter((x) => x.text !== undefined);
      expect(body.map((x) => x.text)).toContain(sideLabel);
      if (sideLabel === "AGENT MIX") {
        expect(body.map((x) => x.text).join(" ")).toContain(report.notes[0]!.line);
        // A folded Agent mix still accounts for every agent: shown rows plus "+N more".
        const legend = body.slice(body.findIndex((x) => x.text === "AGENT MIX") + 1).map((x) => x.text!);
        const folded = legend.map((t) => /^\+(\d+) more$/.exec(t)).find(Boolean);
        if (folded) expect(legend.filter((t) => t.endsWith("%")).length + Number(folded[1]), `${theme} agents in the mix`).toBe(report.providers.length);
      }
      expect(footer.filter((x) => !(x.top! > ruleY!)).map((x) => x.text), `${theme} footer text above the rule`).toEqual([]);
      expect(body.filter((x) => !(x.bottom! < ruleY!)).map((x) => x.text), `${theme} text below the footer rule`).toEqual([]);
    }
  });

  it("draws a Story that already fit exactly as main did", async () => {
    const expected = JSON.parse(await readFile(mainDraws, "utf8")) as Record<string, unknown[]>;
    const draws = await storyDraws(conductorReport(3));
    for (const theme of THEMES) {
      const actual = draws[theme]!.map((x) => x.text === undefined
        ? ["rule", x.ruleY]
        : [x.text, x.font, Math.round(x.x! * 10) / 10, Math.round(x.y! * 10) / 10]);
      expect(actual, theme).toEqual(expected[theme]);
    }
  });
});
