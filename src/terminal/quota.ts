import { MIN_MEASURED_PERCENT, SINGLE_MODEL_SHARE, type QuotaReport } from "../domain/quota.js";

function table(rows: readonly (readonly string[])[]): string[] {
  const widths = rows[0]!.map((_, column) => Math.max(...rows.map((row) => row[column]!.length)));
  return rows.map((row) => `  ${row.map((cell, column) => cell.padEnd(widths[column]!)).join("  ").trimEnd()}`);
}

function usd(value: number, isMinimum: boolean): string {
  return `$${Math.round(value)}${isMinimum ? "+" : ""}`;
}

export function renderQuotaReport(report: QuotaReport): string {
  const measured = report.weeks.filter((week) => week.fullWeekUsd !== null);
  if (measured.length === 0) {
    return report.turns === 0
      ? "No Codex turns with a weekly quota reading found.\n"
      : `No week moved the Codex meter ${MIN_MEASURED_PERCENT} points or more on this machine, too little to estimate a full week.\n`;
  }
  const lines = [
    `Codex weekly quota  ${report.weeks[0]!.firstDay}..${report.weeks.at(-1)!.lastDay}  ${report.turns.toLocaleString("en-US")} turns`,
    "What 100% of your weekly quota is worth at API list prices.",
    "",
    ...table([
      ["From", "Plan", "Measured", "Not measured", "Full week", "Top model"],
      ...measured.map((week) => [
        week.firstDay,
        week.planType ?? "-",
        `${Math.round(week.measuredPercent)}%`,
        `${Math.round(week.unmeasuredPercent)}%`,
        usd(week.fullWeekUsd!, week.unpricedTurns > 0),
        week.topModel === null ? "-" : `${week.topModel.model} ${Math.round(week.topModel.share * 100)}%`,
      ]),
    ]),
  ];
  if (report.byModel.length > 0) {
    lines.push(
      "",
      `Weeks where one model was at least ${SINGLE_MODEL_SHARE * 100}% of the API value`,
      ...table([
        ["Model", "Plan", "Month", "Weeks", "Full week", "Range"],
        ...report.byModel.map((row) => [
          row.model,
          row.planType ?? "-",
          row.month,
          String(row.weeks),
          usd(row.fullWeekUsd, row.hasUnpricedTurns),
          `$${Math.round(row.lowestUsd)} to $${Math.round(row.highestUsd)}`,
        ]),
      ]),
    );
  }
  lines.push(
    "",
    "Not measured: the meter rose across a gap of over 30 minutes between turns here,",
    "for example from use on another machine. It is left out of the estimate.",
  );
  if (measured.some((week) => week.unpricedTurns > 0)) {
    lines.push("+ is a minimum: some turns used a model without an API price.");
  }
  if (report.incomplete) {
    lines.push("Some Codex logs could not be read, so these estimates can be too low.");
  }
  return `${lines.join("\n")}\n`;
}
