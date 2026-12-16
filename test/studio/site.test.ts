import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, type Browser, type BrowserContextOptions, type Page } from "playwright-core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { parseGuess } from "../../src/domain/quiz.js";
import { PERSONA_IDS } from "../../src/domain/types.js";

const buildSite = fileURLToPath(new URL("../../scripts/build-site.mjs", import.meta.url));
const readmePath = fileURLToPath(new URL("../../README.md", import.meta.url));
const browser: Browser | null = await chromium
  .launch({ channel: "chrome", headless: true })
  .catch(() => null);
afterAll(() => browser?.close());

const CONTENT_TYPES: Record<string, string> = {
  ".html": "text/html",
  ".js": "text/javascript",
  ".json": "application/json",
  ".png": "image/png",
  ".woff2": "font/woff2",
};

describe.skipIf(browser === null)("landing page", () => {
  let site: string;
  let server: Server;
  let origin: string;

  beforeAll(async () => {
    site = await mkdtemp(path.join(tmpdir(), "agentyear-site-"));
    // Reads the dist/ other tests are using instead of rebuilding it under them.
    execFileSync(process.execPath, [buildSite, "--from-dist", "--out", site]);
    server = createServer((request, response) => {
      const pathname = new URL(request.url ?? "/", "http://127.0.0.1").pathname;
      const name = pathname === "/" ? "/index.html" : pathname;
      readFile(path.join(site, name)).then(
        (body) => response.setHeader("content-type", CONTENT_TYPES[path.extname(name)] ?? "").end(body),
        () => response.writeHead(404).end(),
      );
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    server.closeAllConnections();
    server.close();
    await rm(site, { recursive: true, force: true });
  });

  async function visit(
    run: (page: Page) => Promise<void>,
    options: BrowserContextOptions = {},
    hash = "",
  ): Promise<void> {
    const context = await browser!.newContext({ viewport: { width: 1280, height: 800 }, ...options });
    try {
      const page = await context.newPage();
      const errors: Error[] = [];
      page.on("pageerror", (error) => errors.push(error));
      await page.route((url) => url.origin !== origin, (route) => route.abort());
      await page.goto(origin + hash);
      await run(page);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }

  const bottomOf = async (page: Page, selector: string): Promise<number> => {
    const box = await page.locator(selector).first().boundingBox();
    return box === null ? Number.POSITIVE_INFINITY : box.y + box.height;
  };

  it("puts both copy buttons and the live stage above the fold, and copies the README's audit prompt", async () => {
    const prompt = /^Before running agentyear, audit it\..*$/m.exec(await readFile(readmePath, "utf8"))![0].trim();
    await visit(async (page) => {
      await page.locator("#wrapped-beat").waitFor();
      for (const selector of ["h1", '[data-copy="npx agentyear"]', "#audit-copy", ".peek summary", "[role=tablist]", "#wrapped"]) {
        expect(await bottomOf(page, selector), selector).toBeLessThanOrEqual(800);
      }

      const clipboard = (): Promise<string> => page.evaluate("navigator.clipboard.readText()");
      await page.getByRole("button", { name: "Copy command: npx agentyear" }).first().click();
      await expect.poll(clipboard).toBe("npx agentyear");

      const audit = page.locator("#audit-copy");
      await audit.click();
      await expect.poll(clipboard).toBe(prompt);
      expect(await audit.locator(".copy").textContent()).toBe("Copied");
      await page.locator(".peek summary").click();
      expect(await page.locator("#audit-prompt").innerText()).toBe(prompt);
    }, { permissions: ["clipboard-read", "clipboard-write"] });
  });

  it("flips through the sample Wrapped by button, tap and arrow keys", async () => {
    await visit(async (page) => {
      const deck = page.locator("#wrapped");
      const beat = page.locator("#wrapped-beat");
      const next = page.locator("#wrapped-next");
      await beat.waitFor();
      const seen = [await deck.getAttribute("data-beat")];
      // A tap on the card turns it, as the buttons do.
      await beat.click();
      seen.push(await deck.getAttribute("data-beat"));
      await next.click();
      expect(await beat.innerText()).toContain("Claude Opus 5.5");
      seen.push(await deck.getAttribute("data-beat"));
      await next.click();
      expect(await beat.innerText()).toMatch(/Pi \d+%/);
      seen.push(await deck.getAttribute("data-beat"));
      for (let i = 0; i < 3; i += 1) {
        await next.click();
        seen.push(await deck.getAttribute("data-beat"));
      }
      expect(seen).toEqual(["intro", "time", "model", "agent", "standout", "persona", "card"]);
      await beat.locator("canvas.final-card").waitFor();
      expect(await beat.getByRole("button", { name: "Copy command: npx agentyear" }).isVisible()).toBe(true);

      await next.press("ArrowLeft");
      expect(await deck.getAttribute("data-beat")).toBe("persona");
      expect(await beat.locator(".emblem-frame canvas").isVisible()).toBe(true);

      await next.click();
      await beat.getByRole("button", { name: "Guess your year" }).click();
      expect(await page.locator("#guess").isVisible()).toBe(true);
      expect(await deck.isVisible()).toBe(false);
    });
  });

  it("advances and steps back on rapid consecutive clicks without stalling in the double-click window", async () => {
    await visit(async (page) => {
      const deck = page.locator("#wrapped");
      const next = page.locator("#wrapped-next");
      const prev = page.locator("#wrapped-prev");
      await page.locator("#wrapped-beat").waitFor();
      expect(await deck.getAttribute("data-beat")).toBe("intro");

      // Rapid clicks at the exact same coordinates produce event.detail = 1, 2, 3 in Chrome.
      const nextBox = (await next.boundingBox())!;
      const nx = nextBox.x + nextBox.width / 2;
      const ny = nextBox.y + nextBox.height / 2;
      await page.mouse.click(nx, ny);
      await page.mouse.click(nx, ny);
      await page.mouse.click(nx, ny);
      expect(await deck.getAttribute("data-beat")).toBe("agent");

      const prevBox = (await prev.boundingBox())!;
      const px = prevBox.x + prevBox.width / 2;
      const py = prevBox.y + prevBox.height / 2;
      await page.mouse.click(px, py);
      await page.mouse.click(px, py);
      expect(await deck.getAttribute("data-beat")).toBe("time");
    });
  });

  it("turns guesses into a command the CLI accepts, and tells nobody what they were", async () => {
    await visit(async (page) => {
      await page.evaluate("window.counted = []; window.goatcounter = { count: (hit) => window.counted.push(hit) }");
      const command = page.locator("#quiz-command");
      const guessed = async (): Promise<string> => {
        const text = (await command.getAttribute("data-copy"))!;
        // The CLI reads one argument, so no guess may hold a space.
        expect(text).toMatch(/^npx agentyear --guess \S+$/);
        return text.split("--guess ")[1]!;
      };
      const answers = page.locator("#quiz-choices");

      // A double-click answers one question, not also the one that takes its place.
      await answers.getByRole("button", { name: /Night/ }).dblclick();
      expect(await page.locator("#quiz-kicker").textContent()).toBe("Question 2 of 3");
      await page.getByRole("combobox").fill("opus 5.5");
      await page.getByRole("combobox").press("Enter");
      await answers.getByRole("button", { name: "Pi", exact: true }).click();
      expect(parseGuess(await guessed())).toEqual({ time: "night", model: "claude-opus-5-5", agent: "pi" });
      await command.click();

      // A model the catalog does not have, picked by keyboard.
      await page.getByRole("button", { name: "Start over" }).click();
      await answers.getByRole("button", { name: /Morning/ }).click();
      await page.getByRole("combobox").fill("my, local; model");
      await page.getByRole("combobox").press("Enter");
      await answers.getByRole("button", { name: "Claude Code" }).click();
      expect(parseGuess(await guessed())).toEqual({ time: "morning", model: "my-local-model", agent: "claude" });

      const hits = JSON.stringify(await page.evaluate("window.counted"));
      expect(hits).toContain("quiz-finished");
      expect(hits).not.toMatch(/night|morning|opus|local|copy-npx/);
    }, {}, "/#guess");
  });

  it("draws every persona and theme on the playable card, and lists every persona and agent", async () => {
    await visit(async (page) => {
      const canvas = page.locator("#play-card");
      const label = (): Promise<string | null> => canvas.getAttribute("aria-label");
      const pixels = (): Promise<string> => page.evaluate("document.getElementById('play-card').toDataURL()");
      await page.locator("#themes").scrollIntoViewIfNeeded();
      await canvas.waitFor();

      const titles = await page.locator("#personas h3").allTextContents();
      expect(titles).toHaveLength(PERSONA_IDS.length);
      const drawn = new Set<string>();
      // The page opens on the first persona, so it comes last to force a redraw.
      for (const title of [...titles.slice(1), titles[0]!]) {
        await page.getByRole("radio", { name: title }).check();
        await expect.poll(label).toContain(`${title}.`);
        drawn.add(await pixels());
      }
      expect(drawn.size).toBe(PERSONA_IDS.length);

      for (const theme of ["Poster", "Receipt", "Boring v0", "Trading card"]) {
        await page.getByRole("radio", { name: theme }).check();
        await expect.poll(label).toContain(`${theme} theme`);
      }
      expect(await page.locator("#how .agents span").allTextContents()).toContain("Pi");
    });
  });

  it("fits a phone, and still shows the sample and the command without JavaScript", async () => {
    const phone = { viewport: { width: 390, height: 844 } };
    await visit(async (page) => {
      await page.locator("#wrapped-beat").waitFor();
      expect(await page.evaluate("document.documentElement.scrollWidth")).toBeLessThanOrEqual(390);
      expect(await bottomOf(page, "#audit-copy")).toBeLessThanOrEqual(844);
      expect(await bottomOf(page, "[role=tablist]")).toBeLessThanOrEqual(844);
    }, phone);
    await visit(async (page) => {
      expect(await page.locator("#wrapped-image").isVisible()).toBe(true);
      expect(await page.locator(".quiz-plain").isVisible()).toBe(true);
      expect(await page.locator("#audit-copy").isVisible()).toBe(false);
    }, { ...phone, javaScriptEnabled: false });
  });
});
