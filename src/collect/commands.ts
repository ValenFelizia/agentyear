import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import type { ScanAllAdaptersResult } from "../adapters/registry.js";
import { aggregateRecap } from "../domain/aggregate.js";
import { resolveTargetYear } from "../domain/normalize.js";
import { hidePrivateNames, maskRecordNames } from "../domain/privateNames.js";
import type { NormalizedSessionRecord, RecapReport } from "../domain/types.js";
import {
  cardOptionsProblem,
  exportStudioPng,
  findBrowser,
  BROWSER_ENV,
  type CardOptions,
} from "../studio/browser.js";
import { readPackageVersion } from "../version.js";
import type { MachineIdentity } from "./machine.js";
import {
  buildCollectBundle,
  MAX_BUNDLE_BYTES,
  combineCollections,
  parseCollectBundle,
  type CombinedCollection,
  type PossibleOverlap,
  type SourceInput,
  type SourceReport,
} from "./bundle.js";

export interface CollectCommandInput {
  readonly stdout: (text: string) => void;
  readonly writeWarnings: (warnings: readonly string[]) => void;
  readonly machine: MachineIdentity;
  readonly hostTimeZone: string;
  readonly year: number;
  readonly now: Date;
  readonly scanned: ScanAllAdaptersResult;
  readonly hidePrivateNames: boolean;
}

const MS_PER_DAY = 86_400_000;

/**
 * Whether a record has usage in `year` in any time zone: its span touches the
 * year give or take a day, or one of its dated days falls in it. The ledger
 * holds every year, and a bundle carries only the one it was collected for.
 */
function touchesYear(record: NormalizedSessionRecord, year: number): boolean {
  const fromMs = Date.UTC(year, 0, 1) - MS_PER_DAY;
  const untilMs = Date.UTC(year + 1, 0, 1) + MS_PER_DAY;
  const prefix = `${String(year).padStart(4, "0")}-`;
  return (Date.parse(record.startedAtUtc) < untilMs && Date.parse(record.endedAtUtc) >= fromMs) ||
    record.localDay.startsWith(prefix) ||
    Object.keys(record.dailyTokens ?? {}).some((day) => day.startsWith(prefix));
}

export async function runCollect(input: CollectCommandInput): Promise<number> {
  input.writeWarnings(input.scanned.warnings);
  const bundle = buildCollectBundle({
    agentyearVersion: await readPackageVersion(),
    hostId: input.machine.hostId,
    machine: input.machine.machine,
    hostTimeZone: input.hostTimeZone,
    year: input.year,
    generatedAtUtc: input.now.toISOString(),
    // Coverage already comes from adapters scanned over this year's window only.
    records: input.scanned.sessions
      .filter((record) => touchesYear(record, input.year))
      .map((record) => maskRecordNames(record, input.hidePrivateNames)),
    coverage: input.scanned.coverage,
  });
  input.stdout(`${JSON.stringify(bundle)}\n`);
  return 0;
}

export interface RenderArgs extends CardOptions {
  readonly from: readonly string[];
  readonly year: number | undefined;
  readonly hidePrivateNames: boolean;
  readonly out: string | undefined;
}

export interface RenderIo {
  readonly env: NodeJS.ProcessEnv;
  readonly homeDir: string;
  readonly stdout: (text: string) => void;
  readonly stderr: (text: string) => void;
  readonly now: Date;
  readonly hostTimeZone: string;
  readonly cwd: string;
  readonly readStdin: () => Promise<string>;
}

/** What `agentyear render` prints for the calling agent. */
export interface RenderResult {
  readonly png: string | null;
  readonly error: string | null;
  readonly sources: readonly SourceReport[];
  /** True when a named source is missing or invalid: the card leaves that machine out. */
  readonly partial: boolean;
  readonly possibleOverlap: readonly PossibleOverlap[];
  readonly card: CardOptions;
  readonly summary: RenderSummary | null;
}

export interface RenderSummary {
  readonly year: number;
  readonly totalTokens: number;
  /** Null under --hide-usd. */
  readonly costUsd: number | null;
  readonly sessionCount: number;
  readonly activeDays: number;
  readonly longestStreakDays: number;
  readonly dateSpan: RecapReport["dateSpan"];
  readonly dailyPeak: RecapReport["dailyPeak"];
  readonly persona: string;
  readonly topModel: string | null;
  readonly providers: readonly {
    readonly provider: string;
    readonly totalTokens: number;
    readonly sessionCount: number;
    readonly costUsd: number | null;
    readonly partial: boolean;
    readonly partialReason: string | null;
  }[];
  readonly hasPartialCoverage: boolean;
}

function summarize(report: RecapReport, hideUsd: boolean): RenderSummary {
  return {
    year: report.year,
    totalTokens: report.totalTokens,
    costUsd: hideUsd ? null : report.costUsd,
    sessionCount: report.sessionCount,
    activeDays: report.activeDays,
    longestStreakDays: report.longestStreakDays,
    dateSpan: report.dateSpan,
    dailyPeak: report.dailyPeak,
    persona: report.persona.title,
    topModel: report.topModel?.model ?? null,
    providers: report.providers.map((provider) => ({
      provider: provider.provider,
      totalTokens: provider.totalTokens,
      sessionCount: provider.sessionCount,
      costUsd: hideUsd ? null : provider.costUsd,
      partial: provider.coverage.partial,
      partialReason: provider.coverage.partialReason,
    })),
    hasPartialCoverage: report.hasPartialCoverage,
  };
}

interface NamedSource {
  readonly name: string;
  readonly file: string;
}

function parseFromArgs(from: readonly string[]): NamedSource[] {
  if (from.length === 0) {
    throw new Error("render needs at least one --from [name=]<file> written by `agentyear collect`.");
  }
  const sources = from.map((value): NamedSource => {
    const separator = value.indexOf("=");
    // `C:\dir\a=b.json` has no name: a name is a plain word before the first "=".
    if (separator > 0 && /^[A-Za-z0-9._-]+$/.test(value.slice(0, separator))) {
      return { name: value.slice(0, separator), file: value.slice(separator + 1) };
    }
    return { name: value === "-" ? "stdin" : path.basename(value, path.extname(value)), file: value };
  });
  for (const source of sources) {
    if (source.file.length === 0) throw new Error(`--from ${source.name}= is missing a file.`);
  }
  const names = new Set<string>();
  for (const { name } of sources) {
    if (names.has(name)) throw new Error(`Two --from sources are named "${name}"; give each a name, as in --from laptop=laptop.json.`);
    names.add(name);
  }
  if (sources.filter((source) => source.file === "-").length > 1) {
    throw new Error("Only one --from can read stdin (-).");
  }
  return sources;
}

async function loadSource(source: NamedSource, io: RenderIo): Promise<SourceInput> {
  let text: string;
  try {
    if (source.file === "-") {
      text = await io.readStdin();
    } else {
      const file = path.resolve(io.cwd, source.file);
      // Checked before reading, so a huge file is never loaded.
      if ((await stat(file)).size > MAX_BUNDLE_BYTES) {
        return { name: source.name, status: "invalid", reason: `larger than ${MAX_BUNDLE_BYTES / 1024 / 1024} MB` };
      }
      text = await readFile(file, "utf8");
    }
  } catch {
    return { name: source.name, status: "missing", reason: "file not found or unreadable" };
  }
  if (text.trim().length === 0) {
    return { name: source.name, status: "missing", reason: "empty file: did collect fail on that machine?" };
  }
  const parsed = parseCollectBundle(text);
  return parsed.ok
    ? { name: source.name, status: "ok", bundle: parsed.bundle }
    : { name: source.name, status: "invalid", reason: parsed.reason };
}

function chooseYear(inputs: readonly SourceInput[], args: RenderArgs, io: RenderIo): number {
  if (args.year !== undefined) return args.year;
  const years = new Set(inputs.flatMap((input) => input.status === "ok" ? [input.bundle.year] : []));
  if (years.size > 1) {
    throw new Error(`The sources were collected for different years (${Array.from(years).sort().join(", ")}); pass --year.`);
  }
  return years.size === 1 ? Array.from(years)[0]! : resolveTargetYear(io.now, undefined, io.hostTimeZone);
}

/** A source collected for another year has no records for this one, so it counts as invalid rather than as zero. */
function restrictToYear(inputs: readonly SourceInput[], year: number): SourceInput[] {
  return inputs.map((input) => input.status === "ok" && input.bundle.year !== year
    ? { name: input.name, status: "invalid", reason: `collected for ${input.bundle.year}, not ${year}; run collect --year ${year}` }
    : input);
}

export async function runRender(args: RenderArgs, io: RenderIo): Promise<number> {
  const card: CardOptions = { view: args.view, format: args.format, theme: args.theme, hideUsd: args.hideUsd };
  const problem = cardOptionsProblem(card);
  if (problem !== null) throw new Error(problem);
  const named = parseFromArgs(args.from);

  // One at a time, so several large sources never sit in memory together.
  const loaded: SourceInput[] = [];
  for (const source of named) loaded.push(await loadSource(source, io));
  const year = chooseYear(loaded, args, io);
  const combined: CombinedCollection = combineCollections(restrictToYear(loaded, year));

  const emit = (result: Omit<RenderResult, "sources" | "partial" | "possibleOverlap" | "card">): void => {
    const full: RenderResult = {
      png: result.png,
      error: result.error,
      sources: combined.sources,
      partial: combined.partial,
      possibleOverlap: combined.possibleOverlap,
      card,
      summary: result.summary,
    };
    io.stdout(`${JSON.stringify(full, null, 2)}\n`);
  };

  for (const source of combined.sources) {
    if (source.status === "missing" || source.status === "invalid") {
      io.stderr(`agentyear: source "${source.name}" is ${source.status} (${source.reason}); the card leaves it out.\n`);
    }
  }

  if (!combined.sources.some((source) => source.status === "ok")) {
    const error = "No source could be read, so there is nothing to render.";
    io.stderr(`agentyear: ${error}\n`);
    emit({ png: null, error, summary: null });
    return 1;
  }

  const aggregated = aggregateRecap({
    year,
    hostTimeZone: io.hostTimeZone,
    sessions: combined.sessions,
    coverage: combined.coverage,
    generatedAtUtc: io.now.toISOString(),
  });
  const report = args.hidePrivateNames ? hidePrivateNames(aggregated) : aggregated;
  const summary = summarize(report, args.hideUsd);

  const browserPath = await findBrowser(io.env, process.platform, io.homeDir);
  if (browserPath === null) {
    const error = io.env[BROWSER_ENV]?.trim()
      ? `${BROWSER_ENV} does not name an existing browser executable, so the PNG was not drawn.`
      : `No Chrome, Edge or Chromium found to draw the PNG. Install one, or set ${BROWSER_ENV} to its executable.`;
    io.stderr(`agentyear: ${error}\n`);
    emit({ png: null, error, summary });
    return 1;
  }

  try {
    const png = await exportStudioPng({
      ...card,
      report,
      namesHidden: args.hidePrivateNames,
      browserPath,
      out: args.out === undefined ? { dir: io.cwd } : path.resolve(io.cwd, args.out),
    });
    emit({ png, error: null, summary });
    return 0;
  } catch (error) {
    const message = `Could not draw the PNG: ${error instanceof Error ? error.message : String(error)}`;
    io.stderr(`agentyear: ${message}\n`);
    emit({ png: null, error: message, summary });
    return 1;
  }
}
