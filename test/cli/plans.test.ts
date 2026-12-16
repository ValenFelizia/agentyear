import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { runCli } from "../../src/cli.js";
import type { PlanEntry, RecapReport } from "../../src/domain/types.js";
import { startStudioServer, type StudioServerHandle } from "../../src/studio/server.js";
import { openStudioSession, type StudioFetch } from "../studio/session.js";

const fixturesRoot = path.resolve("test/fixtures/plans");
// Everything in ~/.claude.json and .credentials.json except billingType and subscriptionCreatedAt.
const ACCOUNT_SECRETS = [
  "fixture.person@example.com",
  "Fixture Secret Org LLC",
  "Fixture Person",
  "fixture-account-uuid-81d2",
  "fixture-org-uuid-55aa",
  "fixture-user-id-6f1c9e",
  "fixture-credential-never-read",
  "stripe_subscription",
  "secret-plans-repo",
];

interface StudioPlansPayload {
  readonly subscriptionRoi: RecapReport["subscriptionRoi"];
  readonly studioPlans: { readonly saved: boolean; readonly confirmed: readonly PlanEntry[] };
}

const tempDirs: string[] = [];
const handles: StudioServerHandle[] = [];

afterEach(async () => {
  await Promise.all(handles.splice(0).map((handle) => handle.close()));
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function runAgentyear(
  homeDir: string,
  args: readonly string[],
  codexHome = path.join(fixturesRoot, "codex"),
): Promise<string> {
  let stdout = "";
  let stderr = "";
  const exitCode = await runCli([...args], {
    env: {
      CLAUDE_CONFIG_DIR: path.join(fixturesRoot, "claude"),
      CODEX_HOME: codexHome,
      AGENTYEAR_HOME: path.join(homeDir, "agentyear"),
    },
    homeDir,
    stdout: (text) => {
      stdout += text;
    },
    stderr: (text) => {
      stderr += text;
    },
    isTTY: false,
    now: new Date("2026-12-09T12:00:00Z"),
    hostTimeZone: "UTC",
  });
  expect(stderr).toBe("");
  expect(exitCode).toBe(0);
  return stdout;
}

async function runRecapJson(homeDir: string, codexHome?: string): Promise<{ report: RecapReport; stdout: string }> {
  const stdout = await runAgentyear(homeDir, ["--json", "--year", "2026"], codexHome);
  return { report: JSON.parse(stdout) as RecapReport, stdout };
}

async function tempHome(): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), "agentyear-plans-"));
  tempDirs.push(dir);
  return dir;
}

function expectNoAccountSecrets(text: string): void {
  for (const secret of ACCOUNT_SECRETS) {
    expect(text).not.toContain(secret);
  }
}

function postPlans(studio: StudioFetch, origin: string, body: string, contentType = "application/json") {
  return studio("/api/plans", {
    method: "POST",
    headers: { "Content-Type": contentType, Origin: origin },
    body,
  });
}

describe("subscription plans", () => {
  it("suggests plans only for months the agent was active, and leaks nothing else from the Claude account", async () => {
    const { report, stdout } = await runRecapJson(await tempHome());

    expect(report.planSuggestions).toEqual([
      // Jul–Sep logs predate plan_type, so they carry November's tier. A session
      // started Jul 31 used Codex on Aug 1 too, so August counts; October had no Codex usage.
      {
        planId: "chatgpt-plus",
        source: "codex-logs",
        months: ["2026-07", "2026-08", "2026-09", "2026-11"],
        inferredMonths: ["2026-07", "2026-08", "2026-09"],
      },
      { planId: "chatgpt-pro", source: "codex-logs", months: ["2026-12"], inferredMonths: [] },
      // The subscription started in August: July is earlier and August had no Claude usage.
      { planId: "claude-pro", source: "claude-account", months: ["2026-09", "2026-10"], inferredMonths: [] },
    ]);
    expect(report.subscriptionRoi).toBeNull();
    // Detected plans are only suggestions until confirmed, so they never make a note.
    expect(report.notes.map((note) => note.id)).not.toContain("subscription-roi");
    expectNoAccountSecrets(stdout);
  });

  it("turns confirmed plans that beat API prices into a note, in --json and in the Studio after a save", async () => {
    const home = await tempHome();
    const plansFile = path.join(home, "agentyear", "plans.json");
    // The fixture's usage is worth cents at API prices, so a five-cent plan costs less than its usage.
    const cheap: PlanEntry[] = [{ planId: "chatgpt-plus", months: ["2026-11"], monthlyUsd: 0.05 }];
    await mkdir(path.dirname(plansFile), { recursive: true });
    await writeFile(plansFile, JSON.stringify({ version: 1, plans: cheap }));

    const { report } = await runRecapJson(home);
    const multiple = report.costUsd! / 0.05;
    expect(multiple).toBeGreaterThanOrEqual(1.5);
    const roiNote = report.notes.find((note) => note.id === "subscription-roi");
    expect(roiNote).toMatchObject({
      line: `ChatGPT Plus gave you ${Math.round(multiple * 10) / 10}× what it cost, at API prices.`,
      value: multiple,
      citesUsd: true,
    });
    expect(report.selectedNote).toEqual(roiNote);

    // A save in the Studio re-derives the note: plans that cost more than the usage drop it.
    const handle = await startStudioServer({ report, plansFile });
    handles.push(handle);
    const studio = await openStudioSession(handle.url);
    const origin = new URL(handle.url).origin;
    const initial = (await (await studio("/api/recap.json")).json()) as RecapReport;
    expect(initial.notes).toEqual(report.notes);

    const pricey = await postPlans(studio, origin, JSON.stringify({ plans: [{ ...cheap[0], monthlyUsd: 20 }] }));
    const priceyBody = (await pricey.json()) as RecapReport;
    expect(priceyBody.subscriptionRoi?.multiple).toBeLessThan(1.5);
    expect(priceyBody.notes.map((note) => note.id)).not.toContain("subscription-roi");
    expect(priceyBody.selectedNote).toBeNull();

    const restored = (await (await postPlans(studio, origin, JSON.stringify({ plans: cheap }))).json()) as RecapReport;
    expect(restored.notes).toEqual(report.notes);
    expect(restored.selectedNote).toEqual(roiNote);
  });

  it("saves confirmed plans through the Studio and the next run compares them with API prices", async () => {
    const home = await tempHome();
    const plansFile = path.join(home, "agentyear", "plans.json");
    const { report } = await runRecapJson(home);
    expect(report.costUsd).toBeGreaterThan(0);

    const handle = await startStudioServer({ report, plansFile });
    handles.push(handle);
    const origin = new URL(handle.url).origin;

    // The per-launch session secret is required before anything else is looked at.
    const anonymous = await fetch(`${origin}/api/plans`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: origin },
      body: JSON.stringify({ plans: [] }),
    });
    expect(anonymous.status).toBe(404);

    const studio = await openStudioSession(handle.url);
    const before = (await (await studio("/api/recap.json")).json()) as StudioPlansPayload;
    expectNoAccountSecrets(JSON.stringify(before));
    expect(before.studioPlans.saved).toBe(false);
    expect(before.studioPlans.confirmed).toEqual([]);
    expect(before.subscriptionRoi).toBeNull();

    const plans: PlanEntry[] = [
      { planId: "chatgpt-plus", months: ["2026-07", "2026-09", "2026-11"], monthlyUsd: 20 },
      { planId: "claude-pro", months: ["2026-09", "2026-10"], monthlyUsd: 17.5 },
    ];
    const valid = JSON.stringify({ plans });

    const crossOrigin = await postPlans(studio, "http://127.0.0.1:1", valid);
    expect(crossOrigin.status).toBe(403);
    expect((await studio("/api/plans", { method: "POST", headers: { "Content-Type": "application/json" }, body: valid })).status).toBe(403);
    expect((await postPlans(studio, origin, valid, "text/plain")).status).toBe(415);
    for (const malformed of [
      "{",
      "[]",
      JSON.stringify({ plans, extra: true }),
      JSON.stringify({ plans: [{ ...plans[0], note: "x" }] }),
      JSON.stringify({ plans: [{ ...plans[0], planId: "../../etc" }] }),
      JSON.stringify({ plans: [{ ...plans[0], months: ["2025-12"] }] }),
      JSON.stringify({ plans: [{ ...plans[0], months: ["2026-13"] }] }),
      JSON.stringify({ plans: [{ ...plans[0], months: ["2026-07", "2026-07"] }] }),
      JSON.stringify({ plans: [{ ...plans[0], monthlyUsd: -1 }] }),
      JSON.stringify({ plans: [{ ...plans[0], monthlyUsd: 19.999 }] }),
      // The same plan twice for July would charge July twice.
      JSON.stringify({ plans: [...plans, { ...plans[0], months: ["2026-07"], monthlyUsd: 25 }] }),
    ]) {
      expect((await postPlans(studio, origin, malformed)).status, malformed).toBe(400);
    }
    expect((await postPlans(studio, origin, JSON.stringify({ plans, pad: "x".repeat(20_000) }))).status).toBe(413);
    await expect(stat(plansFile)).rejects.toThrow();

    // Disjoint months of the same plan at different prices are a price change, not a duplicate.
    const repriced = await postPlans(studio, origin, JSON.stringify({
      plans: [
        { planId: "chatgpt-plus", months: ["2026-07"], monthlyUsd: 20 },
        { planId: "chatgpt-plus", months: ["2026-09"], monthlyUsd: 25 },
      ],
    }));
    expect(repriced.status).toBe(200);
    expect(((await repriced.json()) as StudioPlansPayload).subscriptionRoi?.paidUsd).toBe(45);

    const saved = await postPlans(studio, origin, valid);
    expect(saved.status).toBe(200);
    const savedBody = (await saved.json()) as StudioPlansPayload;
    expect(savedBody.studioPlans.confirmed).toEqual(plans);
    expect(savedBody.subscriptionRoi?.paidUsd).toBe(95);

    // Only plan ids, months and amounts reach the config file, owner-only.
    expect(JSON.parse(await readFile(plansFile, "utf8"))).toEqual({ version: 1, plans });
    if (process.platform !== "win32") {
      expect((await stat(plansFile)).mode & 0o777).toBe(0o600);
    }

    const next = await runRecapJson(home);
    // Plans that cost more than the usage was worth make no note.
    expect(next.report.notes.map((note) => note.id)).not.toContain("subscription-roi");
    expect(next.report.subscriptionRoi).toEqual({
      paidUsd: 95,
      apiValueUsd: next.report.costUsd,
      multiple: next.report.costUsd! / 95,
      plans: [
        { ...plans[0], label: "ChatGPT Plus", paidUsd: 60 },
        { ...plans[1], label: "Claude Pro", paidUsd: 35 },
      ],
      pricesAsOf: "2026-12",
    });

    const reopened = await startStudioServer({ report: next.report, plansFile });
    handles.push(reopened);
    const after = (await (await (await openStudioSession(reopened.url))("/api/recap.json")).json()) as StudioPlansPayload;
    expect(after.studioPlans).toMatchObject({ saved: true, confirmed: plans });
  });
  it("never charges a month without the plan's agent's usage, even when the Studio posts one", async () => {
    const home = await tempHome();
    const plansFile = path.join(home, "agentyear", "plans.json");
    const { report } = await runRecapJson(home);
    const handle = await startStudioServer({ report, plansFile });
    handles.push(handle);
    const studio = await openStudioSession(handle.url);
    const origin = new URL(handle.url).origin;

    const saved = await postPlans(studio, origin, JSON.stringify({
      plans: [
        // Codex recorded nothing in October.
        { planId: "chatgpt-plus", months: ["2026-07", "2026-10"], monthlyUsd: 20 },
        // Grok Build recorded nothing all year.
        { planId: "supergrok", months: ["2026-07"], monthlyUsd: 30 },
      ],
    }));
    expect(saved.status).toBe(200);
    const body = (await saved.json()) as StudioPlansPayload;
    const charged = [{ planId: "chatgpt-plus", months: ["2026-07"], monthlyUsd: 20 }];
    expect(body.studioPlans.confirmed).toEqual(charged);
    expect(body.subscriptionRoi?.paidUsd).toBe(20);
    expect(JSON.parse(await readFile(plansFile, "utf8"))).toEqual({ version: 1, plans: charged });
  });

  it("charges a month a session's usage reached after it started, from the ledger too", async () => {
    const home = await tempHome();
    // The session that started Jul 31 used Codex on Aug 1, so August is eligible.
    const plans: PlanEntry[] = [{ planId: "chatgpt-plus", months: ["2026-07", "2026-08"], monthlyUsd: 20 }];
    await runAgentyear(home, ["snapshot", "--quiet"]);
    await writeFile(path.join(home, "agentyear", "plans.json"), JSON.stringify({ version: 1, plans }));

    const live = await runRecapJson(home);
    expect(live.report.subscriptionRoi?.plans.map((plan) => plan.months)).toEqual([["2026-07", "2026-08"]]);
    // Without the transcripts, the ledger's dated rows still make August eligible.
    const emptyCodex = path.join(home, "no-codex");
    await mkdir(emptyCodex);
    const ledgerOnly = await runRecapJson(home, emptyCodex);
    expect(ledgerOnly.report.subscriptionRoi?.plans.map((plan) => plan.months)).toEqual([["2026-07", "2026-08"]]);
  });

  it("keeps every year's plans when saving one year, and never overwrites a file it can't read", async () => {
    const home = await tempHome();
    const plansFile = path.join(home, "agentyear", "plans.json");
    const { report } = await runRecapJson(home);
    const handle = await startStudioServer({ report, plansFile });
    handles.push(handle);
    const studio = await openStudioSession(handle.url);
    const origin = new URL(handle.url).origin;

    // A full 2025: 24 rows, two disjoint ones for each of 12 plans.
    const catalogIds = [
      "claude-pro", "claude-max-5x", "claude-max-20x", "chatgpt-plus", "chatgpt-business", "chatgpt-pro",
      "google-ai-pro", "google-ai-ultra", "supergrok", "cursor-pro", "github-copilot-pro", "other",
    ];
    const history: PlanEntry[] = catalogIds.flatMap((planId) => [
      { planId, months: ["2025-01"], monthlyUsd: 10 },
      { planId, months: ["2025-02"], monthlyUsd: 10 },
    ]);
    await mkdir(path.dirname(plansFile), { recursive: true });
    await writeFile(plansFile, JSON.stringify({ version: 1, plans: history }));
    const plans: PlanEntry[] = [{ planId: "chatgpt-plus", months: ["2026-07"], monthlyUsd: 20 }];
    expect((await postPlans(studio, origin, JSON.stringify({ plans }))).status).toBe(200);
    expect(JSON.parse(await readFile(plansFile, "utf8"))).toEqual({ version: 1, plans: [...history, ...plans] });
    expect((await postPlans(studio, origin, JSON.stringify({ plans: [] }))).status).toBe(200);
    expect(JSON.parse(await readFile(plansFile, "utf8"))).toEqual({ version: 1, plans: history });

    for (const corrupt of ["{\"version\":1,\"plans\":[", JSON.stringify({ version: 2, plans: [] })]) {
      await writeFile(plansFile, corrupt);
      expect((await postPlans(studio, origin, JSON.stringify({ plans }))).status).toBe(500);
      expect(await readFile(plansFile, "utf8")).toBe(corrupt);
    }
  });
});
