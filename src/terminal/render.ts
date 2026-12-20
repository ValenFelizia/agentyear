import path from "node:path";
import type {
  AdapterCandidatePath,
  CheckedAdapterLocation,
} from "../adapters/locations.js";
import { formatActiveDuration } from "../domain/duration.js";
import type {
  PeakActivityHour,
  PeakStartHour,
  ProviderId,
  RecapReport,
} from "../domain/types.js";

const QUOTED_PATH_PATTERN = /(["'`])[^"'`\r\n]*[\\/][^"'`\r\n]*\1/g;
const ABSOLUTE_PATH_SOURCE = String.raw`(?:[A-Za-z]:[\\/]|\\\\|(?<![\w.:~-])\/)`;
const ABSOLUTE_PATH_CHECK = new RegExp(ABSOLUTE_PATH_SOURCE);
const BARE_PATH_PATTERN = new RegExp(
  String.raw`(?:${ABSOLUTE_PATH_SOURCE}|~[\\/])[^\s"'` + "`" + String.raw`]*`,
  "g",
);

function relativeIfInside(targetPath: string, baseDir: string): string | null {
  const relative = path.relative(baseDir, targetPath);
  if (
    path.isAbsolute(relative) ||
    relative === ".." ||
    relative.startsWith(`..${path.sep}`)
  ) {
    return null;
  }
  const suffix = relative.split(path.sep).join("/");
  if (ABSOLUTE_PATH_CHECK.test(`~/${suffix}`) || /[\r\n\x1b]/.test(suffix)) {
    return null;
  }
  return suffix;
}

export function sanitizeWarning(warning: string, homeDir: string): string {
  let text = warning;
  if (homeDir.length > 1) {
    for (const variant of new Set([homeDir, homeDir.replaceAll("\\", "/")])) {
      text = text.split(variant).join("~");
    }
  }
  return text
    .replace(QUOTED_PATH_PATTERN, "$1<path>$1")
    .replace(BARE_PATH_PATTERN, "<path>");
}

export function formatCheckedPath(
  candidate: AdapterCandidatePath,
  homeDir: string,
  env: NodeJS.ProcessEnv,
): string {
  const homeRelative = relativeIfInside(candidate.path, homeDir);
  if (homeRelative !== null) {
    return homeRelative.length === 0 ? "~" : `~/${homeRelative}`;
  }

  if (candidate.envVar !== undefined) {
    const rawEnvDir = env[candidate.envVar];
    if (rawEnvDir) {
      const trimmedEnvDir = rawEnvDir.trim();
      const envRelative =
        relativeIfInside(candidate.path, rawEnvDir) ??
        (trimmedEnvDir ? relativeIfInside(candidate.path, trimmedEnvDir) : null);
      if (envRelative === "") {
        return `$${candidate.envVar}`;
      }
      if (envRelative !== null) {
        return `$${candidate.envVar}/${envRelative}`;
      }
    }
  }

  return "<path>";
}

export interface RenderTerminalOptions {
  readonly color?: boolean | undefined;
}

export interface RenderEmptyGuidanceOptions extends RenderTerminalOptions {
  readonly year: number;
  readonly locations: readonly CheckedAdapterLocation[];
  readonly homeDir: string;
  readonly env: NodeJS.ProcessEnv;
  readonly availableYears?: readonly number[] | undefined;
}

interface Styler {
  readonly bold: (text: string) => string;
  readonly dim: (text: string) => string;
  readonly cyan: (text: string) => string;
  readonly green: (text: string) => string;
  readonly yellow: (text: string) => string;
  readonly magenta: (text: string) => string;
}

function createStyler(enabled: boolean): Styler {
  if (!enabled) {
    const plain = (text: string): string => text;
    return {
      bold: plain,
      dim: plain,
      cyan: plain,
      green: plain,
      yellow: plain,
      magenta: plain,
    };
  }

  return {
    bold: (text: string) => `\u001b[1m${text}\u001b[22m`,
    dim: (text: string) => `\u001b[2m${text}\u001b[22m`,
    cyan: (text: string) => `\u001b[36m${text}\u001b[39m`,
    green: (text: string) => `\u001b[32m${text}\u001b[39m`,
    yellow: (text: string) => `\u001b[33m${text}\u001b[39m`,
    magenta: (text: string) => `\u001b[35m${text}\u001b[39m`,
  };
}

function formatInteger(value: number): string {
  return Math.round(value).toLocaleString("en-US");
}

function formatTokens(value: number): string {
  if (value >= 1_000_000_000) {
    return `${(value / 1_000_000_000).toFixed(2)}B`;
  }
  if (value >= 1_000_000) {
    return `${(value / 1_000_000).toFixed(2)}M`;
  }
  if (value >= 1_000) {
    return `${(value / 1_000).toFixed(1)}K`;
  }
  return formatInteger(value);
}

function formatUsd(value: number): string {
  return `$${value.toLocaleString("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

function formatPercent(share: number): string {
  return `${(share * 100).toFixed(1)}%`;
}

function formatDays(count: number): string {
  return `${formatInteger(count)} ${count === 1 ? "day" : "days"}`;
}

function formatDateSpan(
  earliestDay: string | null,
  latestDay: string | null,
): string {
  if (earliestDay === null || latestDay === null) {
    return "no sessions";
  }
  if (earliestDay === latestDay) {
    return earliestDay;
  }
  return `${earliestDay}..${latestDay}`;
}

function formatPeakActivityStat(hour: PeakActivityHour, style: Styler): string {
  return `${style.dim("Peak activity hour:")} ${style.bold(`${String(hour).padStart(2, "0")}:00`)}`;
}

function formatPeakStartStat(hour: PeakStartHour, style: Styler): string {
  return `${style.dim("Peak start hour:")} ${style.bold(`${String(hour).padStart(2, "0")}:00`)}`;
}

export function renderTerminalSummary(
  report: RecapReport,
  options?: RenderTerminalOptions,
): string {
  const style = createStyler(options?.color !== false);
  const lines: string[] = [];

  const spanText = formatDateSpan(
    report.dateSpan.earliestDay,
    report.dateSpan.latestDay,
  );
  lines.push(
    `${style.bold(style.cyan(`agentyear ${report.year}`))}  ${style.dim(spanText)}  ${style.magenta(report.persona.title)}`,
  );
  if (report.demo === true) {
    lines.push(`${style.bold(style.yellow("Demo data"))} ${style.dim("Bundled sample sessions; no local agent history was read.")}`);
  }
  lines.push(style.dim(report.persona.line));
  lines.push("");

  const streakText =
    report.currentStreakDays > 0
      ? `${formatDays(report.longestStreakDays)} (current: ${formatDays(report.currentStreakDays)})`
      : formatDays(report.longestStreakDays);

  const topModelText =
    report.topModel !== null
      ? `${report.topModel.model} (${formatPercent(report.topModel.share)})`
      : "—";

  const outputLabel =
    report.totals.reasoningTokens > 0
      ? `Output ${formatTokens(report.totals.outputTokens)} (incl. ${formatTokens(report.totals.reasoningTokens)} reasoning)`
      : `Output ${formatTokens(report.totals.outputTokens)} (incl. reasoning)`;

  const breakdownLine1 = [
    `Uncached input ${formatTokens(report.totals.uncachedInputTokens)}`,
    `Cache read ${formatTokens(report.totals.cachedInputTokens)}`,
  ].join(" · ");
  const breakdownLine2 = [
    `Cache write ${formatTokens(report.totals.cacheCreationTokens)}`,
    outputLabel,
  ].join(" · ");

  lines.push(
    `${style.dim("Output tokens:")}  ${style.bold(formatTokens(report.totals.outputTokens))}   ${style.dim("Sessions:")} ${style.bold(formatInteger(report.sessionCount))}   ${style.dim("Active days:")} ${style.bold(formatInteger(report.activeDays))}`,
  );
  lines.push(
    `${style.dim("Longest streak:")} ${style.bold(streakText)}   ${style.dim("Top model:")} ${style.bold(topModelText)}`,
  );
  lines.push(
    `${style.dim("Processed:")}      ${style.bold(formatTokens(report.totalTokens))}   ${style.dim(breakdownLine1)}`,
  );
  lines.push(
    `                ${style.dim(breakdownLine2)}`,
  );

  if (report.costUsd !== null) {
    const costParts = [
      `${style.dim("Est. API value:")} ${style.bold(style.green(formatUsd(report.costUsd)))}`,
    ];
    if (report.cacheSavingsUsd !== null) {
      costParts.push(
        `${style.dim("Cache savings:")} ${style.green(formatUsd(report.cacheSavingsUsd))}`,
      );
    }
    lines.push(costParts.join("   "));
  }
  if (report.unpricedSessionCount > 0) {
    const count = report.unpricedSessionCount;
    const sessions = `${formatInteger(count)} unpriced ${count === 1 ? "session" : "sessions"}`;
    const explanation =
      report.costUsd === null
        ? `No USD estimate for ${sessions}.`
        : `USD estimate excludes ${sessions}.`;
    const modelNames = report.topUnpricedModels.map((model) =>
      model === "unknown" ? "unknown model" : model,
    );
    const models =
      modelNames.length > 0
        ? ` Top models in ${count === 1 ? "that session" : "those sessions"}: ${modelNames.join(", ")}`
        : "";
    lines.push(style.dim(explanation + models));
  }

  const behaviorParts: string[] = [];
  if (report.peakActivityHour !== null) {
    behaviorParts.push(formatPeakActivityStat(report.peakActivityHour, style));
  }
  if (report.peakStartHour !== null) {
    behaviorParts.push(formatPeakStartStat(report.peakStartHour, style));
  }
  if (report.longestStretch !== null) {
    const stretch = report.longestStretch;
    behaviorParts.push(
      `${style.dim("Longest stretch:")} ${style.bold(formatActiveDuration(stretch.durationMs) ?? "—")} ${style.dim(`(${stretch.provider}/${stretch.primaryModel})`)}`,
    );
  }
  if (behaviorParts.length > 0) {
    lines.push(behaviorParts.join("   "));
  }

  if (report.topTools.length > 0) {
    const topFive = report.topTools
      .slice(0, 5)
      .map((tool) => `${tool.name} (${formatInteger(tool.calls)})`)
      .join(", ");
    lines.push(`${style.dim("Top tools:")}      ${topFive}`);
  }

  if (report.notes.length > 0) {
    lines.push("");
    lines.push(style.bold("Notes"));
    for (const note of report.notes) lines.push(`  ${note.line}`);
  }

  lines.push("");
  lines.push(`${style.bold("Coverage")} ${style.dim("(share of output tokens)")}`);

  const providerShares = new Map<ProviderId, number>();
  for (const providerSummary of report.providers) {
    providerShares.set(providerSummary.provider, providerSummary.share);
  }

  if (report.coverage.length === 0) {
    lines.push(`  ${style.dim("No provider data found")}`);
  } else {
    const maxNameWidth = Math.max(
      ...report.coverage.map((entry) => entry.provider.length),
    );
    for (const entry of report.coverage) {
      const share = providerShares.get(entry.provider) ?? 0;
      const paddedProvider = entry.provider.padEnd(maxNameWidth);
      const sessionLabel = `${formatInteger(entry.sessionCount)} ${entry.sessionCount === 1 ? "session" : "sessions"}`;
      const rangeLabel = formatDateSpan(entry.earliestDay, entry.latestDay);
      const partialSuffix = entry.partial
        ? ` ${style.yellow(entry.partialReason ? `(partial: ${entry.partialReason})` : "(partial)")}`
        : "";
      lines.push(
        `  ${style.bold(paddedProvider)}  ${formatPercent(share).padStart(5)}  ${sessionLabel.padEnd(13)}  ${style.dim(rangeLabel)}${partialSuffix}`,
      );
    }
  }

  if (report.hasPartialCoverage) {
    lines.push("");
    lines.push(
      style.yellow(
        "Tip: run `npx agentyear keep` to preserve full history going forward.",
      ),
    );
  }

  return lines.join("\n");
}

export function renderEmptyGuidance(
  options: RenderEmptyGuidanceOptions,
): string {
  const style = createStyler(options.color !== false);
  const lines: string[] = [];

  lines.push(
    `${style.bold(style.cyan(`agentyear ${options.year}`))}  ${style.dim("No sessions found")}`,
  );
  lines.push("");

  const otherYears = (options.availableYears ?? []).filter((year) => year !== options.year);
  const suggestedYear = otherYears.at(-1);
  if (suggestedYear !== undefined) {
    lines.push(
      `Found history for ${otherYears.join(", ")}.`,
    );
    lines.push(
      `Run ${style.bold(`npx agentyear --year ${suggestedYear}`)} to view it.`,
    );
    lines.push("");
  }

  lines.push(style.dim("Checked these locations"));
  lines.push("");
  for (const location of options.locations) {
    lines.push(
      `  ${style.bold(location.label)}  ${style.dim(`(${location.envVar})`)}`,
    );
    const displayPaths = Array.from(
      new Set(
        location.candidates.map((candidate) =>
          formatCheckedPath(candidate, options.homeDir, options.env),
        ),
      ),
    );
    for (const displayPath of displayPaths) {
      lines.push(`    ${displayPath}`);
    }
  }

  lines.push("");
  lines.push(
    style.dim(
      "If your history is elsewhere, set the matching environment variable and run npx agentyear again.",
    ),
  );

  return lines.join("\n");
}
