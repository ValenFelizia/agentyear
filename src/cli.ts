#!/usr/bin/env node
import { realpathSync } from "node:fs";
import { readFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createInterface } from "node:readline/promises";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { listCheckedAdapterLocations } from "./adapters/locations.js";
import { scanAllAdapters } from "./adapters/registry.js";
import { startProgress } from "./terminal/progress.js";
import { aggregateRecap } from "./domain/aggregate.js";
import { hashWorkspacePath, parseUtcDayMs, resolveTargetYear } from "./domain/normalize.js";
import {
  planKeepChanges,
  runKeep,
  runKeepUninstall,
  runSnapshot,
  type PlannedFileChange,
} from "./ledger/keep.js";
import {
  readLedgerSessions,
  resolveAgentyearHome,
} from "./ledger/store.js";
import { openBrowser, startStudioServer } from "./studio/server.js";
import {
  renderEmptyGuidance,
  renderTerminalSummary,
  sanitizeWarning,
} from "./terminal/render.js";

export { sanitizeWarning };

const CLI_VERSION = "0.1.0";
const MIN_YEAR = 2000;
const MAX_YEAR = 2100;
const DEFAULT_IDLE_TIMEOUT_MS = 10 * 60_000;

const USAGE_TEXT = [
  "Usage: agentyear [command] [options]",
  "",
  "Commands:",
  "  (default)          Scan local history, print summary, and open browser studio",
  "  keep               Configure retention settings and archive sessions to local ledger",
  "  snapshot           Incrementally archive current sessions into local ledger",
  "",
  "Recap options:",
  "  -y, --year <YYYY>  Target recap year (defaults to previous year in January)",
  "      --json         Print RecapReport JSON to stdout and exit",
  "      --no-open      Print terminal summary without starting browser studio",
  "",
  "Keep options:",
  "      --dry-run      Show planned changes without modifying any files",
  "      --yes          Apply planned settings changes without interactive prompt",
  "      --hook         Also install opt-in Claude Code SessionEnd hook for snapshots",
  "      --uninstall    Revert settings and remove hook without deleting the ledger",
  "",
  "Snapshot options:",
  "  -q, --quiet        Suppress output on success (for session-end hooks)",
  "  -y, --year <YYYY>  Limit snapshot scan to a single calendar year",
  "",
  "Global options:",
  "  -h, --help         Show this help message",
  "  -v, --version      Show version",
  "",
].join("\n");

export type CliCommand = "recap" | "keep" | "snapshot";

export interface CliIo {
  readonly env: NodeJS.ProcessEnv;
  readonly homeDir: string;
  readonly platform?: NodeJS.Platform | undefined;
  readonly stdout: (text: string) => void;
  readonly stderr: (text: string) => void;
  readonly isTTY: boolean;
  readonly now?: Date | undefined;
  readonly hostTimeZone?: string | undefined;
  readonly openUrl?: ((url: string) => void) | undefined;
  readonly keepAlive?: boolean | undefined;
  readonly confirm?: ((prompt: string) => Promise<boolean>) | undefined;
}

export interface ParsedCliArgs {
  readonly command: CliCommand;
  readonly year: number | undefined;
  readonly json: boolean;
  readonly noOpen: boolean;
  readonly dryRun: boolean;
  readonly yes: boolean;
  readonly hook: boolean;
  readonly uninstall: boolean;
  readonly quiet: boolean;
  readonly help: boolean;
  readonly version: boolean;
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
    if (first === "keep" || first === "snapshot") {
      command = first;
      rest = rest.slice(1);
    } else {
      throw new Error(`Unknown command "${first}". Run \`agentyear --help\` for usage.`);
    }
  }

  let parsed: {
    readonly values: Record<string, string | boolean | undefined>;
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
          uninstall: { type: "boolean", default: false },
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

  return {
    command,
    year,
    json: Boolean(parsed.values["json"]),
    noOpen: Boolean(parsed.values["no-open"]),
    dryRun: Boolean(parsed.values["dry-run"]),
    yes: Boolean(parsed.values["yes"]),
    hook: Boolean(parsed.values["hook"]),
    uninstall: Boolean(parsed.values["uninstall"]),
    quiet: Boolean(parsed.values["quiet"]),
    help: Boolean(parsed.values["help"]),
    version: Boolean(parsed.values["version"]),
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

function formatPlannedChanges(changes: readonly PlannedFileChange[]): string {
  if (changes.length === 0) {
    return "No external settings changes needed.\n";
  }
  const lines = ["Planned settings changes:"];
  for (const change of changes) {
    lines.push(
      `  - [${change.target}] ${change.description} (${JSON.stringify(change.before)} -> ${JSON.stringify(change.after)})`,
    );
  }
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
  for (const session of allScanned.sessions) {
    const utcMs = parseUtcDayMs(session.localDay);
    if (utcMs === null) {
      continue;
    }
    const year = new Date(utcMs).getUTCFullYear();
    if (year >= MIN_YEAR && year <= MAX_YEAR && year !== options.excludeYear) {
      years.add(year);
    }
  }
  return Array.from(years).sort((a, b) => a - b);
}

export async function runCli(
  argv: readonly string[],
  io?: Partial<CliIo>,
): Promise<number> {
  const env = io?.env ?? process.env;
  const homeDir = io?.homeDir ?? os.homedir();
  const stdout =
    io?.stdout ??
    ((text: string) => {
      process.stdout.write(text);
    });
  const stderr =
    io?.stderr ??
    ((text: string) => {
      process.stderr.write(text);
    });
  const isTTY = io?.isTTY ?? Boolean(process.stdout.isTTY);
  const now = io?.now ?? new Date();
  const hostTimeZone =
    io?.hostTimeZone ??
    (Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC");
  const openUrl = io?.openUrl ?? openBrowser;
  const keepAlive = io?.keepAlive ?? true;

  let parsed: ParsedCliArgs;
  try {
    parsed = parseCliArgs(argv);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    stderr(`agentyear: ${message}\n`);
    return 1;
  }

  if (parsed.help) {
    stdout(USAGE_TEXT);
    return 0;
  }

  if (parsed.version) {
    stdout(`agentyear ${CLI_VERSION}\n`);
    return 0;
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

    const planned = await planKeepChanges({
      env,
      homeDir,
      installHook: parsed.hook,
    });
    stdout(formatPlannedChanges(planned));

    if (parsed.dryRun) {
      stdout("Dry run complete. No files were modified.\n");
      return 0;
    }

    let applySettings = planned.length > 0;
    if (planned.length > 0 && !parsed.yes) {
      if (io?.confirm) {
        applySettings = await io.confirm("Apply these settings changes?");
      } else if (isTTY) {
        applySettings = await promptInteractiveConfirm(
          "Apply these settings changes?",
        );
      } else {
        applySettings = false;
        stdout(
          "Skipping external settings edits in non-interactive mode (re-run with --yes to apply).\n",
        );
      }
    }

    const result = await runKeep({
      env,
      homeDir,
      hostTimeZone,
      dryRun: false,
      installHook: parsed.hook,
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
    return 0;
  }

  let targetYear: number;
  try {
    targetYear = resolveTargetYear(now, parsed.year, hostTimeZone);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    stderr(`agentyear: ${message}\n`);
    return 1;
  }

  const sinceUtcMs = Date.UTC(targetYear - 1, 11, 30);
  const untilUtcMs = Date.UTC(targetYear + 1, 0, 2);
  const agentyearHome = resolveAgentyearHome(env, homeDir);
  const hostId =
    (await readExistingHostId(agentyearHome)) ??
    hashWorkspacePath(os.hostname()) ??
    "local";
  const stopProgress = isTTY && !parsed.json ? startProgress(stderr) : () => {};
  let scanned: Awaited<ReturnType<typeof scanAllAdapters>>;
  try {
    const ledgerSessions = await readLedgerSessions(agentyearHome, {
      year: targetYear,
    });
    scanned = await scanAllAdapters({
      env,
      homeDir,
      sinceUtcMs,
      untilUtcMs,
      hostId,
      hostTimeZone,
      ledgerSessions,
    });
  } finally {
    stopProgress();
  }

  const report = aggregateRecap({
    year: targetYear,
    hostTimeZone,
    sessions: scanned.sessions,
    coverage: scanned.coverage,
    generatedAtUtc: now.toISOString(),
  });

  if (parsed.json) {
    stdout(`${JSON.stringify(report, null, 2)}\n`);
    return 0;
  }

  writeWarnings(scanned.warnings, homeDir, stderr);

  const useColor = isTTY && !env["NO_COLOR"];
  if (report.sessionCount === 0) {
    const [locations, availableYears] = await Promise.all([
      listCheckedAdapterLocations(env, homeDir, io?.platform),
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

  if (!parsed.noOpen) {
    let resolveServerClosed!: () => void;
    const serverClosed = new Promise<void>((resolve) => {
      resolveServerClosed = resolve;
    });
    const handle = await startStudioServer({
      report,
      idleTimeoutMs: DEFAULT_IDLE_TIMEOUT_MS,
      onClose: resolveServerClosed,
    });
    stdout(`\nStudio running at ${handle.url}\n`);
    openUrl(handle.url);

    if (keepAlive === false) {
      await handle.close();
    } else {
      await waitForShutdown(serverClosed);
      await handle.close();
    }
  }

  return 0;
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
  runCli(process.argv.slice(2)).then(
    (code) => {
      process.exitCode = code;
    },
    (error: unknown) => {
      const message = error instanceof Error ? error.message : String(error);
      process.stderr.write(`agentyear: ${message}\n`);
      process.exitCode = 1;
    },
  );
}
