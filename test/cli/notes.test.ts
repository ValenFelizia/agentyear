import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, it } from "vitest";
import { runCli } from "../../src/cli.js";
import type { RecapReport } from "../../src/domain/types.js";

const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function fixture() {
  const homeDir = await mkdtemp(path.join(os.tmpdir(), "agentyear-notes-"));
  tempDirs.push(homeDir);
  const codexDir = path.join(homeDir, "codex", "sessions");
  const claudeDir = path.join(homeDir, "claude", "projects", "fixture");
  const agentyearHome = path.join(homeDir, "agentyear");
  await mkdir(codexDir, { recursive: true });
  await mkdir(claudeDir, { recursive: true });
  await mkdir(path.join(homeDir, "opencode"));

  async function run(args: string[]) {
    let output = "";
    expect(await runCli(args, {
      homeDir,
      env: {
        CODEX_HOME: path.join(homeDir, "codex"),
        CLAUDE_CONFIG_DIR: path.join(homeDir, "claude"),
        OPENCODE_DATA_DIR: path.join(homeDir, "opencode"),
        AGENTYEAR_HOME: agentyearHome,
      },
      hostTimeZone: "UTC",
      now: new Date("2026-12-06T12:00:00Z"),
      stdout: (text) => { output += text; },
      stderr: () => {},
      isTTY: false,
    })).toBe(0);
    return output;
  }
  async function ledgerFile(month: string) {
    const host = (await readFile(path.join(agentyearHome, "host-id"), "utf8")).trim();
    return path.join(agentyearHome, "ledger", "v1", host, `${month}.jsonl`);
  }
  return {
    run,
    ledgerFile,
    recap: async (): Promise<RecapReport> => JSON.parse(await run(["--json", "--year", "2026"])),
    summary: () => run(["--no-open", "--year", "2026"]),
    async codex(id: string, at: string, output: number) {
      await writeFile(path.join(codexDir, `${id}.jsonl`), [
        { timestamp: at, type: "session_meta", payload: { id, cwd: "/private/synthetic-repo", model: "gpt-5-codex", source: "vscode" } },
        { timestamp: at, type: "event_msg", payload: { type: "token_count", info: { last_token_usage: { input_tokens: 0, output_tokens: output } } } },
      ].map((line) => JSON.stringify(line)).join("\n"));
      return path.join(codexDir, `${id}.jsonl`);
    },
    /** A transcript the Claude adapter cannot parse, which marks its coverage partial. */
    damagedClaude: () => writeFile(path.join(claudeDir, "damaged.jsonl"), "{not json\n"),
    /** A null model leaves the turn without one, as old transcripts do. */
    async claude(id: string, at: string, output: number, model: string | null = "claude-sonnet-4-6") {
      await writeFile(path.join(claudeDir, `${id}.jsonl`), JSON.stringify({
        type: "assistant",
        sessionId: id,
        timestamp: at,
        message: { id: `msg-${id}`, ...(model === null ? {} : { model }), usage: { input_tokens: 0, output_tokens: output } },
      }));
    },
  };
}

it("counts each local date with two or more agents once, and keeps the note off a Conductor's card", async () => {
  const ctx = await fixture();
  // Six weekdays in June with both agents, two sessions of Codex on the first.
  for (const day of ["01", "02", "03", "04", "05", "08"]) {
    await ctx.codex(`codex-${day}`, `2026-06-${day}T10:00:00Z`, 5_000);
    await ctx.claude(`claude-${day}`, `2026-06-${day}T15:00:00Z`, 5_000);
  }
  await ctx.codex("codex-01-again", "2026-06-01T18:00:00Z", 5_000);
  // And a day with one agent only.
  await ctx.codex("codex-09", "2026-06-09T10:00:00Z", 5_000);

  const report = await ctx.recap();
  expect(report.persona.id).toBe("multi-agent-conductor");
  expect(report.notes).toEqual([
    expect.objectContaining({ id: "multi-agent-days", value: 6, line: expect.stringMatching(/^You used 2 or more agents on 6 days\./) }),
  ]);
  // The Conductor's own line already says it.
  expect(report.selectedNote).toBeNull();
  expect(await ctx.summary()).toContain("Notes\n  You used 2 or more agents on 6 days.");
});

async function concentratedJune() {
  const ctx = await fixture();
  // Ten weekdays in June: eight quiet ones and two big ones.
  const quiet = ["01", "02", "03", "04", "05", "08", "09", "10"];
  for (const day of quiet) await ctx.codex(`quiet-${day}`, `2026-06-${day}T10:00:00Z`, 1_000);
  await ctx.codex("big-11", "2026-06-11T10:00:00Z", 100_000);
  await ctx.codex("big-12", "2026-06-12T10:00:00Z", 100_000);
  return ctx;
}

it("finds the fewest days holding half the usage, and says dated once some usage has no day", async () => {
  const ctx = await concentratedJune();

  const report = await ctx.recap();
  expect(report.persona.id).toBe("loyalist");
  expect(report.notes.map((note) => note.id)).toEqual(["peak-vs-typical", "model-loyalty", "concentration"]);
  expect(report.notes.find((note) => note.id === "concentration")).toMatchObject({
    value: 2,
    line: "Just 2 days accounted for at least half your token usage.",
  });
  // Loyalist already names its share, so the peak note goes on the card.
  expect(report.selectedNote).toMatchObject({
    id: "peak-vs-typical",
    value: 100,
    line: "Jun 11, your busiest day, ran 100× a typical one. What happened there?",
  });
  expect(await ctx.summary()).toContain("  Just 2 days accounted for at least half your token usage.");

  // A March session archived before daily detail existed has no day.
  const legacy = await ctx.codex("legacy", "2026-03-10T10:00:00Z", 1_000_000);
  await ctx.run(["snapshot", "--quiet"]);
  const ledger = await ctx.ledgerFile("2026-03");
  const rows = (await readFile(ledger, "utf8")).trim().split("\n").map((row) => JSON.parse(row));
  await writeFile(ledger, rows.map(({ dailyTokens: _dropped, ...row }) => JSON.stringify(row)).join("\n") + "\n");
  await rm(legacy);

  const withLegacy = await ctx.recap();
  expect(withLegacy.dailyAttribution.unattributedTokens).toBe(1_000_000);
  // A busier day could hide in the undated usage, so the peak is only the busiest seen.
  expect(withLegacy.notes.find((note) => note.id === "peak-vs-typical")?.line).toBe(
    "Jun 11, your busiest observed day, ran 100× a typical one. What happened there?",
  );
  expect(withLegacy.notes.find((note) => note.id === "concentration")).toMatchObject({
    value: 2,
    line: "Just 2 days accounted for at least half your dated token usage.",
  });
});

it("says no model passed a share only when nearly all output names its model", async () => {
  const ctx = await fixture();
  // Five models with a fifth of the output each.
  for (const [i, day] of ["01", "08", "15", "22", "29"].entries()) {
    await ctx.claude(`model-${i}`, `2026-06-${day}T10:00:00Z`, 8_000, `claude-model-${i}`);
  }
  expect((await ctx.recap()).notes.find((note) => note.id === "model-hopper")).toMatchObject({
    value: 5,
    line: "5 models tried, none above 20% of your output. A true sampler.",
  });

  // Now 60% of output names no model, and could all be one.
  await ctx.claude("unnamed", "2026-07-06T10:00:00Z", 60_000, null);
  const report = await ctx.recap();
  expect(report.models.find((m) => m.model === "unknown")).toBeUndefined();
  expect(report.models.reduce((sum, model) => sum + model.share, 0)).toBeCloseTo(0.4);
  expect(report.notes.map((note) => note.id)).not.toContain("model-hopper");
});

it("puts the model fact on a Loyalist card whose line names an agent", async () => {
  const ctx = await fixture();
  // Codex writes 90% of the output, all with one model; Claude writes the rest.
  for (const day of ["01", "03", "05", "09", "11", "15", "17", "19", "23"]) {
    await ctx.codex(`codex-${day}`, `2026-06-${day}T10:00:00Z`, 10_000);
  }
  await ctx.claude("claude-25", "2026-06-25T10:00:00Z", 10_000);

  const report = await ctx.recap();
  expect(report.persona).toMatchObject({ id: "loyalist", line: "Codex wrote 90% of your output." });
  expect(report.selectedNote).toMatchObject({
    id: "model-loyalty",
    line: "90% of your output came from gpt-5-codex. You know what you like.",
  });
});

it("says dated when a source was read only in part", async () => {
  const ctx = await concentratedJune();
  await ctx.damagedClaude();

  const report = await ctx.recap();
  expect(report.hasPartialCoverage).toBe(true);
  expect(report.dailyAttribution.unattributedTokens).toBe(0);
  expect(report.notes.find((note) => note.id === "concentration")?.line).toBe(
    "Just 2 days accounted for at least half your dated token usage.",
  );
});
