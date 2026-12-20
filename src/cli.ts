#!/usr/bin/env node
import { realpathSync } from "node:fs";
import { readFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createInterface } from "node:readline/promises";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { readClaudeSubscription } from "./adapters/claudeAccount.js";
import { listCheckedAdapterLocations } from "./adapters/locations.js";
import { scanAllAdapters, scanCodexQuota } from "./adapters/registry.js";
import { startProgress } from "./terminal/progress.js";
import { aggregateRecap } from "./domain/aggregate.js";
import { createDemoReport, DEMO_YEAR } from "./domain/demo.js";
import { parseGuess, type QuizGuess } from "./domain/quiz.js";
import { buildQuotaReport } from "./domain/quota.js";
import { hidePrivateNames } from "./domain/privateNames.js";
import {
  hashWorkspacePath,
  MAX_TARGET_YEAR as MAX_YEAR,
  MIN_TARGET_YEAR as MIN_YEAR,
  resolveTargetYear,
} from "./domain/normalize.js";
import { PROVIDER_IDS, type RecapReport } from "./domain/types.js";
import { collectActivityByDay } from "./domain/sessionRuns.js";
import {
  planKeepChanges,
  runKeep,
  runKeepUninstall,
  runSnapshot,
  currentHookLauncher,
  resolveKeepHook,
  type HookLauncher,
  type PlannedFileChange,
} from "./ledger/keep.js";
import { plansConfigFile, readConfirmedPlans } from "./ledger/plans.js";
import { readPackageVersion } from "./version.js";
import {
  readLedgerSessions,
  resolveAgentyearHome,
} from "./ledger/store.js";
import {
  openBrowser,
  startDetachedStudioServer,
  startStudioServer,
} from "./studio/server.js";
import {
  STUDIO_FORMATS,
  STUDIO_THEMES,
  STUDIO_VIEWS,
  type StudioFormat,
  type StudioTheme,
  type StudioView,
} from "./studio/browser.js";
import { runCollect, runRender } from "./collect/commands.js";
import { getMachineIdentity } from "./collect/machine.js";
import { MAX_BUNDLE_BYTES } from "./collect/bundle.js";
import {
  renderEmptyGuidance,
  renderTerminalSummary,
  sanitizeWarning,
} from "./terminal/render.js";
import { renderQuotaReport } from "./terminal/quota.js";

export { sanitizeWarning };

const DEFAULT_IDLE_TIMEOUT_MS = 10 * 60_000;
const EXIT_CONFIRMATION_REQUIRED = 2;
const EXIT_INVALID_USAGE = 2;

const GUESS_AGENTS = PROVIDER_IDS.join(", ").replace(/(.{1,48},) (?=.{12})/g, "$1\n                     ");

const USAGE_TEXT = [
  "Usage: agentyear [command] [options]",
  "",
  "Commands:",
  "  (default)          Scan local history, print summary, and open browser studio",
  "  keep               Configure retention settings and archive sessions to local ledger",
  "  snapshot           Incrementally archive current sessions into local ledger",
  "  quota              Estimate what a full week of your Codex plan is worth at API prices",
  "  collect            Print this machine's usage as JSON for render (no browser needed)",
  "  render             Combine collected machines and save the Studio card as a PNG",
  "",
  "Recap options:",
  "  -y, --year <YYYY>  Target recap year (defaults to previous year in January)",
  "      --json         Print RecapReport JSON to stdout and exit",
  "      --no-open      Print terminal summary without starting browser studio",
  "      --demo         Run on bundled sample data instead of local history. Reads and",
  "                     writes no agent history, ledger, or plans; defaults to sample",
  "                     year 2026, or generates the sample year for --year. Cannot be",
  "                     combined with keep, snapshot, quota, collect, or render",
  "      --guess <time,model,agent>",
  "                     Bet before the reveal. Three comma-separated values:",
  "                     time (morning, afternoon, evening, night), model (opus,",
  "                     sonnet, haiku, fable, gpt, gemini, grok, other), agent",
  `                     (${GUESS_AGENTS}).`,
  "                     skip is allowed in any position. Example: --guess night,opus,claude",
  "      --hide-private-names",
  "                     Replace model and tool names agentyear does not recognize",
  "                     with aliases like \"Custom model 1\" in all output",
  "",
  "Keep options:",
  "      --dry-run      Show planned changes without modifying any files",
  "      --yes          Apply planned settings changes without interactive prompt",
  "      --no-hook      Skip the Claude Code SessionEnd hook; only snapshot what is on disk now",
  "      --raise-retention Also raise retention settings (keeps full Claude Code transcripts)",
  "      --uninstall    Revert settings and remove hook without deleting the ledger",
  "",
  "Snapshot options:",
  "  -q, --quiet        Suppress output on success (for session-end hooks)",
  "  -y, --year <YYYY>  Limit snapshot scan to a single calendar year",
  "",
  "Quota options:",
  "      --json         Print the quota report as JSON",
  "",
  "Collect options:",
  "  -y, --year <YYYY>  Recap year to collect",
  "      --hide-private-names",
  "                     Replace model and tool names agentyear does not recognize with a hash",
  "                     (path-like names are always replaced)",
  "",
  "Render options:",
  "      --from [name=]<file>",
  "                     A file printed by `agentyear collect`; repeat per machine, - reads stdin",
  "      --view <persona|numbers|api-cost>   Card view (default persona)",
  "      --format <horizontal|story>         Card format (default horizontal)",
  "      --theme <poster|receipt|trading-card|terminal|boring-v0>",
  "                     Card theme (default poster)",
  "      --hide-usd     Leave dollar amounts off the card and the printed summary",
  "      --hide-private-names",
  "                     Alias model and tool names agentyear does not recognize",
  "      --out <file>   PNG path (default: Studio's file name in the current directory)",
  "  -y, --year <YYYY>  Recap year (defaults to the year the files were collected for)",
  "  Set AGENTYEAR_BROWSER to a Chrome, Edge or Chromium executable to choose the browser.",
  "",
  "Global options:",
  "  -h, --help         Show this help message",
  "  -v, --version      Show version",
  "",
].join("\n");

export type CliCommand = "recap" | "keep" | "snapshot" | "quota" | "collect" | "render";

export interface CliIo {
  readonly env: NodeJS.ProcessEnv;
  readonly homeDir: string;
  readonly platform?: NodeJS.Platform | undefined;
  readonly stdout: (text: string) => void;
  readonly stderr: (text: string) => void;
  readonly isTTY: boolean;
  readonly isStdinTTY?: boolean | undefined;
  readonly now?: Date | undefined;
  readonly hostTimeZone?: string | undefined;
  readonly openLaunchFile?: ((launchFile: string) => void) | undefined;
  readonly keepAlive?: boolean | undefined;
  readonly confirm?: ((prompt: string) => Promise<boolean>) | undefined;
  readonly hookLauncher?: HookLauncher | undefined;
  readonly readStdin?: (() => Promise<string>) | undefined;
  readonly cwd?: string | undefined;
}

export interface ParsedCliArgs {
  readonly command: CliCommand;
  readonly year: number | undefined;
  readonly json: boolean;
  readonly noOpen: boolean;
  readonly demo: boolean;
  readonly hidePrivateNames: boolean;
  readonly dryRun: boolean;
  readonly yes: boolean;
  readonly noHook: boolean;
  readonly raiseRetention: boolean;
  readonly uninstall: boolean;
  readonly quiet: boolean;
  readonly help: boolean;
  readonly version: boolean;
  readonly from: readonly string[];
  readonly view: StudioView;
  readonly format: StudioFormat;
  readonly theme: StudioTheme;
  readonly hideUsd: boolean;
  readonly out: string | undefined;
  /** Parsed `--guess`, or null when the flag was not passed. */
  readonly guess: QuizGuess | null;
}

function parseChoice<T extends string>(flag: string, raw: unknown, choices: readonly T[], fallback: T): T {
  if (raw === undefined) return fallback;
  if (typeof raw === "string" && (choices as readonly string[]).includes(raw)) return raw as T;
  throw new Error(`Invalid --${flag} "${String(raw)}": expected one of ${choices.join(", ")}.`);
}

function parseYearOption(raw: string): number {
  const trimmed = raw.trim();
  if (!/^\d{4}$/.test(trimmed)) {
    throw new Error(
      `Invalid --year "${raw}": expected a 4-digit year between ${MIN_YEAR} and ${MAX_YEAR}.`,
    );
  }
  const parsedYear = Number.parseInt(trimmed, 10);
  if (
    !Number.isSafeInteger(parsedYear) ||
    parsedYear < MIN_YEAR ||
    parsedYear > MAX_YEAR
  ) {
    throw new Error(
      `Invalid --year "${raw}": must be between ${MIN_YEAR} and ${MAX_YEAR}.`,
    );
  }
  return parsedYear;
}

export function parseCliArgs(argv: readonly string[]): ParsedCliArgs {
  let command: CliCommand = "recap";
  let rest = [...argv];

  const first = rest[0];
  if (first !== undefined && !first.startsWith("-")) {
    if (first === "keep" || first === "snapshot" || first === "quota" || first === "collect" || first === "render") {
      command = first;
      rest = rest.slice(1);
    } else {
      throw new Error(`Unknown command "${first}". Run \`agentyear --help\` for usage.`);
    }
  }

  let parsed: {
    readonly values: Record<string, string | boolean | string[] | undefined>;
  };

  try {
    if (command === "keep") {
      parsed = parseArgs({
        args: rest,
        strict: true,
        allowPositionals: false,
        options: {
          "dry-run": { type: "boolean", default: false },
          yes: { type: "boolean", default: false },
          hook: { type: "boolean", default: false },
          "no-hook": { type: "boolean", default: false },
          "raise-retention": { type: "boolean", default: false },
          uninstall: { type: "boolean", default: false },
          demo: { type: "boolean", default: false },
          help: { type: "boolean", short: "h", default: false },
          version: { type: "boolean", short: "v", default: false },
        },
      });
    } else if (command === "snapshot") {
      parsed = parseArgs({
        args: rest,
        strict: true,
        allowPositionals: false,
        options: {
          quiet: { type: "boolean", short: "q", default: false },
          year: { type: "string", short: "y" },
          demo: { type: "boolean", default: false },
          help: { type: "boolean", short: "h", default: false },
          version: { type: "boolean", short: "v", default: false },
        },
      });
    } else if (command === "quota") {
      parsed = parseArgs({
        args: rest,
        strict: true,
        allowPositionals: false,
        options: {
          json: { type: "boolean", default: false },
          demo: { type: "boolean", default: false },
          help: { type: "boolean", short: "h", default: false },
          version: { type: "boolean", short: "v", default: false },
        },
      });
    } else if (command === "collect") {
      parsed = parseArgs({
        args: rest,
        strict: true,
        allowPositionals: false,
        options: {
          year: { type: "string", short: "y" },
          "hide-private-names": { type: "boolean", default: false },
          demo: { type: "boolean", default: false },
          help: { type: "boolean", short: "h", default: false },
          version: { type: "boolean", short: "v", default: false },
        },
      });
    } else if (command === "render") {
      parsed = parseArgs({
        args: rest,
        strict: true,
        allowPositionals: false,
        options: {
          from: { type: "string", multiple: true },
          view: { type: "string" },
          format: { type: "string" },
          theme: { type: "string" },
          "hide-usd": { type: "boolean", default: false },
          "hide-private-names": { type: "boolean", default: false },
          out: { type: "string" },
          year: { type: "string", short: "y" },
          demo: { type: "boolean", default: false },
          help: { type: "boolean", short: "h", default: false },
          version: { type: "boolean", short: "v", default: false },
        },
      });
    } else {
      parsed = parseArgs({
        args: rest,
        strict: true,
        allowPositionals: false,
        options: {
          year: { type: "string", short: "y" },
          json: { type: "boolean", default: false },
          "no-open": { type: "boolean", default: false },
          demo: { type: "boolean", default: false },
          "hide-private-names": { type: "boolean", default: false },
          guess: { type: "string" },
          help: { type: "boolean", short: "h", default: false },
          version: { type: "boolean", short: "v", default: false },
        },
      });
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(message);
  }

  const rawYear = parsed.values["year"];
  const year = typeof rawYear === "string" ? parseYearOption(rawYear) : undefined;
  const rawGuess = parsed.values["guess"];
  const guess = typeof rawGuess === "string" ? parseGuess(rawGuess) : null;

  return {
    command,
    year,
    json: Boolean(parsed.values["json"]),
    noOpen: Boolean(parsed.values["no-open"]),
    demo: Boolean(parsed.values["demo"]),
    hidePrivateNames: Boolean(parsed.values["hide-private-names"]),
    dryRun: Boolean(parsed.values["dry-run"]),
    yes: Boolean(parsed.values["yes"]),
    noHook: Boolean(parsed.values["no-hook"]),
    raiseRetention: Boolean(parsed.values["raise-retention"]),
    uninstall: Boolean(parsed.values["uninstall"]),
    quiet: Boolean(parsed.values["quiet"]),
    help: Boolean(parsed.values["help"]),
    version: Boolean(parsed.values["version"]),
    from: (parsed.values["from"] as string[] | undefined) ?? [],
    view: parseChoice("view", parsed.values["view"], STUDIO_VIEWS, "persona"),
    format: parseChoice("format", parsed.values["format"], STUDIO_FORMATS, "horizontal"),
    theme: parseChoice("theme", parsed.values["theme"], STUDIO_THEMES, "poster"),
    hideUsd: Boolean(parsed.values["hide-usd"]),
    out: typeof parsed.values["out"] === "string" ? parsed.values["out"] : undefined,
    guess,
  };
}

function waitForShutdown(serverClosed: Promise<void>): Promise<void> {
  return new Promise<void>((resolve) => {
    let settled = false;
    const finish = (): void => {
      if (settled) {
        return;
      }
      settled = true;
      process.off("SIGINT", finish);
      process.off("SIGTERM", finish);
      resolve();
    };
    process.once("SIGINT", finish);
    process.once("SIGTERM", finish);
    void serverClosed.then(finish);
  });
}

async function readExistingHostId(agentyearHome: string): Promise<string | null> {
  try {
    const raw = (await readFile(path.join(agentyearHome, "host-id"), "utf8")).trim();
    return raw.length > 0 ? raw : null;
  } catch {
    return null;
  }
}

/** This machine's host id: the ledger's, else a hash of the hostname, never the raw hostname. */
async function resolveHostId(agentyearHome: string): Promise<string> {
  return (await readExistingHostId(agentyearHome)) ?? hashWorkspacePath(os.hostname()) ?? "local";
}

async function scanLocalYear(options: {
  readonly env: NodeJS.ProcessEnv;
  readonly homeDir: string;
  readonly hostTimeZone: string;
  readonly agentyearHome: string;
  readonly year: number;
  /**
   * Records keep the ledger's host id so they dedupe against its rows. Without
   * one, collect uses the machine-local id: hostnames can repeat.
   */
  readonly machineHostId: string | null;
}): Promise<{ readonly hostId: string; readonly scanned: Awaited<ReturnType<typeof scanAllAdapters>> }> {
  const hostId = options.machineHostId === null
    ? await resolveHostId(options.agentyearHome)
    : (await readExistingHostId(options.agentyearHome)) ?? options.machineHostId;
  // Ledger files are keyed by start month, so an earlier file can contain activity in the recap year.
  const ledgerSessions = await readLedgerSessions(options.agentyearHome);
  const scanned = await scanAllAdapters({
    env: options.env,
    homeDir: options.homeDir,
    sinceUtcMs: Date.UTC(options.year - 1, 11, 30),
    untilUtcMs: Date.UTC(options.year + 1, 0, 2),
    hostId,
    hostTimeZone: options.hostTimeZone,
    ledgerSessions,
  });
  return { hostId, scanned };
}

/** Reads stdin, stopping once it passes the bundle size ceiling so render can reject it without holding it all. */
async function readProcessStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of process.stdin) {
    const buffer = typeof chunk === "string" ? Buffer.from(chunk) : chunk as Buffer;
    chunks.push(buffer);
    size += buffer.length;
    if (size > MAX_BUNDLE_BYTES) break;
  }
  return Buffer.concat(chunks).toString("utf8");
}

async function promptInteractiveConfirm(question: string): Promise<boolean> {
  const rl = createInterface({
    input: process.stdin,
    output: process.stdout,
  });
  try {
    const answer = (await rl.question(`${question} [y/N] `)).trim().toLowerCase();
    return answer === "y" || answer === "yes";
  } finally {
    rl.close();
  }
}

const MAX_PRINTED_WARNINGS = 20;

function writeWarnings(
  warnings: readonly string[],
  homeDir: string,
  stderr: (text: string) => void,
): void {
  if (warnings.length === 0) {
    return;
  }
  const lines = warnings
    .slice(0, MAX_PRINTED_WARNINGS)
    .map((warning) => `agentyear: warning: ${sanitizeWarning(warning, homeDir)}`);
  if (warnings.length > MAX_PRINTED_WARNINGS) {
    lines.push(
      `agentyear: warning: ...and ${warnings.length - MAX_PRINTED_WARNINGS} more`,
    );
  }
  stderr(`${lines.join("\n")}\n`);
}

function formatPlannedChanges(
  changes: readonly PlannedFileChange[],
  options: { readonly hook: boolean; readonly raiseRetention: boolean },
): string {
  const unprotected = !options.hook && !options.raiseRetention
    ? [
        "",
        "Without the hook, only the sessions on disk now are saved. Claude Code deletes",
        "sessions after 30 days by default, so run keep again regularly, or drop --no-hook.",
      ]
    : [];
  if (changes.length === 0) {
    return `${["No external settings changes needed.", ...unprotected].join("\n")}\n`;
  }
  const lines = ["Planned settings changes:"];
  for (const change of changes) {
    lines.push(
      `  - [${change.target}] ${change.description} (${JSON.stringify(change.before)} -> ${JSON.stringify(change.after)})`,
    );
  }
  if (changes.some((change) => change.target === "claude-settings")) {
    lines.push(
      "",
      "Raising Claude Code's retention keeps full transcripts on disk for a year: tool results verbatim",
      "(file contents, command output, any pasted secrets), hundreds of MB on busy projects,",
      "and old sessions in --resume. The ledger stores numbers only, and the hook already saves",
      "each session as it ends. Plain `npx agentyear keep` leaves retention unchanged.",
    );
  }
  lines.push(...unprotected);
  return `${lines.join("\n")}\n`;
}

async function findAvailableYears(options: {
  readonly env: NodeJS.ProcessEnv;
  readonly homeDir: string;
  readonly agentyearHome: string;
  readonly hostId: string;
  readonly hostTimeZone: string;
  readonly excludeYear: number;
}): Promise<readonly number[]> {
  const ledgerSessions = await readLedgerSessions(options.agentyearHome);
  const allScanned = await scanAllAdapters({
    env: options.env,
    homeDir: options.homeDir,
    sinceUtcMs: Date.UTC(MIN_YEAR - 1, 11, 30),
    untilUtcMs: Date.UTC(MAX_YEAR + 1, 0, 2),
    hostId: options.hostId,
    hostTimeZone: options.hostTimeZone,
    ledgerSessions,
  });

  const years = new Set<number>();
  for (const day of collectActivityByDay(allScanned.sessions).keys()) {
    const year = Number(day.slice(0, 4));
    if (year !== options.excludeYear) {
      years.add(year);
    }
  }
  return Array.from(years).sort((a, b) => a - b);
}

export async function runCli(
  argv: readonly string[],
  io?: Partial<CliIo>,
): Promise<number> {
  const homeDir = io?.homeDir ?? os.homedir();
  const stderr =
    io?.stderr ??
    ((text: string) => {
      process.stderr.write(text);
    });
  try {
    return await runCommand(argv, { ...io, homeDir, stderr });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    stderr(`agentyear: ${sanitizeWarning(message, homeDir)}\n`);
    return 1;
  }
}

async function runCommand(
  argv: readonly string[],
  io: Partial<CliIo> & Pick<CliIo, "homeDir" | "stderr">,
): Promise<number> {
  const { homeDir, stderr } = io;
  const env = io.env ?? process.env;
  const stdout =
    io.stdout ??
    ((text: string) => {
      process.stdout.write(text);
    });
  const isTTY = io.isTTY ?? Boolean(process.stdout.isTTY);
  const isStdinTTY = io.isStdinTTY ?? io.isTTY ?? Boolean(process.stdin.isTTY);
  const isInteractive = isTTY && isStdinTTY;
  const now = io.now ?? new Date();
  const hostTimeZone =
    io.hostTimeZone ??
    (Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC");
  const openLaunchFile = io.openLaunchFile ?? openBrowser;
  const keepAlive = io.keepAlive;

  const parsed = parseCliArgs(argv);

  if (parsed.help) {
    stdout(USAGE_TEXT);
    return 0;
  }

  if (parsed.version) {
    stdout(`agentyear ${await readPackageVersion()}\n`);
    return 0;
  }

  if (parsed.demo && parsed.command !== "recap") {
    stderr(
      `agentyear: --demo only works with the default recap command, not \`${parsed.command}\`. Run \`agentyear --demo\` for a sample recap.\n`,
    );
    return EXIT_INVALID_USAGE;
  }

  if (parsed.command === "snapshot") {
    const result = await runSnapshot({
      env,
      homeDir,
      hostTimeZone,
      year: parsed.year,
      now,
    });
    if (!parsed.quiet) {
      writeWarnings(result.warnings, homeDir, stderr);
      const { added, updated, skipped } = result.upsertResult;
      stdout(
        `Snapshot complete: +${added} added, ~${updated} updated, ${skipped} unchanged.\n`,
      );
    }
    return 0;
  }

  if (parsed.command === "keep") {
    if (parsed.uninstall) {
      const result = await runKeepUninstall({
        env,
        homeDir,
        dryRun: parsed.dryRun,
      });
      if (parsed.dryRun) {
        stdout(
          `Dry run: would revert ${result.revertedChanges.length} change(s)` +
            `${result.hookRemoved ? " (including Claude Code hook)" : ""}. Ledger preserved.\n`,
        );
      } else {
        stdout(
          `Uninstalled: reverted ${result.revertedChanges.length} change(s)` +
            `${result.hookRemoved ? " (including Claude Code hook)" : ""}. Ledger preserved.\n`,
        );
      }
      return 0;
    }

    const hook = !parsed.noHook
      ? await resolveKeepHook(
          env,
          homeDir,
          io.hookLauncher ?? currentHookLauncher(await readPackageVersion(), env, homeDir),
        )
      : undefined;
    const planned = await planKeepChanges({
      env,
      homeDir,
      installHook: !parsed.noHook,
      hook,
      raiseRetention: parsed.raiseRetention,
    });
    stdout(formatPlannedChanges(planned, { hook: !parsed.noHook, raiseRetention: parsed.raiseRetention }));

    if (parsed.dryRun) {
      stdout("Dry run complete. No files were modified.\n");
      return 0;
    }

    let applySettings = planned.length > 0;
    let nonInteractiveBlocked = false;
    if (planned.length > 0 && !parsed.yes) {
      if (io.confirm) {
        applySettings = await io.confirm("Apply these settings changes?");
      } else if (isInteractive) {
        applySettings = await promptInteractiveConfirm(
          "Apply these settings changes?",
        );
      } else {
        applySettings = false;
        nonInteractiveBlocked = true;
      }
    }

    const result = await runKeep({
      env,
      homeDir,
      hostTimeZone,
      dryRun: false,
      installHook: !parsed.noHook,
      hook,
      raiseRetention: parsed.raiseRetention,
      applySettings,
      now,
    });
    const snap = result.snapshot;
    if (snap && snap.warnings.length > 0) {
      writeWarnings(snap.warnings, homeDir, stderr);
    }
    stdout(
      `Applied ${result.appliedChanges.length} settings change(s). ` +
        `Ledger snapshot: +${snap?.upsertResult.added ?? 0} added, ` +
        `~${snap?.upsertResult.updated ?? 0} updated, ` +
        `${snap?.upsertResult.skipped ?? 0} unchanged.\n`,
    );
    if (nonInteractiveBlocked) {
      const applyCommand = [
        "npx agentyear keep --yes",
        ...(parsed.noHook ? ["--no-hook"] : []),
        ...(parsed.raiseRetention ? ["--raise-retention"] : []),
      ].join(" ");
      stderr(
        `agentyear: Not applied because confirmation requires an interactive terminal. Re-run with \`${applyCommand}\` to apply.\n`,
      );
      return EXIT_CONFIRMATION_REQUIRED;
    }
    return 0;
  }

  if (parsed.command === "render") {
    return runRender(parsed, {
      env,
      homeDir,
      stdout,
      stderr,
      now,
      hostTimeZone,
      cwd: io.cwd ?? process.cwd(),
      readStdin: io.readStdin ?? readProcessStdin,
    });
  }

  if (parsed.command === "quota") {
    const stopQuotaProgress = isTTY && !parsed.json ? startProgress(stderr) : () => {};
    const scan = await scanCodexQuota({
      env, homeDir, hostTimeZone, hostId: await resolveHostId(resolveAgentyearHome(env, homeDir)),
    }).finally(stopQuotaProgress);
    const report = buildQuotaReport(scan.turns, hostTimeZone, scan.warnings.length > 0);
    writeWarnings(scan.warnings, homeDir, stderr);
    stdout(parsed.json ? `${JSON.stringify(report, null, 2)}\n` : renderQuotaReport(report));
    return 0;
  }

  const targetYear = parsed.demo
    ? (parsed.year ?? DEMO_YEAR)
    : resolveTargetYear(now, parsed.year, hostTimeZone);
  const agentyearHome = resolveAgentyearHome(env, homeDir);
  let report: RecapReport;
  let warnings: readonly string[] = [];
  let hostId = "";
  let plansFile: string | undefined;
  if (parsed.demo) {
    const demoReport: RecapReport = { ...createDemoReport({ year: targetYear }), demo: true };
    report = parsed.hidePrivateNames ? hidePrivateNames(demoReport) : demoReport;
  } else {
    const stopProgress = isTTY && !parsed.json && parsed.command === "recap" ? startProgress(stderr) : () => {};
    const machine = parsed.command === "collect" ? await getMachineIdentity(env, homeDir) : null;
    let scanned: Awaited<ReturnType<typeof scanAllAdapters>>;
    try {
      ({ hostId, scanned } = await scanLocalYear({
        env, homeDir, hostTimeZone, agentyearHome, year: targetYear, machineHostId: machine?.hostId ?? null,
      }));
    } finally {
      stopProgress();
    }

    if (machine !== null) {
      return runCollect({
        stdout,
        writeWarnings: (found) => writeWarnings(found, homeDir, stderr),
        machine,
        hostTimeZone,
        year: targetYear,
        now,
        scanned,
        hidePrivateNames: parsed.hidePrivateNames,
      });
    }

    plansFile = plansConfigFile(agentyearHome);
    const [claudeSubscription, confirmedPlans] = await Promise.all([
      readClaudeSubscription(env, homeDir, hostTimeZone),
      readConfirmedPlans(plansFile).catch(() => null),
    ]);
    const aggregated = aggregateRecap({
      year: targetYear,
      hostTimeZone,
      sessions: scanned.sessions,
      coverage: scanned.coverage,
      generatedAtUtc: now.toISOString(),
      planSignals: { codexPlanTypes: scanned.codexPlanTypes, claudeSubscription },
      confirmedPlans: confirmedPlans ?? [],
    });
    report = parsed.hidePrivateNames ? hidePrivateNames(aggregated) : aggregated;
    warnings = scanned.warnings;
  }

  if (parsed.json) {
    stdout(`${JSON.stringify(report, null, 2)}\n`);
    return 0;
  }

  writeWarnings(warnings, homeDir, stderr);

  const useColor = isTTY && !env["NO_COLOR"];
  if (!parsed.demo && report.activeDays === 0 && report.sessionCount === 0) {
    const [locations, availableYears] = await Promise.all([
      listCheckedAdapterLocations(env, homeDir, io.platform),
      findAvailableYears({
        env,
        homeDir,
        agentyearHome,
        hostId,
        hostTimeZone,
        excludeYear: targetYear,
      }),
    ]);
    stdout(
      `${renderEmptyGuidance({
        year: targetYear,
        locations,
        homeDir,
        env,
        availableYears,
        color: useColor,
      })}\n`,
    );
    return 0;
  }

  stdout(`${renderTerminalSummary(report, { color: useColor })}\n`);

  const studioPlans = plansFile === undefined ? {} : { plansFile };
  if (!parsed.noOpen) {
    if (!isTTY && keepAlive === undefined) {
      const handle = await startDetachedStudioServer({
        report,
        namesHidden: parsed.hidePrivateNames,
        idleTimeoutMs: DEFAULT_IDLE_TIMEOUT_MS,
        launchDir: studioLaunchDir(agentyearHome),
        ...studioPlans,
        guess: parsed.guess,
      });
      const idleMinutes = Math.round(DEFAULT_IDLE_TIMEOUT_MS / 60_000);
      stdout(
        `\nStudio running at ${handle.url} (stops after ${idleMinutes} idle minutes, PID ${handle.pid})\n${LINK_WORKS_ONCE}`,
      );
      if (handle.launchFile !== null) {
        openLaunchFile(handle.launchFile);
      }
    } else {
      let resolveServerClosed!: () => void;
      const serverClosed = new Promise<void>((resolve) => {
        resolveServerClosed = resolve;
      });
      const handle = await startStudioServer({
        report,
        namesHidden: parsed.hidePrivateNames,
        idleTimeoutMs: DEFAULT_IDLE_TIMEOUT_MS,
        onClose: resolveServerClosed,
        guess: parsed.guess,
        launchDir: studioLaunchDir(agentyearHome),
        ...studioPlans,
      });
      stdout(`\nStudio running at ${handle.url}\n${LINK_WORKS_ONCE}`);
      if (handle.launchFile !== null) {
        openLaunchFile(handle.launchFile);
      }

      if (keepAlive === false) {
        await handle.close();
      } else {
        await waitForShutdown(serverClosed);
        await handle.close();
      }
    }
  }

  return 0;
}

const LINK_WORKS_ONCE = "The link works once: the first browser to open it keeps the session.\n";

function studioLaunchDir(agentyearHome: string): string {
  return path.resolve(agentyearHome, "studio");
}

function isMainModule(): boolean {
  const entry = process.argv[1];
  if (!entry) {
    return false;
  }
  try {
    if (import.meta.url === pathToFileURL(path.resolve(entry)).href) {
      return true;
    }
    return import.meta.url === pathToFileURL(realpathSync(entry)).href;
  } catch {
    return false;
  }
}

if (isMainModule()) {
  runCli(process.argv.slice(2)).then((code) => {
    process.exitCode = code;
  });
}
