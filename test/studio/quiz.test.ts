import { chromium, type Browser } from "playwright-core";
import { afterAll, describe, expect, it } from "vitest";
import type { RecapReport } from "../../src/domain/types.js";
import { startStudioServer } from "../../src/studio/server.js";

const demoHistoryModule = new URL("../fixtures/demo-history.mjs", import.meta.url);
const browser: Browser | null = await chromium
  .launch({ channel: "chrome", headless: true })
  .catch(() => null);
afterAll(() => browser?.close());

describe.skipIf(browser === null)("studio quiz browser flow", () => {
  it("asks, reveals and scores the answers, opens a --guess on its results, and Skip shows the card", async () => {
    const { createDemoReport } = (await import(demoHistoryModule.href)) as {
      createDemoReport: () => RecapReport;
    };
    const report = createDemoReport();
    const studio = await startStudioServer({ report, guess: null });
    const guessed = await startStudioServer({ report, guess: { time: "skip", model: "opus", agent: "codex" } });
    const page = await browser!.newPage({ viewport: { width: 1280, height: 800 } });
    const visible = async (selector: string): Promise<boolean> => page.locator(selector).isVisible();
    try {
      await page.goto(studio.url);
      await page.locator("#quiz-dialog[open]").waitFor();
      expect(await visible("#quiz-dialog")).toBe(true);
      // A see-through backdrop would show the answers on the card behind the questions.
      expect(await page.evaluate('getComputedStyle(document.getElementById("quiz-dialog"), "::backdrop").backgroundColor')).toMatch(/^rgb\(/);
      // A double-click answers one question, not also the one that appears under the pointer.
      await page.getByRole("button", { name: "Morning" }).dblclick();
      expect(await page.locator("#quiz-kicker").textContent()).toBe("Question 2 of 3");
      await page.getByRole("button", { name: "Opus" }).click();
      await page.getByRole("button", { name: "Codex" }).click();

      expect(await page.locator("#quiz-guess").textContent()).toBe("You said Morning");
      expect(await page.locator("#quiz-heading").textContent()).toBe("Night");
      expect(await page.locator("#quiz-detail").textContent()).toBe("22:00");
      expect(await page.locator("#quiz-verdict").textContent()).toBe("Not this time");

      await page.getByRole("button", { name: "Next" }).click();
      expect(await page.locator("#quiz-guess").textContent()).toBe("You said Opus");
      expect(await page.locator("#quiz-heading").textContent()).toBe("Opus");
      expect(await page.locator("#quiz-verdict").textContent()).toBe("You got it");

      await page.getByRole("button", { name: "Next" }).click();
      expect(await page.locator("#quiz-guess").textContent()).toBe("You said Codex");
      expect(await page.locator("#quiz-heading").textContent()).toBe("Claude Code");
      expect(await page.locator("#quiz-verdict").textContent()).toBe("Not this time");

      await page.getByRole("button", { name: "Next" }).click();
      expect(await page.locator("#quiz-heading").textContent()).toBe("1 of 3");
      expect(await visible("#quiz-next")).toBe(true);
      await page.getByRole("button", { name: "See the card" }).click();
      expect(await visible("#quiz-dialog")).toBe(false);

      await page.goto(guessed.url);
      await page.locator("#quiz-dialog[open]").waitFor();
      expect(await page.locator("#quiz-kicker").textContent()).toBe("Result 1 of 2");
      expect(await page.locator("#quiz-guess").textContent()).toBe("You said Opus");
      const recapPayload = (await page.evaluate("fetch('/api/recap.json').then(r => r.json())")) as {
        studioQuiz: {
          catalog: { id: string }[];
          quickPicks: { id: string }[];
          questions: { id: string; answer: string; answerModel?: string }[];
        };
      };
      expect(recapPayload.studioQuiz.catalog.length).toBeGreaterThanOrEqual(150);
      expect(recapPayload.studioQuiz.quickPicks.length).toBeGreaterThanOrEqual(6);
      expect(recapPayload.studioQuiz.questions.find((q) => q.id === "model")?.answerModel).toBeTruthy();
      await page.getByRole("button", { name: "Skip" }).click();
      expect(await visible("#quiz-dialog")).toBe(false);
      expect(await visible("#card")).toBe(true);
      expect(await page.getByRole("button", { name: "Download PNG" }).isEnabled()).toBe(true);
    } finally {
      await page.close();
      await studio.close();
      await guessed.close();
    }
  });
});
