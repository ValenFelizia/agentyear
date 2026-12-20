import { access, copyFile, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";
import { afterEach, describe, expect, it } from "vitest";
import { runCli } from "../../src/cli.js";
import { combineCollections, parseCollectBundle } from "../../src/collect/bundle.js";
import { aggregateRecap } from "../../src/domain/aggregate.js";
import { hidePrivateNames } from "../../src/domain/privateNames.js";
import type { RecapReport } from "../../src/domain/types.js";
import { machineStateDir } from "../../src/collect/machine.js";
import { exportStudioPng, findBrowser } from "../../src/studio/browser.js";
import { startStudioServer } from "../../src/studio/server.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CURSOR_ACCOUNT_USERDATA = path.resolve(__dirname, "../fixtures/t3-cursor-account/userdata");
const ZONE = "UTC";
const NOW = new Date("2026-12-06T12:00:00Z");
const NO_BROWSER = { AGENTYEAR_BROWSER: path.join(os.tmpdir(), "agentyear-no-such-browser") };

const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function tempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

interface CliRun {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
}

async function cli(args: readonly string[], homeDir: string, env: NodeJS.ProcessEnv, now = NOW): Promise<CliRun> {
  let stdout = "";
  let stderr = "";
  const code = await runCli(args, {
    homeDir,
    env,
    hostTimeZone: ZONE,
    now,
    cwd: homeDir,
    stdout: (text) => { stdout += text; },
    stderr: (text) => { stderr += text; },
    isTTY: false,
  });
  return { code, stdout, stderr };
}

function line(timestamp: string, type: string, payload: unknown): string {
  return JSON.stringify({ timestamp, type, payload });
}

/** One machine's isolated history: Codex rollouts, plus T3's Cursor account cache when `cursorAccount`. */
async function machine(name: string, rollouts: readonly { id: string; at: string; output: number; model?: string; laterTurnAt?: string }[], cursorAccount: boolean) {
  const homeDir = await tempDir(`agentyear-${name}-`);
  const rolloutDir = path.join(homeDir, "codex", "sessions");
  await mkdir(rolloutDir, { recursive: true });
  await mkdir(path.join(homeDir, "opencode"));
  type Rollout = (typeof rollouts)[number];
  const writeRollout = (rollout: Rollout) => writeFile(path.join(rolloutDir, `${rollout.id}.jsonl`), [
      line(rollout.at, "session_meta", { id: rollout.id, cwd: `/home/${name}/secret-repo`, model: rollout.model ?? "gpt-5-codex", source: "cli" }),
      line(rollout.at, "event_msg", {
        type: "token_count", info: { last_token_usage: { input_tokens: 1_000, output_tokens: rollout.output } },
      }),
      ...(rollout.laterTurnAt === undefined ? [] : [line(rollout.laterTurnAt, "event_msg", {
        type: "token_count", info: { last_token_usage: { input_tokens: 1_000, output_tokens: rollout.output } },
      })]),
    ].join("\n"));
  for (const rollout of rollouts) await writeRollout(rollout);
  const t3Home = path.join(homeDir, "t3");
  if (cursorAccount) {
    await mkdir(path.join(t3Home, "userdata"), { recursive: true });
    for (const file of ["usage-cursor-account-cache-v1.json", "usage-cursor-account-cache-v2.json"]) {
      await copyFile(path.join(CURSOR_ACCOUNT_USERDATA, file), path.join(t3Home, "userdata", file));
    }
  }
  const env: NodeJS.ProcessEnv = {
    CODEX_HOME: path.join(homeDir, "codex"),
    OPENCODE_DATA_DIR: path.join(homeDir, "opencode"),
    AGENTYEAR_HOME: path.join(homeDir, "agentyear"),
    T3_HOME: t3Home,
  };
  return {
    homeDir,
    env,
    addRollout: writeRollout,
    async collect(now = NOW, extra: readonly string[] = []): Promise<string> {
      const run = await cli(["collect", "--year", "2026", ...extra], homeDir, env, now);
      expect(run.code).toBe(0);
      return run.stdout;
    },
    async snapshot(): Promise<void> {
      const run = await cli(["snapshot", "--quiet"], homeDir, env);
      expect(run.code).toBe(0);
    },
    async recap(): Promise<RecapReport> {
      const run = await cli(["--json", "--year", "2026"], homeDir, env);
      expect(run.code).toBe(0);
      return JSON.parse(run.stdout) as RecapReport;
    },
  };
}

/** Desktop and laptop share a Codex session id and a T3 Cursor account, on overlapping days. */
async function twoMachines() {
  const desktop = await machine("desktop", [
    { id: "same-id", at: "2026-03-10T15:00:00Z", output: 40_000 },
    { id: "desktop-only", at: "2026-03-11T15:00:00Z", output: 7_000 },
  ], true);
  const laptop = await machine("laptop", [
    { id: "same-id", at: "2026-03-10T18:00:00Z", output: 25_000 },
    { id: "laptop-only", at: "2026-03-12T15:00:00Z", output: 3_000 },
  ], true);
  return { desktop, laptop };
}

interface RenderJson {
  readonly png: string | null;
  readonly error: string | null;
  readonly partial: boolean;
  readonly sources: readonly { name: string; status: string; hostId: string | null; reason?: string }[];
  readonly possibleOverlap: readonly unknown[];
  readonly summary: {
    readonly totalTokens: number;
    readonly costUsd: number | null;
    readonly sessionCount: number;
    readonly activeDays: number;
    readonly providers: readonly { provider: string; totalTokens: number; sessionCount: number; costUsd: number | null }[];
  } | null;
}

async function render(dir: string, from: Record<string, string>, extra: readonly string[] = [], env: NodeJS.ProcessEnv = NO_BROWSER) {
  const args = ["render"];
  for (const [name, text] of Object.entries(from)) {
    const file = path.join(dir, `${name}.json`);
    await writeFile(file, text);
    args.push("--from", `${name}=${file}`);
  }
  const run = await cli([...args, ...extra], dir, env);
  return { ...run, json: JSON.parse(run.stdout) as RenderJson };
}

const ACCOUNT_PROVIDERS = new Set(["grok-build", "grok-bot"]);

interface HandRecord {
  readonly hostId: string;
  readonly hostTimeZone: string;
  readonly provider?: string;
  readonly source?: string;
  readonly sessionId: string;
  readonly startedAtUtc: string;
  readonly endedAtUtc?: string;
  readonly localDay: string;
  readonly output: number;
  readonly model?: string;
}

/** A session record as a bundle carries it, for cases a real history cannot set up on one machine. */
function handRecord(r: HandRecord) {
  const tokens = { uncachedInputTokens: 0, cachedInputTokens: 0, cacheCreationTokens: 0, outputTokens: r.output, reasoningTokens: 0 };
  return {
    schemaVersion: 1, hostId: r.hostId, hostTimeZone: r.hostTimeZone, provider: r.provider ?? "grok-build",
    source: r.source ?? "t3-cache", sessionId: r.sessionId, workspaceHash: null, startedAtUtc: r.startedAtUtc,
    endedAtUtc: r.endedAtUtc ?? r.startedAtUtc, localDay: r.localDay, dailyTokens: { [r.localDay]: r.output },
    primaryModel: r.model ?? "grok-4", models: { [r.model ?? "grok-4"]: tokens }, totals: tokens,
    tokenDefinitionApplied: "anthropic-split", costUsd: null, cacheSavingsUsd: null, pricingVersion: "test", behavior: null,
  };
}

function handBundle(hostId: string, hostTimeZone: string, generatedAtUtc: string, records: readonly ReturnType<typeof handRecord>[]) {
  const providers = Array.from(new Set(records.map((r) => r.provider)));
  return JSON.stringify({
    format: "agentyear-collect", version: 1, agentyearVersion: "0.0.0", hostId,
    machine: hostId.padEnd(16, "0").slice(0, 16).replace(/[^0-9a-f]/g, "0"), hostTimeZone, year: 2026, generatedAtUtc, records,
    coverage: providers.map((provider) => ({
      provider, sources: [records.find((r) => r.provider === provider)!.source], sessionCount: records.filter((r) => r.provider === provider).length,
      earliestDay: null, latestDay: null, partial: false, partialReason: null,
    })),
  });
}
function tokensOf(report: RecapReport, keep: (provider: string) => boolean): number {
  return report.providers.filter((p) => keep(p.provider)).reduce((sum, p) => sum + p.totalTokens, 0);
}

describe("collect and render across machines", () => {
  it("prints a versioned bundle with no paths, repo names or raw hostname", async () => {
    const { desktop } = await twoMachines();
    const text = await desktop.collect();
    expect(text).not.toContain("secret-repo");
    expect(text).not.toContain(desktop.homeDir);
    expect(text).not.toContain(JSON.stringify(os.hostname()));
    const bundle = JSON.parse(text);
    expect(bundle).toMatchObject({ format: "agentyear-collect", version: 1, year: 2026, hostTimeZone: ZONE });
    const stateDir = machineStateDir(desktop.env, process.platform, desktop.homeDir);
    expect(bundle.hostId).toBe((await readFile(path.join(stateDir, "host-id"), "utf8")).trim());
    expect(bundle.hostId).not.toBe(os.hostname());
    expect(bundle.machine).toMatch(/^[0-9a-f]{16}$/);
    expect(text).not.toContain(os.userInfo().username);
  });

  it("never ships a path-like model name, and --hide-private-names hashes the rest the same on every machine", async () => {
    const rollouts = [
      { id: "path-model", at: "2026-03-10T15:00:00Z", output: 1_000, model: "/home/desktop/llm/private-weights.gguf" },
      { id: "custom-model", at: "2026-03-11T15:00:00Z", output: 2_000, model: "acme-finetune-7" },
    ];
    const desktop = await machine("desktop", rollouts, false);
    const laptop = await machine("laptop", rollouts, false);
    const plain = await desktop.collect();
    expect(plain).not.toContain("private-weights");
    expect(plain).toContain("acme-finetune-7");

    const [hiddenDesktop, hiddenLaptop] = [await desktop.collect(NOW, ["--hide-private-names"]), await laptop.collect(NOW, ["--hide-private-names"])];
    expect(hiddenDesktop).not.toContain("acme-finetune-7");
    const models = (text: string) => JSON.parse(text).records.map((r: { primaryModel: string }) => r.primaryModel).sort();
    expect(models(hiddenDesktop)).toEqual(models(hiddenLaptop));
    const { json } = await render(await tempDir("agentyear-render-"), { desktop: hiddenDesktop, laptop: hiddenLaptop });
    expect(json.summary!.totalTokens).toBe(2 * (2_000 + 3_000)); // each rollout also reads 1,000 input tokens
  });

  it("leaves other years' ledger rows out of a year's bundle", async () => {
    const desktop = await machine("desktop", [
      { id: "old-2025-session", at: "2025-06-10T15:00:00Z", output: 9_000 },
      { id: "new-2026-session", at: "2026-03-10T15:00:00Z", output: 4_000 },
    ], false);
    await desktop.snapshot();
    const bundle = JSON.parse(await desktop.collect());
    expect(bundle.records.map((r: { sessionId: string }) => r.sessionId)).toEqual(["new-2026-session"]);
  });

  it("adds both machines before totals: a shared session id counts on each, the shared account once", async () => {
    const { desktop, laptop } = await twoMachines();
    const dir = await tempDir("agentyear-render-");
    const [desktopRecap, laptopRecap] = [await desktop.recap(), await laptop.recap()];
    const accountTokens = tokensOf(desktopRecap, (p) => ACCOUNT_PROVIDERS.has(p));
    expect(accountTokens).toBeGreaterThan(0);
    expect(tokensOf(laptopRecap, (p) => ACCOUNT_PROVIDERS.has(p))).toBe(accountTokens);

    const { code, stderr, json } = await render(dir, { desktop: await desktop.collect(), laptop: await laptop.collect() }, [
      "--theme", "receipt", "--format", "story", "--hide-usd",
    ]);

    // No browser here: the JSON still carries the combined numbers.
    expect(code).toBe(1);
    expect(stderr).toContain("AGENTYEAR_BROWSER");
    expect(json.png).toBeNull();
    expect(json.partial).toBe(false);
    expect(json.possibleOverlap).toEqual([]);
    expect(json.sources.map((s) => [s.name, s.status])).toEqual([["desktop", "ok"], ["laptop", "ok"]]);
    expect(new Set(json.sources.map((s) => s.hostId)).size).toBe(2);
    expect(json.summary!.totalTokens).toBe(desktopRecap.totalTokens + laptopRecap.totalTokens - accountTokens);
    const codex = json.summary!.providers.find((p) => p.provider === "codex")!;
    expect(codex).toMatchObject({ sessionCount: 4, costUsd: null });
    expect(codex.totalTokens).toBe(tokensOf(desktopRecap, (p) => p === "codex") + tokensOf(laptopRecap, (p) => p === "codex"));
    expect(json.summary!.costUsd).toBeNull();
    expect(json.summary!.activeDays).toBe(desktopRecap.activeDays + 1); // Mar 12 is only on the laptop
  });

  it("counts two machines that share a synced agentyear home as two machines", async () => {
    const desktop = await machine("desktop", [{ id: "desktop-only", at: "2026-03-11T15:00:00Z", output: 7_000 }], true);
    const laptop = await machine("laptop", [{ id: "laptop-only", at: "2026-03-12T15:00:00Z", output: 3_000 }], true);
    const shared = path.join(await tempDir("agentyear-synced-"), "agentyear");
    await mkdir(shared);
    await writeFile(path.join(shared, "host-id"), "synced-host-id\n");
    desktop.env["AGENTYEAR_HOME"] = shared;
    laptop.env["AGENTYEAR_HOME"] = shared;
    const [desktopRecap, laptopRecap] = [await desktop.recap(), await laptop.recap()];
    const accountTokens = tokensOf(desktopRecap, (p) => ACCOUNT_PROVIDERS.has(p));

    const { json } = await render(await tempDir("agentyear-render-"), {
      desktop: await desktop.collect(), laptop: await laptop.collect(),
    });
    expect(json.sources.map((s) => s.status)).toEqual(["ok", "ok"]);
    expect(json.summary!.totalTokens).toBe(desktopRecap.totalTokens + laptopRecap.totalTokens - accountTokens);
  });

  it("keeps two machines with a copied host id apart and flags the overlap", async () => {
    const { desktop, laptop } = await twoMachines();
    const desktopBundle = JSON.parse(await desktop.collect());
    const laptopBundle = { ...JSON.parse(await laptop.collect()), hostId: desktopBundle.hostId };
    const [desktopRecap, laptopRecap] = [await desktop.recap(), await laptop.recap()];
    const accountTokens = tokensOf(desktopRecap, (p) => ACCOUNT_PROVIDERS.has(p));

    const { json } = await render(await tempDir("agentyear-render-"), {
      desktop: JSON.stringify(desktopBundle), laptop: JSON.stringify(laptopBundle),
    });
    expect(json.sources.map((s) => s.status)).toEqual(["ok", "ok"]);
    expect(json.possibleOverlap).toContainEqual(expect.objectContaining({ provider: "codex", sources: ["desktop", "laptop"] }));
    expect(json.summary!.totalTokens).toBe(desktopRecap.totalTokens + laptopRecap.totalTokens - accountTokens);
  });

  it("counts an account session split at different New Years on two hosts once, in one calendar", async () => {
    // 200 tokens at 03:00 UTC on Jan 1 (Dec 31 in Los Angeles) and 100 at 10:00 UTC: 300 real tokens.
    const utc = handBundle("utc-host", "UTC", "2026-12-06T12:00:00Z", [
      handRecord({ hostId: "utc-host", hostTimeZone: "UTC", sessionId: "acct-1", startedAtUtc: "2026-01-01T03:00:00Z", endedAtUtc: "2026-01-01T10:00:00Z", localDay: "2026-01-01", output: 300 }),
    ]);
    const la = handBundle("la-host", "America/Los_Angeles", "2026-12-05T12:00:00Z", [
      handRecord({ hostId: "la-host", hostTimeZone: "America/Los_Angeles", sessionId: "acct-1", startedAtUtc: "2026-01-01T03:00:00Z", localDay: "2025-12-31", output: 200 }),
      handRecord({ hostId: "la-host", hostTimeZone: "America/Los_Angeles", sessionId: "acct-1@2026", startedAtUtc: "2026-01-01T10:00:00Z", localDay: "2026-01-01", output: 100 }),
    ]);
    const { json } = await render(await tempDir("agentyear-render-"), { utc, la });
    expect(json.sources.map((s) => s.status)).toEqual(["ok", "ok"]);
    expect(json.summary!.totalTokens).toBe(300);
    expect(json.possibleOverlap).toEqual([]);
  });

  it("flags a session copied to another machine with fewer turns, and counts both copies", async () => {
    const desktop = await machine("desktop", [{ id: "synced", at: "2026-03-10T15:00:00Z", output: 5_000, laterTurnAt: "2026-03-10T16:00:00Z" }], false);
    const laptop = await machine("laptop", [{ id: "synced", at: "2026-03-10T15:00:00Z", output: 5_000 }], false);
    const { json } = await render(await tempDir("agentyear-render-"), { desktop: await desktop.collect(), laptop: await laptop.collect() });
    expect(json.possibleOverlap).toEqual([expect.objectContaining({ provider: "codex", sources: ["desktop", "laptop"], sessionCount: 1 })]);
    expect(json.summary!.totalTokens).toBe(3 * 6_000);
  });

  it("counts a machine collected twice once, keeping its newest collection", async () => {
    const { desktop, laptop } = await twoMachines();
    const dir = await tempDir("agentyear-render-");
    const first = await desktop.collect(new Date("2026-12-01T00:00:00Z"));
    await desktop.addRollout({ id: "after-first-collect", at: "2026-12-02T15:00:00Z", output: 11_000 });
    const second = await desktop.collect();
    const laptopBundle = await laptop.collect();
    const once = await render(dir, { desktop: second, laptop: laptopBundle });
    const twice = await render(dir, { desktop: second, early: first, laptop: laptopBundle });
    const firstOnly = await render(dir, { early: first, laptop: laptopBundle });

    expect(twice.json.summary).toEqual(once.json.summary);
    expect(twice.json.summary!.totalTokens).toBe(firstOnly.json.summary!.totalTokens + 12_000);
    expect(twice.json.sources.map((s) => [s.name, s.status])).toEqual([
      ["desktop", "ok"], ["early", "superseded"], ["laptop", "ok"],
    ]);
    expect(twice.json.partial).toBe(false);
  });

  it("marks a missing or unreadable machine as partial instead of counting it as zero", async () => {
    const { desktop } = await twoMachines();
    const dir = await tempDir("agentyear-render-");
    const desktopRecap = await desktop.recap();
    const bundle = JSON.parse(await desktop.collect());
    const { json } = await render(dir, {
      desktop: JSON.stringify(bundle),
      laptop: "",
      wrongFormat: JSON.stringify({ ...bundle, format: "something-else" }),
      newerVersion: JSON.stringify({ ...bundle, version: 2 }),
    }, ["--from", `gone=${path.join(dir, "never-written.json")}`]);

    expect(json.partial).toBe(true);
    expect(json.sources.map((s) => [s.name, s.status])).toEqual([
      ["desktop", "ok"], ["laptop", "missing"], ["wrongFormat", "invalid"], ["newerVersion", "invalid"], ["gone", "missing"],
    ]);
    expect(json.sources.find((s) => s.name === "newerVersion")!.reason).toMatch(/version 2/);
    expect(json.summary!.totalTokens).toBe(desktopRecap.totalTokens);
  });

  it("rejects an oversized file or a bundle with too many records as invalid before reading it", async () => {
    const { desktop } = await twoMachines();
    const dir = await tempDir("agentyear-render-");
    const bundle = JSON.parse(await desktop.collect());
    const huge = path.join(dir, "huge.json");
    await writeFile(huge, Buffer.alloc(64 * 1024 * 1024 + 1, 0x20));
    const { json } = await render(dir, {
      desktop: JSON.stringify(bundle),
      crowded: JSON.stringify({ ...bundle, records: new Array(200_001).fill(0) }),
    }, ["--from", `huge=${huge}`]);
    expect(json.sources.map((s) => [s.name, s.status])).toEqual([["desktop", "ok"], ["crowded", "invalid"], ["huge", "invalid"]]);
    expect(json.sources.find((s) => s.name === "crowded")!.reason).toMatch(/too many records/);
    expect(json.sources.find((s) => s.name === "huge")!.reason).toMatch(/larger than 64 MB/);
    expect(json.partial).toBe(true);
  });

  it("marks a bundle with an impossible date or malformed daily attribution invalid", async () => {
    const { desktop } = await twoMachines();
    const bundle = JSON.parse(await desktop.collect());
    const withRecord = (change: Record<string, unknown>) =>
      JSON.stringify({ ...bundle, records: [{ ...bundle.records[0], ...change }, ...bundle.records.slice(1)] });
    const { json } = await render(await tempDir("agentyear-render-"), {
      desktop: JSON.stringify(bundle),
      feb30: withRecord({ localDay: "2026-02-30" }),
      badDays: withRecord({ dailyTokens: { "2026-03-10": "many" } }),
      dayFeb30: withRecord({ dailyTokens: { "2026-02-30": 1 } }),
      tooMany: withRecord({ dailyTokens: { "2026-03-10": 1e12 } }),
    });
    expect(json.sources.map((s) => [s.name, s.status])).toEqual([
      ["desktop", "ok"], ["feb30", "invalid"], ["badDays", "invalid"], ["dayFeb30", "invalid"], ["tooMany", "invalid"],
    ]);
  });

  it("marks a source collected for another year invalid instead of counting it", async () => {
    const { desktop, laptop } = await twoMachines();
    const desktopRecap = await desktop.recap();
    const { json } = await render(await tempDir("agentyear-render-"), {
      desktop: await desktop.collect(),
      laptop: JSON.stringify({ ...JSON.parse(await laptop.collect()), year: 2025 }),
    }, ["--year", "2026"]);
    expect(json.partial).toBe(true);
    expect(json.sources.map((s) => [s.name, s.status])).toEqual([["desktop", "ok"], ["laptop", "invalid"]]);
    expect(json.sources[1]!.reason).toMatch(/collected for 2025, not 2026/);
    expect(json.summary!.totalTokens).toBe(desktopRecap.totalTokens);
  });

  it("renders no card when no source can be read", async () => {
    const dir = await tempDir("agentyear-render-");
    const { code, json } = await render(dir, { laptop: "{\"format\":\"agentyear-collect\",\"version\":1}" });
    expect(code).toBe(1);
    expect(json).toMatchObject({ png: null, partial: true, summary: null });
  });
});

const browserPath = await findBrowser(process.env);

// Windows cannot spawn a script without a shell, so the hanging fake browser is POSIX only.
describe.skipIf(process.platform === "win32")("render with a browser that never answers", () => {
  it("gives up at the deadline, stops the browser and removes its profile", async () => {
    const { desktop } = await twoMachines();
    const report = await desktop.recap();
    const fake = path.join(await tempDir("agentyear-fake-browser-"), "browser");
    await writeFile(fake, "#!/bin/sh\nexec sleep 60\n", { mode: 0o755 });
    const before = new Set(await readdir(os.tmpdir()));
    const started = Date.now();
    await expect(exportStudioPng({
      report, namesHidden: false, browserPath: fake, out: { dir: await tempDir("agentyear-render-") },
      view: "persona", format: "story", theme: "receipt", hideUsd: true, timeoutMs: 500,
    })).rejects.toThrow(/Timed out/);
    expect(Date.now() - started).toBeLessThan(5_000);
    const left = (await readdir(os.tmpdir())).filter((name) => !before.has(name) && name.startsWith("agentyear-browser-"));
    expect(left).toEqual([]);
  }, 60_000);
});

describe.skipIf(browserPath === null)("render with a headless browser", () => {
  it("drives the browser over a pipe and never opens a DevTools port", async () => {
    const { desktop } = await twoMachines();
    const dir = await tempDir("agentyear-render-");
    const before = new Set(await readdir(os.tmpdir()));
    let sawPort = false;
    let done = false;
    const watch = (async () => {
      while (!done) {
        for (const name of await readdir(os.tmpdir())) {
          if (before.has(name) || !name.startsWith("agentyear-browser-")) continue;
          if (await access(path.join(os.tmpdir(), name, "DevToolsActivePort")).then(() => true, () => false)) sawPort = true;
        }
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
    })();
    const rendered = await render(dir, { desktop: await desktop.collect() }, ["--out", path.join(dir, "card.png")], { AGENTYEAR_BROWSER: browserPath! });
    done = true;
    await watch;
    expect(rendered.code).toBe(0);
    expect(sawPort).toBe(false);
  }, 120_000);

  it.each([
    { theme: "receipt", format: "story", hidePrivateNamesFlag: false },
    { theme: "terminal", format: "horizontal", hidePrivateNamesFlag: true },
  ])("saves the same PNG bytes Studio's Download PNG button saves ($theme $format)", async ({ theme, format, hidePrivateNamesFlag }) => {
    const { desktop, laptop } = await twoMachines();
    const dir = await tempDir("agentyear-render-");
    const bundles = { desktop: await desktop.collect(), laptop: await laptop.collect() };
    const out = path.join(dir, "card.png");
    const rendered = await render(dir, bundles, [
      "--theme", theme, "--format", format, "--hide-usd",
      ...(hidePrivateNamesFlag ? ["--hide-private-names"] : []),
      "--out", out,
    ], { AGENTYEAR_BROWSER: browserPath! });
    expect(rendered.stderr).toBe("");
    expect(rendered.code).toBe(0);
    expect(rendered.json.png).toBe(out);
    const cliBytes = await readFile(out);
    expect(cliBytes.subarray(1, 4).toString("latin1")).toBe("PNG");

    // The same report, opened in Studio and downloaded the way a person does it.
    const combined = combineCollections(Object.entries(bundles).map(([name, text]) => {
      const parsed = parseCollectBundle(text);
      if (!parsed.ok) throw new Error(parsed.reason);
      return { name, status: "ok" as const, bundle: parsed.bundle };
    }));
    const aggregated = aggregateRecap({
      year: 2026, hostTimeZone: ZONE, sessions: combined.sessions, coverage: combined.coverage, generatedAtUtc: NOW.toISOString(),
    });
    const report = hidePrivateNamesFlag ? hidePrivateNames(aggregated) : aggregated;
    const studio = await startStudioServer({ report, namesHidden: hidePrivateNamesFlag });
    const browser = await chromium.launch({ executablePath: browserPath!, headless: true });
    try {
      const page = await browser.newPage({ acceptDownloads: true });
      await page.goto(studio.url);
      await page.locator("#btn-download-png:not([disabled])").waitFor();
      await page.click(`#btn-${format}`);
      await page.click("#btn-hide-usd");
      await page.selectOption("#theme-picker", theme);
      const [download] = await Promise.all([page.waitForEvent("download"), page.click("#btn-download-png")]);
      const studioFile = path.join(dir, "studio.png");
      await download.saveAs(studioFile);
      const studioBytes = await readFile(studioFile);
      if (!cliBytes.equals(studioBytes)) {
        // Say what differs, so a platform-only mismatch can be diagnosed from the CI log.
        const diff = await page.evaluate(`(async ([a, b]) => {
          const decode = async (b64) => {
            const bitmap = await createImageBitmap(new Blob([Uint8Array.from(atob(b64), (ch) => ch.charCodeAt(0))], { type: "image/png" }));
            const ctx = new OffscreenCanvas(bitmap.width, bitmap.height).getContext("2d");
            ctx.drawImage(bitmap, 0, 0);
            return { w: bitmap.width, h: bitmap.height, data: ctx.getImageData(0, 0, bitmap.width, bitmap.height).data };
          };
          const [x, y] = [await decode(a), await decode(b)];
          if (x.w !== y.w || x.h !== y.h) return { cli: [x.w, x.h], studio: [y.w, y.h] };
          let count = 0, maxDelta = 0, minX = x.w, minY = x.h, maxX = -1, maxY = -1;
          for (let i = 0; i < x.data.length; i += 4) {
            let d = 0;
            for (let k = 0; k < 4; k++) d = Math.max(d, Math.abs(x.data[i + k] - y.data[i + k]));
            if (d === 0) continue;
            count++;
            maxDelta = Math.max(maxDelta, d);
            const p = i / 4, px = p % x.w, py = Math.floor(p / x.w);
            minX = Math.min(minX, px); maxX = Math.max(maxX, px); minY = Math.min(minY, py); maxY = Math.max(maxY, py);
          }
          return { size: [x.w, x.h], count, maxDelta, bbox: [minX, minY, maxX, maxY] };
        })(${JSON.stringify([cliBytes.toString("base64"), studioBytes.toString("base64")])})`);
        throw new Error(`PNG mismatch (cli ${cliBytes.length} B, studio ${studioBytes.length} B, browser ${browser.version()}): ${JSON.stringify(diff)}`);
      }
    } finally {
      await browser.close();
      await studio.close();
    }
  }, 120_000);
});
