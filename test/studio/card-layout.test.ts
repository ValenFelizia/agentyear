import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { chromium, type Browser } from "playwright-core";
import { afterAll, describe, expect, it } from "vitest";
import { aggregateRecap } from "../../src/domain/aggregate.js";
import type { Note, NoteId, PersonaId, ProviderId, NormalizedSessionRecord, RecapReport } from "../../src/domain/types.js";
import { startStudioServer } from "../../src/studio/server.js";

const builtTemplate = new URL("../../dist/studio/template.html", import.meta.url);
const builtAggregate = new URL("../../dist/domain/aggregate.js", import.meta.url);
const demoHistoryModule = new URL("../fixtures/demo-history.mjs", import.meta.url);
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

// Every agent's history is partial, so the full coverage text is as long as it gets.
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

function pitCrewReport(): RecapReport {
  const sessions: NormalizedSessionRecord[] = [];
  const counts = [0, 3, 7, 15, 28, 62, 118];
  for (let day = 0; day < 365; day += 3) {
    const base = session(day % 6, day, day === 201 ? 30_000_000 : 20_000, 14);
    const calls = counts[sessions.length % counts.length]!;
    const heavy = sessions.length % 4 !== 0 ? Math.max(24, calls) : calls;
    sessions.push({
      ...base,
      behavior: { peakLocalHour: 14, messageCount: 10, toolCalls: heavy > 0 ? { shell: heavy } : {} },
    });
  }
  return recap(6, sessions);
}

function encoreReport(): RecapReport {
  const sessions: NormalizedSessionRecord[] = [];
  const bursts: readonly (readonly [number, number])[] = [[0, 3], [28, 31], [62, 65], [101, 104], [140, 143], [184, 187], [226, 229], [268, 271], [312, 315], [359, 364]];
  for (const [start, end] of bursts) {
    for (let day = start; day <= end; day += 1) {
      sessions.push(session(sessions.length % 6, day, day === 185 ? 30_000_000 : 20_000, 14));
    }
  }
  return recap(6, sessions);
}

function dispatcherReport(): RecapReport {
  const sessions: NormalizedSessionRecord[] = [];
  const children = [0, 1, 2, 3, 4, 6];
  for (let day = 0; day < 365; day += 3) {
    const isCodex = sessions.length % 2 === 0;
    const base = session(isCodex ? 1 : (sessions.length % 5) + 1, day, day === 201 ? 30_000_000 : 20_000, 14);
    sessions.push(
      base.provider === "codex"
        ? { ...base, run: { ancestorIds: [], directChildRunCount: children[sessions.length % children.length]! } }
        : base,
    );
  }
  return recap(6, sessions);
}

interface Rect {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

interface Box extends Rect {
  text: string;
  font: string;
}

const VIEWS = [["persona", "Persona"], ["numbers", "Numbers"], ["api-cost", "API Cost"]] as const;
const FORMATS = ["Horizontal", "Story"] as const;

// Keeps the box of every line of text, and of every solid panel behind text, of the last render.
const RECORD_CARD = `
  globalThis.boxes = [];
  globalThis.panels = [];
  const proto = CanvasRenderingContext2D.prototype;
  const { fillText, fillRect } = proto;
  proto.fillRect = function (x, y, w, h) {
    // Each render starts by painting the whole card.
    if (this.canvas.id === "card" && x === 0 && y === 0 && w === this.canvas.width && h === this.canvas.height) {
      globalThis.boxes = [];
      globalThis.panels = [];
    } else if (this.canvas.id === "card" && this.getTransform().isIdentity && w > 100 && h > 30) {
      globalThis.panels.push({ left: x, right: x + w, top: y, bottom: y + h });
    }
    return fillRect.call(this, x, y, w, h);
  };
  proto.fillText = function (text, x, y, ...rest) {
    // The receipt stamp is drawn rotated; its own layout keeps it clear.
    if (this.canvas.id === "card" && this.getTransform().isIdentity) {
      const m = this.measureText(String(text));
      // From cap height down: a tightly set title may tuck a descender above the next line's
      // ascenders, but never into its capitals.
      const cap = this.measureText("H").actualBoundingBoxAscent;
      globalThis.boxes.push({
        text: String(text), font: this.font,
        left: x - m.actualBoundingBoxLeft, right: x + m.actualBoundingBoxRight,
        top: y - Math.min(cap, m.actualBoundingBoxAscent), bottom: y + m.actualBoundingBoxDescent,
      });
    }
    return fillText.call(this, text, x, y, ...rest);
  };
`;

// Renders every view × format × theme of the report and returns, for each, the box of every
// line of text the last render put on the card canvas, plus the studio's text below the card.
async function renderAll(report: RecapReport): Promise<{ cards: Record<string, Box[]>; context: Record<string, string> }> {
  const studio = await startStudioServer({
    report,
    templateHtml: existsSync(builtTemplate) ? await readFile(builtTemplate, "utf8") : undefined,
  });
  const page = await browser!.newPage();
  try {
    await page.addInitScript({ content: RECORD_CARD });
    await page.goto(studio.url);
    const cards: Record<string, Box[]> = {};
    const context: Record<string, string> = {};
    for (const [view, viewLabel] of VIEWS) {
      await page.getByRole("button", { name: viewLabel, exact: true }).click();
      for (const format of FORMATS) {
        await page.getByRole("button", { name: format, exact: true }).click();
        const themes = await page.$$eval("#theme-picker option", (o) => o.map((x) => x.getAttribute("value") ?? ""));
        for (const theme of themes) {
          if (await page.locator("#theme-picker-field").isVisible()) await page.selectOption("#theme-picker", theme);
          const key = `${view} ${format} ${theme}`;
          cards[key] = await page.evaluate("globalThis.boxes");
          context[key] = (await (await page.$("#card-context"))?.innerText()) ?? "";
        }
      }
    }
    return { cards, context };
  } finally {
    await page.close();
    await studio.close();
  }
}

// Boxes may touch, never cross: a pixel absorbs antialiasing at shared edges.
function overlaps(a: Rect, b: Rect): boolean {
  const e = 1;
  return a.left + e < b.right && b.left + e < a.right && a.top + e < b.bottom && b.top + e < a.bottom;
}

function crossings(boxes: Box[]): string[] {
  const crossing: string[] = [];
  boxes.forEach((a, i) => boxes.slice(i + 1).forEach((b, j) => {
    // Consecutive lines of one wrapped block share a font, and a tight display title may tuck a
    // descender into the next line by a font-dependent pixel or two. Separate elements never may.
    const nextLineOfSameBlock = j === 0 && a.font === b.font && b.top > a.top;
    if (!nextLineOfSameBlock && overlaps(a, b)) crossing.push(`"${a.text}" × "${b.text}"`);
  }));
  return crossing;
}

// Typed by id, so a new persona or note cannot skip the trading card.
const LONG_MODEL = "gemini-3.1-pro-preview-customtools-thinking";
const PERSONAS: Record<PersonaId | "not-drawn-yet", [string, string]> = {
  "daily-builder": ["Daily Builder", "365 active days and 128,456 sessions in 2026."],
  "multi-agent-conductor": ["Multi-Agent Conductor", "You ran 2+ agents on 100% of your active days."],
  "night-owl": ["Night Owl", "100% of your sessions with a known start hour started between 10 pm and 4 am."],
  "early-bird": ["Early Bird", "100% of your sessions with a known start hour started between 5 am and 9 am."],
  "relentless-shipper": ["Relentless Shipper", "A 365-day streak, and 365 active days out of 365."],
  "weekend-warrior": ["Weekend Warrior", "100% of your active days fell on a weekend."],
  marathoner: ["Marathoner", "Median session 11h 52m. One session logged 23h 59m of activity."],
  sprinter: ["Sprinter", "128.4 sessions per active day, with a median of 9m 59s each."],
  "pit-crew": ["Pit Crew", "Your agents logged 20+ tool calls in 100% of sessions with tool counts."],
  "the-dispatcher": ["The Dispatcher", "You sent in two or more subagents in 100% of measured Codex sessions."],
  "the-encore": ["The Encore", "You logged 12 returns after a week or more between active days."],
  loyalist: ["Loyalist", `${LONG_MODEL} wrote 100% of your output.`],
  "not-drawn-yet": ["Persona Added Later", "A persona without an emblem of its own."],
};
const NOTES: Record<NoteId, [number, string]> = {
  "multi-agent-days": [365, "You used 2 or more agents on 365 days. Quite the ensemble."],
  "peak-vs-typical": [1234, "Nov 18, your busiest observed day, ran 1234× a typical one. What happened there?"],
  concentration: [91, "Just 91 days accounted for at least half your dated token usage."],
  "model-loyalty": [100, `100% of your output came from ${LONG_MODEL}. You know what you like.`],
  "model-hopper": [128, "128 models tried, none above 40% of your output. A true sampler."],
  "subscription-roi": [1234, "Google AI Ultra for Business gave you 1234× what it cost, at API prices."],
};

// The demo year with five priced agents, two with partial history: every Numbers insight qualifies.
async function fiveAgentDemo(): Promise<RecapReport> {
  const { createDemoReport } = (await import(demoHistoryModule.href)) as {
    createDemoReport: (options: { claudeHistoryFrom: string; fifthAgent: boolean }) => RecapReport;
  };
  return createDemoReport({ claudeHistoryFrom: "2026-06-15", fifthAgent: true });
}

describe.skipIf(!browser)("cards in Chrome", () => {
  it.each<[string, () => RecapReport | Promise<RecapReport>, string]>([
    ["4-agent Conductor", () => conductorReport(4), "multi-agent-conductor"],
    ["6-agent Conductor", () => conductorReport(6), "multi-agent-conductor"],
    ["6-agent Relentless Shipper with a note", shipperReport, "relentless-shipper"],
    ["6-agent Night Owl with a note", nightOwlReport, "night-owl"],
    ["6-agent Pit Crew with a note", pitCrewReport, "pit-crew"],
    ["6-agent The Encore with a note", encoreReport, "the-encore"],
    ["6-agent The Dispatcher with a note", dispatcherReport, "the-dispatcher"],
    ...(existsSync(builtAggregate) ? [["5-agent demo year", fiveAgentDemo, "multi-agent-conductor"] as [string, () => Promise<RecapReport>, string]] : []),
  ])("draws a %s with partial history on every view, format and theme without overlapping text", async (_, makeReport, persona) => {
    const report = await makeReport();
    expect(report.persona.id).toBe(persona);
    const { cards, context } = await renderAll(report);
    expect(Object.keys(cards)).toHaveLength(12);
    for (const [key, boxes] of Object.entries(cards)) {
      const texts = boxes.map((b) => b.text);
      expect(texts.join(" "), key).toMatch(/npx agentyear/);
      // At most one small line of context; the full coverage and the API notes sit below the card.
      expect(texts.filter((t) => t.startsWith("* ")), key).toHaveLength(1);
      for (const t of texts) {
        expect(t, key).not.toMatch(/^Coverage:|Logs are incomplete|Leaves out|estimates at public API list prices/);
      }
      expect(context[key], key).toMatch(/^Coverage: .*Claude Code .*\(partial\)/);
      if (key.startsWith("api-cost")) expect(context[key], key).toContain("Both amounts are estimates at public API list prices.");
      const width = key.includes("Story") ? 1080 : 1200;
      const height = key.includes("Story") ? 1920 : 675;
      for (const b of boxes) {
        expect(b.left >= 0 && b.right <= width && b.top >= 0 && b.bottom <= height, `${key}: "${b.text}" inside the card`).toBe(true);
      }
      expect(crossings(boxes), key).toEqual([]);
    }
  });

  it("fits every persona with every note, and with none, on both trading card formats", async () => {
    const base = conductorReport(6);
    const studio = await startStudioServer({
      report: base,
      templateHtml: existsSync(builtTemplate) ? await readFile(builtTemplate, "utf8") : undefined,
    });
    const page = await browser!.newPage();
    try {
      await page.addInitScript({ content: RECORD_CARD });
      await page.goto(studio.url);
      await page.waitForFunction("document.getElementById('card').dataset.view");
      for (const [id, [title, line]] of Object.entries(PERSONAS)) {
        for (const noteId of [...(Object.keys(NOTES) as NoteId[]), null]) {
          const notes: Note[] = noteId === null ? [] : [{ id: noteId, value: NOTES[noteId][0], line: NOTES[noteId][1], strength: 1 }];
          const report = {
            ...base, notes, sessionCount: 128_456, activeDays: 365, longestStreakDays: 365,
            totals: { ...base.totals, outputTokens: 123.45e9 }, topModel: { ...base.topModel, model: LONG_MODEL },
          };
          const persona = { ...base.persona, id, title, line };
          for (const format of ["horizontal", "story"]) {
            const key = `${id} ${noteId} ${format}`;
            const { boxes, panels } = await page.evaluate<{ boxes: Box[]; panels: Rect[] }>(`(() => {
              const card = CardRenderer.buildCard(${JSON.stringify(report)}, ${JSON.stringify(persona)}, false, "${format}", { right: 2, total: 3 });
              CardRenderer.renderCard(document.getElementById("card"), card, "persona", "${format}", "trading-card");
              return { boxes, panels };
            })()`);
            const texts = boxes.map((b) => b.text);
            expect(texts, key).toContain("Guessed 2 of 3");
            expect(texts.join(" "), key).toContain(line);
            expect(texts.includes("Special ability"), key).toBe(noteId !== null);
            if (noteId !== null) expect(texts.join(" "), key).toContain(NOTES[noteId][1]);
            // A note without a name of its own falls back to this one.
            expect(texts, key).not.toContain("FIELD NOTE");
            expect(texts.filter((t) => t.endsWith("…")), `${key}: clipped`).toEqual([]);
            expect(crossings(boxes), key).toEqual([]);
            const [stock, ...bands] = panels;
            for (const b of boxes) {
              const inside = (p: Rect) => b.left >= p.left && b.right <= p.right && b.top >= p.top && b.bottom <= p.bottom;
              expect(inside(stock!), `${key}: "${b.text}" inside the card`).toBe(true);
              expect(bands.every((p) => inside(p) || !overlaps(b, p)), `${key}: "${b.text}" clear of the band's edge`).toBe(true);
            }
          }
        }
      }
    } finally {
      await page.close();
      await studio.close();
    }
  });
});
