import type { ProviderId, RecapReport } from "../domain/types.js";

export interface RenderTerminalOptions {
  readonly color?: boolean | undefined;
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

function formatDuration(durationMs: number): string {
  const totalSeconds = Math.max(1, Math.round(durationMs / 1000));
  if (totalSeconds < 60) {
    return `${totalSeconds}s`;
  }
  const totalMinutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  if (totalMinutes < 60) {
    return seconds > 0 ? `${totalMinutes}m ${seconds}s` : `${totalMinutes}m`;
  }
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  return minutes > 0 ? `${hours}h ${minutes}m` : `${hours}h`;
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

  const breakdown = [
    `Input ${formatTokens(report.totals.uncachedInputTokens)}`,
    `Cache Read ${formatTokens(report.totals.cachedInputTokens)}`,
    `Cache Write ${formatTokens(report.totals.cacheCreationTokens)}`,
    `Output ${formatTokens(report.totals.outputTokens)}`,
  ].join(" · ");

  lines.push(
    `${style.dim("Output tokens:")}  ${style.bold(formatTokens(report.totals.outputTokens))}   ${style.dim("Sessions:")} ${style.bold(formatInteger(report.sessionCount))}   ${style.dim("Active days:")} ${style.bold(formatInteger(report.activeDays))}`,
  );
  lines.push(
    `${style.dim("Longest streak:")} ${style.bold(streakText)}   ${style.dim("Top model:")} ${style.bold(topModelText)}`,
  );
  lines.push(
    `${style.dim("Total tokens:")}   ${style.bold(formatTokens(report.totalTokens))} ${style.dim(`(${breakdown})`)}`,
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
  if (report.peakLocalHour !== null) {
    const hourLabel = `${String(report.peakLocalHour).padStart(2, "0")}:00`;
    behaviorParts.push(`${style.dim("Peak hour:")} ${style.bold(hourLabel)}`);
  }
  if (report.longestSession !== null) {
    const ls = report.longestSession;
    behaviorParts.push(
      `${style.dim("Longest session:")} ${style.bold(formatDuration(ls.durationMs))} ${style.dim(`(${ls.provider}/${ls.primaryModel})`)}`,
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
