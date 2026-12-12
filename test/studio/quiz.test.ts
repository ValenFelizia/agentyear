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
  it("reveals and scores a known guess, and Skip opens the card in one click", async () => {
    const { createDemoReport } = (await import(demoHistoryModule.href)) as {
      createDemoReport: () => RecapReport;
    };
    const report = createDemoReport();
    const studio = await startStudioServer({
      report,
      guess: { time: "morning", model: "opus", agent: "codex" },
    });
    const page = await browser!.newPage({ viewport: { width: 1280, height: 800 } });
    const visible = async (selector: string): Promise<boolean> => page.locator(selector).isVisible();
    try {
      await page.goto(studio.url);
      await page.locator("#quiz-dialog[open]").waitFor();
      expect(await visible("#quiz-dialog")).toBe(true);
      // A see-through backdrop would show the answers on the card behind the questions.
      expect(await page.evaluate('getComputedStyle(document.getElementById("quiz-dialog"), "::backdrop").backgroundColor')).toMatch(/^rgb\(/);
      expect(await visible("#quiz-guess")).toBe(true);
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

      await page.reload();
      await page.locator("#quiz-dialog[open]").waitFor();
      expect(await visible("#quiz-dialog")).toBe(true);
      await page.getByRole("button", { name: "Skip" }).click();
      expect(await visible("#quiz-dialog")).toBe(false);
      expect(await visible("#card")).toBe(true);
      expect(await page.getByRole("button", { name: "Download PNG" }).isEnabled()).toBe(true);
    } finally {
      await page.close();
      await studio.close();
    }
  });
});
