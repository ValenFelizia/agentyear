import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, type Browser } from "playwright-core";
import { afterAll, describe, expect, it } from "vitest";
import { parseGuess } from "../../src/domain/quiz.js";

const buildSite = fileURLToPath(new URL("../../scripts/build-site.mjs", import.meta.url));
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
  it("draws the sample card for the chosen persona and theme, and hands over a command the CLI accepts", async () => {
    const site = await mkdtemp(path.join(tmpdir(), "agentyear-site-"));
    // Reads the dist/ other tests are using instead of rebuilding it under them.
    execFileSync(process.execPath, [buildSite, "--from-dist", "--out", site]);
    const server = createServer((request, response) => {
      const name = request.url === "/" ? "/index.html" : request.url ?? "";
      readFile(path.join(site, name)).then(
        (body) => response.setHeader("content-type", CONTENT_TYPES[path.extname(name)] ?? "").end(body),
        () => response.writeHead(404).end(),
      );
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const page = await browser!.newPage();
    try {
      await page.route((url) => url.origin !== origin, (route) => route.abort());
      await page.goto(origin);

      const canvas = page.locator("#play-card");
      const pixels = (): Promise<string> => page.evaluate("document.getElementById('play-card').toDataURL()");
      await page.locator("#themes").scrollIntoViewIfNeeded();
      await canvas.waitFor();
      const conductor = await pixels();
      await page.getByRole("radio", { name: "Night Owl" }).click();
      await expect.poll(() => canvas.getAttribute("aria-label")).toMatch(/Trading card theme.*Night Owl\. \d+% of your sessions started between 10 pm and 4 am/);
      const owl = await pixels();
      expect(owl === conductor).toBe(false);
      await page.getByRole("radio", { name: "Receipt" }).click();
      await expect.poll(() => canvas.getAttribute("aria-label")).toMatch(/Receipt theme.*Night Owl/);
      expect((await pixels()) === owl).toBe(false);

      // A double-click answers one question, not also the one that takes its place. The next choices
      // come in two columns, so it aims left of the gap between them.
      await page.getByRole("button", { name: "Night", exact: true }).dblclick({ position: { x: 24, y: 24 } });
      expect(await page.locator("#quiz-kicker").textContent()).toBe("Question 2 of 3");
      await page.getByRole("button", { name: "Opus" }).click();
      await page.getByRole("button", { name: "Claude Code" }).click();
      const command = await page.locator("#quiz-command").getAttribute("data-copy");
      expect(command).toBe("npx agentyear --guess night,opus,claude");
      expect(parseGuess(command!.split("--guess ")[1]!)).toEqual({ time: "night", model: "opus", agent: "claude" });
    } finally {
      await page.close();
      server.closeAllConnections();
      server.close();
      await rm(site, { recursive: true, force: true });
    }
  });
});
