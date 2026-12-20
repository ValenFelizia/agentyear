import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";
import { startStudioServer } from "../dist/studio/server.js";
import { createDemoReport } from "../test/fixtures/demo-history.mjs";

const report = createDemoReport();
assert.equal(report.hasPartialCoverage, false);
for (const provider of report.coverage) {
  assert.equal(provider.earliestDay, `${report.year}-01-01`);
  assert.equal(provider.latestDay, `${report.year}-12-31`);
}

const browser = await chromium.launch({
  channel: "chrome",
  headless: true,
  args: ["--disable-background-networking"],
});
let studio;
try {
  studio = await startStudioServer({ report });
  const page = await browser.newPage();
  const { origin } = new URL(studio.url);
  await page.route("**/*", (route) =>
    new URL(route.request().url()).origin === origin ? route.continue() : route.abort()
  );
  await page.goto(studio.url);
  await mkdir(new URL("../docs/assets/", import.meta.url), { recursive: true });
  async function saveCard(filename) {
    const save = page.waitForEvent("download");
    await page.getByRole("button", { name: "Download PNG" }).click();
    const download = await save;
    await download.saveAs(fileURLToPath(new URL(`../docs/assets/${filename}`, import.meta.url)));
  }
  await saveCard("card.png");
  await page.getByRole("button", { name: "Numbers" }).click();
  await saveCard("card-numbers.png");
  await page.getByRole("button", { name: "API Cost" }).click();
  await saveCard("card-api-cost.png");
  await page.getByRole("button", { name: "Persona" }).click();
  await page.locator("#alt button").click();
  await saveCard("card-alternate.png");
  await page.locator("#alt button").click();
  await page.getByLabel("Theme").selectOption("receipt");
  await page.getByRole("button", { name: "Story" }).click();
  await saveCard("card-receipt.png");
  await page.getByLabel("Theme").selectOption("trading-card");
  await saveCard("card-trading-card.png");
  await page.getByLabel("Theme").selectOption("terminal");
  await saveCard("card-terminal.png");
  await page.getByRole("button", { name: "Horizontal" }).click();
  await page.getByLabel("Theme").selectOption("boring-v0");
  await saveCard("card-boring-v0.png");
} finally {
  await Promise.all([browser.close(), studio?.close()]);
}
