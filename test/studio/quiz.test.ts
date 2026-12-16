import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { chromium, type Browser } from "playwright-core";
import { afterAll, describe, expect, it } from "vitest";
import type { RecapReport } from "../../src/domain/types.js";
import { startStudioServer } from "../../src/studio/server.js";

const demoHistoryModule = new URL("../fixtures/demo-history.mjs", import.meta.url);
const browser: Browser | null = await chromium
  .launch({ channel: "chrome", headless: true })
  .catch(() => null);
afterAll(() => browser?.close());

describe.skipIf(browser === null)("studio wrapped browser flow", () => {
  it("runs all Wrapped beats with searchable model picker, two-tier grading, keyboard nav, Replay Wrapped, and Studio score handoff", async () => {
    const { createDemoReport } = (await import(demoHistoryModule.href)) as {
      createDemoReport: () => RecapReport;
    };
    const report = createDemoReport();
    const studio = await startStudioServer({ report, guess: null });
    const page = await browser!.newPage({ viewport: { width: 1280, height: 800 } });
    const dialog = page.locator("#quiz-dialog");
    const visible = async (selector: string): Promise<boolean> => page.locator(selector).isVisible();
    try {
      await page.goto(studio.url);
      await page.locator("#quiz-dialog[open]").waitFor();
      expect(await visible("#quiz-dialog")).toBe(true);

      // Opaque backdrop hides the card behind Wrapped so answers never leak.
      expect(
        await page.evaluate('getComputedStyle(document.getElementById("quiz-dialog"), "::backdrop").backgroundColor'),
      ).toMatch(/^rgb\(/);

      // Beat 1: Year Intro + Volume, 6 segmented progress steps.
      expect(await dialog.getAttribute("data-beat")).toBe("intro");
      expect(await dialog.locator(".wrapped-seg").count()).toBe(6);
      expect(await dialog.locator(".riso-ticker").textContent()).toContain("2026 WRAPPED");
      await expect.poll(() => dialog.locator("#wrapped-heading").textContent()).toMatch(/^\d+(?:\.\d+)?[KMBT]$/);

      // Advance from Intro via Space key (heading has focus, not a button).
      await page.keyboard.press("Space");
      expect(await dialog.getAttribute("data-beat")).toBe("time");

      // Beat 2: Peak Hour — double-clicking answers Beat 2 without jumping to Beat 3.
      await dialog.locator('[data-choice="morning"]').dblclick();
      expect(await dialog.getAttribute("data-beat")).toBe("time");
      expect(await dialog.getAttribute("data-revealed")).toBe("true");
      expect(await dialog.locator(".wrapped-verdict").textContent()).toBe("Not this time");
      expect(await dialog.locator(".wrapped-picked").textContent()).toBe("You picked Morning");
      expect(await dialog.locator("#wrapped-heading").textContent()).toBe("22:00");
      expect(await dialog.locator(".wrapped-clock-bar").count()).toBe(24);

      // Advance to Beat 3 with ArrowRight.
      await page.keyboard.press("ArrowRight");
      expect(await dialog.getAttribute("data-beat")).toBe("model");

      // Beat 3: Model of the Year — typing Space and ArrowLeft/ArrowRight inside search input must NOT hijack slide navigation.
      const input = dialog.locator("#wrapped-model-input");
      await input.click();
      await input.type("opus 4-6");
      await page.keyboard.press("ArrowLeft");
      await page.keyboard.press("ArrowRight");
      expect(await dialog.getAttribute("data-beat")).toBe("model");
      expect(await input.inputValue()).toBe("opus 4-6");
      expect(await dialog.locator("#wrapped-model-listbox").isVisible()).toBe(true);
      expect(await dialog.locator(".wrapped-option").first().textContent()).toContain("Claude Opus 4.6");

      // Select with Enter -> two-tier same-family reveal ("Close — same family").
      await input.press("Enter");
      expect(await dialog.getAttribute("data-beat")).toBe("model");
      expect(await dialog.getAttribute("data-revealed")).toBe("true");
      expect(await dialog.locator(".wrapped-verdict").textContent()).toBe("Close — same family");
      expect(await dialog.locator(".wrapped-picked").textContent()).toBe("You picked Claude Opus 4.6");
      expect(await dialog.locator("#wrapped-heading").textContent()).toBe("Claude Opus 5.5");

      // ArrowLeft returns to already-revealed Beat 2; ArrowRight returns to Beat 3 then moves to Beat 4.
      await page.keyboard.press("ArrowLeft");
      expect(await dialog.getAttribute("data-beat")).toBe("time");
      expect(await dialog.getAttribute("data-revealed")).toBe("true");
      await page.keyboard.press("ArrowRight");
      expect(await dialog.getAttribute("data-beat")).toBe("model");
      await page.keyboard.press("ArrowRight");
      expect(await dialog.getAttribute("data-beat")).toBe("agent");

      // Beat 4: Top Agent — includes Pi chip.
      expect(await dialog.locator('[data-agent="pi"]').isVisible()).toBe(true);

      await dialog.locator('[data-agent="claude"]').click();
      expect(await dialog.getAttribute("data-revealed")).toBe("true");
      expect(await dialog.locator(".wrapped-verdict").textContent()).toBe("Nailed it");
      expect(await dialog.locator("#wrapped-heading").textContent()).toBe("Claude Code");
      expect(await dialog.locator(".wrapped-mix-seg").count()).toBeGreaterThanOrEqual(2);

      // Beat 5: Standout Moment.
      await dialog.getByRole("button", { name: /Next/ }).click();
      expect(await dialog.getAttribute("data-beat")).toBe("standout");
      expect(await dialog.locator(".wrapped-line").textContent()).toContain("8 models tried");

      // Beat 6: Persona Climax + Quiz Score pill + rendered Trading Card emblem.
      await dialog.getByRole("button", { name: /Next/ }).click();
      expect(await dialog.getAttribute("data-beat")).toBe("persona");
      expect(await dialog.locator("#wrapped-heading").textContent()).toBe("Multi-Agent Conductor");
      expect(await dialog.locator("#wrapped-score-pill").textContent()).toContain("1/3");
      expect(await dialog.locator("#wrapped-score-pill").textContent()).toContain("1 close");
      const emblemDrawn = await page.evaluate(`(() => {
        const c = document.querySelector(".wrapped-emblem");
        const ctx = c && c.getContext ? c.getContext("2d") : null;
        if (!ctx) return false;
        const data = ctx.getImageData(0, 0, c.width, c.height).data;
        for (let i = 3; i < data.length; i += 4) if (data[i] > 0) return true;
        return false;
      })()`);
      expect(emblemDrawn).toBe(true);

      // Beat 7: Enter Studio preserves quiz score on the Trading Card.
      await dialog.getByRole("button", { name: /Enter Studio/ }).click();
      expect(await visible("#quiz-dialog")).toBe(false);
      expect(await visible("#card")).toBe(true);
      expect(await page.getByRole("button", { name: "Download PNG" }).isEnabled()).toBe(true);

      await page.locator("#theme-picker").selectOption("trading-card");
      await page.getByRole("button", { name: "What's on this card" }).click();
      expect(await page.locator("#privacy-body").textContent()).toContain("Guessed 1 of 3");
      await page.getByRole("button", { name: "Close" }).click();

      // Replay Wrapped then immediate Skip preserves the earlier quiz score on the Trading Card.
      await page.getByRole("button", { name: "Replay Wrapped" }).click();
      await page.locator("#quiz-dialog[open]").waitFor();
      expect(await dialog.getAttribute("data-beat")).toBe("intro");
      await dialog.getByRole("button", { name: "Skip" }).click();
      expect(await visible("#quiz-dialog")).toBe(false);
      await page.getByRole("button", { name: "What's on this card" }).click();
      expect(await page.locator("#privacy-body").textContent()).toContain("Guessed 1 of 3");
      await page.getByRole("button", { name: "Close" }).click();

      // Replay Wrapped: typing "opus 5.5" and clicking "Lock in" submits the highlighted match ("Nailed it").
      await page.getByRole("button", { name: "Replay Wrapped" }).click();
      await page.locator("#quiz-dialog[open]").waitFor();
      await dialog.locator(".wrapped-seg").nth(2).click();
      expect(await dialog.getAttribute("data-beat")).toBe("model");
      expect(await dialog.getAttribute("data-revealed")).toBe("false");
      await dialog.locator("#wrapped-model-input").fill("opus 5.5");
      await dialog.getByRole("button", { name: "Lock in" }).click();
      expect(await dialog.locator(".wrapped-verdict").textContent()).toBe("Nailed it");
      await dialog.getByRole("button", { name: "Skip" }).click();
      expect(await visible("#quiz-dialog")).toBe(false);
    } finally {
      await page.close();
      await studio.close();
    }
  });

  it("opens --guess directly on reveal states, keeps headless no-guess closed on load, and respects Hide USD on Standout", async () => {
    const { createDemoReport } = (await import(demoHistoryModule.href)) as {
      createDemoReport: () => RecapReport;
    };
    const report = createDemoReport();
    const guessed = await startStudioServer({
      report,
      guess: { time: "night", model: "claude-opus-5-5", agent: "claude" },
    });

    const home = await mkdtemp(path.join(os.tmpdir(), "agentyear-wrapped-roi-"));
    const plansFile = path.join(home, "plans.json");
    await writeFile(
      plansFile,
      JSON.stringify({ version: 1, plans: [{ planId: "claude-pro", months: ["2026-06"], monthlyUsd: 20 }] }),
    );
    // No `guess` option -> headless `agentyear render` contract (must not auto-open), but Replay Wrapped still works.
    const noGuess = await startStudioServer({ report, plansFile });

    const page = await browser!.newPage({ viewport: { width: 1280, height: 800 } });
    const dialog = page.locator("#quiz-dialog");
    try {
      // --guess direct reveal sequence.
      await page.goto(guessed.url);
      await page.locator("#quiz-dialog[open]").waitFor();
      await dialog.getByRole("button", { name: /Start/ }).click();

      expect(await dialog.getAttribute("data-beat")).toBe("time");
      expect(await dialog.getAttribute("data-revealed")).toBe("true");
      expect(await dialog.locator(".wrapped-picked").textContent()).toBe("You picked Night");
      expect(await dialog.locator(".wrapped-verdict").textContent()).toBe("Nailed it");

      await dialog.getByRole("button", { name: /Next/ }).click();
      expect(await dialog.getAttribute("data-beat")).toBe("model");
      expect(await dialog.getAttribute("data-revealed")).toBe("true");
      expect(await dialog.locator(".wrapped-picked").textContent()).toBe("You picked Claude Opus 5.5");
      expect(await dialog.locator(".wrapped-verdict").textContent()).toBe("Nailed it");

      await dialog.getByRole("button", { name: /Next/ }).click();
      expect(await dialog.getAttribute("data-beat")).toBe("agent");
      expect(await dialog.getAttribute("data-revealed")).toBe("true");
      expect(await dialog.locator(".wrapped-picked").textContent()).toBe("You picked Claude Code");
      expect(await dialog.locator(".wrapped-verdict").textContent()).toBe("Nailed it");

      // Jump to Persona Climax -> 3/3 score pill.
      await dialog.locator(".wrapped-seg").last().click();
      expect(await dialog.locator("#wrapped-score-pill").textContent()).toContain("3/3");

      // Rapid consecutive clicks on #wrapped-prev and #quiz-next must not stall in the double-click window.
      const prevBtn = dialog.locator("#wrapped-prev");
      const nextBtn = dialog.locator("#quiz-next");
      const prevBox = (await prevBtn.boundingBox())!;
      await page.mouse.click(prevBox.x + prevBox.width / 2, prevBox.y + prevBox.height / 2);
      await page.mouse.click(prevBox.x + prevBox.width / 2, prevBox.y + prevBox.height / 2);
      expect(await dialog.getAttribute("data-beat")).toBe("agent");

      const nextBox = (await nextBtn.boundingBox())!;
      await page.mouse.click(nextBox.x + nextBox.width / 2, nextBox.y + nextBox.height / 2);
      await page.mouse.click(nextBox.x + nextBox.width / 2, nextBox.y + nextBox.height / 2);
      expect(await dialog.getAttribute("data-beat")).toBe("persona");

      await dialog.getByRole("button", { name: "Skip" }).click();
      expect(await dialog.isVisible()).toBe(false);

      // Headless no-guess Studio: does NOT auto-open on load, Replay Wrapped works, and Hide USD hides ROI USD amounts.
      await page.goto(noGuess.url);
      await page.locator("#card").waitFor({ state: "visible" });
      expect(await dialog.isVisible()).toBe(false);

      await page.getByRole("button", { name: "Replay Wrapped" }).click();
      await page.locator("#quiz-dialog[open]").waitFor();
      await dialog.locator(".wrapped-seg").nth(4).click();
      expect(await dialog.getAttribute("data-beat")).toBe("standout");
      expect(await dialog.locator(".wrapped-kicker").textContent()).toBe("Season Pass");
      expect(await dialog.locator(".wrapped-roi-bars").textContent()).toContain("$");
      await dialog.getByRole("button", { name: "Skip" }).click();

      // Enable Hide USD -> Replay Wrapped Standout drops the USD ROI highlight and falls back to a non-USD note.
      await page.getByRole("button", { name: "Hide USD" }).click();
      await page.getByRole("button", { name: "Replay Wrapped" }).click();
      await page.locator("#quiz-dialog[open]").waitFor();
      await dialog.locator(".wrapped-seg").nth(4).click();
      expect(await dialog.getAttribute("data-beat")).toBe("standout");
      expect(await dialog.textContent()).not.toContain("$");
      expect(await dialog.locator(".wrapped-kicker").textContent()).not.toBe("Season Pass");
    } finally {
      await page.close();
      await guessed.close();
      await noGuess.close();
      await rm(home, { recursive: true, force: true });
    }
  });
});
