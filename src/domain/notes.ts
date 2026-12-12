import type { ActivityByDay } from "./sessionRuns.js";
import type { Note, NoteId, PersonaId, RecapReport, SubscriptionRoi } from "./types.js";

/** What a rule reads: the finished report plus the per-day series it does not expose. */
export interface NoteInputs {
  readonly report: Omit<RecapReport, "notes" | "selectedNote">;
  /** Dated processed tokens per local day of the recap year. Index 0 = Jan 1. */
  readonly datedDailyTokens: readonly number[];
  /** Agents with a session per local day, inside the recap year. */
  readonly activityByDay: ActivityByDay;
}

/** `restates` names a persona whose line already states this fact, so the card skips the note under it. */
export type NoteCandidate = Note;

export interface NoteRule {
  readonly id: NoteId;
  /** Null when the fact is missing or too weak to be worth a line. */
  readonly evaluate: (inputs: NoteInputs) => NoteCandidate | null;
}

const MULTI_AGENT_MIN_DAYS = 5;
const PEAK_MIN_RATIO = 2;
/** Same floor as the daily peak's typical day. */
const CONCENTRATION_MIN_DAYS = 7;
/** Half the dated usage must sit in at most this share of the dated days. */
const CONCENTRATION_MAX_SHARE = 0.25;
const LOYALTY_MIN_SHARE = 0.8;
const HOPPER_MIN_MODELS = 5;
const HOPPER_MAX_TOP_SHARE = 0.4;
/** "None above N% of your output" speaks for all output, so nearly all of it must name a model. */
const HOPPER_MIN_NAMED_SHARE = 0.95;
/** Below this, plans barely beat API prices and the line would be a shrug. */
export const SUBSCRIPTION_ROI_MIN_MULTIPLE = 1.5;

/** 0 at `zero`, 1 at `full`, clamped; how far past its threshold a note is. */
function ramp(value: number, zero: number, full: number): number {
  return Math.max(0, Math.min(1, (value - zero) / (full - zero)));
}

function count(value: number): string {
  return Math.round(value).toLocaleString("en-US");
}

function days(value: number): string {
  return `${count(value)} ${value === 1 ? "day" : "days"}`;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** `YYYY-MM-DD` as the Studio's `fmtDay` shows it: "Nov 18". */
function dayText(isoDay: string): string | null {
  const m = /^\d{4}-(\d{2})-(\d{2})$/.exec(isoDay);
  const month = m ? MONTHS[Number(m[1]) - 1] : undefined;
  return month === undefined ? null : `${month} ${Number(m![2])}`;
}

function ratioText(ratio: number): string {
  return ratio >= 10 ? String(Math.round(ratio)) : String(Math.round(ratio * 10) / 10);
}

/**
 * The fewest days whose dated tokens reach half the dated total, taking the
 * busiest days first. Null when no day has positive usage.
 */
export function fewestDaysForHalf(dailyTokens: readonly number[]): { readonly days: number; readonly activeDays: number } | null {
  const positive = dailyTokens.filter((tokens) => tokens > 0).sort((a, b) => b - a);
  const total = positive.reduce((sum, tokens) => sum + tokens, 0);
  if (total <= 0) return null;
  let covered = 0;
  for (let i = 0; i < positive.length; i += 1) {
    covered += positive[i]!;
    if (covered * 2 >= total) return { days: i + 1, activeDays: positive.length };
  }
  return { days: positive.length, activeDays: positive.length };
}

/** Models with output, ignoring usage no transcript named. */
function namedModelsWithOutput(report: NoteInputs["report"]) {
  return report.models.filter(
    (m) => m.tokens.outputTokens > 0 && m.model !== "unknown" && m.model !== "default",
  );
}

/** Confirmed plans only: `subscriptionRoi` stays null until the user confirms a paid plan. */
export function subscriptionRoiNote(roi: SubscriptionRoi | null): Note | null {
  if (roi === null || !(roi.multiple >= SUBSCRIPTION_ROI_MIN_MULTIPLE)) return null;
  const single = new Set(roi.plans.map((plan) => plan.planId)).size === 1;
  const plan = roi.plans[0]!;
  // "Other plan" names nothing, so it stays "Your plan".
  const name = plan.planId === "other" ? "Your plan" : plan.label;
  const subject = single ? name : "Your plans";
  const cost = single ? "it cost" : "they cost";
  return {
    id: "subscription-roi",
    line: `${subject} gave you ${ratioText(roi.multiple)}× what ${cost}, at API prices.`,
    value: roi.multiple,
    strength: ramp(roi.multiple, SUBSCRIPTION_ROI_MIN_MULTIPLE, 10),
    citesUsd: true,
  };
}

// Season refreshes edit this table: rules and their copy live here only.
// Equal strengths keep table order.
export const NOTE_RULES: readonly NoteRule[] = [
  {
    id: "multi-agent-days",
    evaluate: ({ report, activityByDay }) => {
      let multi = 0;
      for (const providers of activityByDay.values()) if (providers.size >= 2) multi += 1;
      if (multi < MULTI_AGENT_MIN_DAYS || report.activeDays === 0) return null;
      return {
        id: "multi-agent-days",
        line: `You used 2 or more agents on ${days(multi)}. Quite the ensemble.`,
        value: multi,
        strength: ramp(multi / report.activeDays, 0.1, 0.7),
        restates: "multi-agent-conductor",
      };
    },
  },
  {
    id: "peak-vs-typical",
    evaluate: ({ report }) => {
      const peak = report.dailyPeak;
      if (peak === null || peak.ratio === null || peak.ratio < PEAK_MIN_RATIO) return null;
      const day = dayText(peak.localDay);
      if (day === null) return null;
      // A busier day may be missing from partial history, so that peak is only the busiest seen.
      const which = peak.qualifier === "record" ? "busiest day" : "busiest observed day";
      return {
        id: "peak-vs-typical",
        line: `${day}, your ${which}, ran ${ratioText(peak.ratio)}× a typical one. What happened there?`,
        value: peak.ratio,
        strength: ramp(peak.ratio, PEAK_MIN_RATIO, 10),
      };
    },
  },
  {
    id: "concentration",
    evaluate: ({ report, datedDailyTokens }) => {
      const half = fewestDaysForHalf(datedDailyTokens);
      if (half === null || half.activeDays < CONCENTRATION_MIN_DAYS) return null;
      const share = half.days / half.activeDays;
      if (share > CONCENTRATION_MAX_SHARE) return null;
      // Usage without a day, or from a source read only in part, is missing here, so the claim covers dated usage only.
      const partial = report.dailyAttribution.unattributedTokens > 0 || report.hasPartialCoverage;
      const usage = partial ? "your dated token usage" : "your token usage";
      const who = half.days === 1 ? "A single day" : `Just ${days(half.days)}`;
      // The busiest days can overshoot half by a lot.
      return {
        id: "concentration",
        line: `${who} accounted for at least half ${usage}.`,
        value: half.days,
        strength: ramp(1 - share, 1 - CONCENTRATION_MAX_SHARE, 0.97),
      };
    },
  },
  {
    id: "model-loyalty",
    evaluate: ({ report }) => {
      const top = namedModelsWithOutput(report)[0];
      if (top === undefined || top.share < LOYALTY_MIN_SHARE) return null;
      // Floor, so 99.6% never reads as all of it.
      const percent = Math.floor(top.share * 100);
      // Loyalist names a model's share only with a single agent; across agents it names the agent's.
      const singleAgent = report.providers.filter((p) => p.tokens.outputTokens > 0).length === 1;
      return {
        id: "model-loyalty",
        line: `${percent}% of your output came from ${top.model}. You know what you like.`,
        value: percent,
        strength: ramp(top.share, LOYALTY_MIN_SHARE, 1),
        ...(singleAgent ? { restates: "loyalist" as const } : {}),
      };
    },
  },
  {
    id: "model-hopper",
    evaluate: ({ report }) => {
      const models = namedModelsWithOutput(report);
      const top = models[0];
      if (top === undefined || models.length < HOPPER_MIN_MODELS || top.share > HOPPER_MAX_TOP_SHARE) return null;
      // Unnamed output could hide a model above the ceiling.
      if (models.reduce((sum, m) => sum + m.share, 0) < HOPPER_MIN_NAMED_SHARE) return null;
      // Ceil, so "none above" holds for the top model.
      const ceiling = Math.ceil(top.share * 100);
      return {
        id: "model-hopper",
        line: `${count(models.length)} models tried, none above ${ceiling}% of your output. A true sampler.`,
        value: models.length,
        strength: (ramp(models.length, HOPPER_MIN_MODELS, 15) + ramp(HOPPER_MAX_TOP_SHARE - top.share, 0, 0.25)) / 2,
      };
    },
  },
  {
    id: "subscription-roi",
    evaluate: ({ report }) => subscriptionRoiNote(report.subscriptionRoi),
  },
];

function byStrength(notes: Note[]): Note[] {
  // Array sort is stable, so equal strengths keep table order.
  return notes.sort((a, b) => b.strength - a.strength);
}

export function deriveNotes(inputs: NoteInputs): Note[] {
  const notes: Note[] = [];
  for (const rule of NOTE_RULES) {
    const candidate = rule.evaluate(inputs);
    if (candidate !== null) notes.push(candidate);
  }
  return byStrength(notes);
}

/** `notes` with the ROI note re-derived, for when the Studio saves new plans. */
export function withSubscriptionRoiNote(notes: readonly Note[], roi: SubscriptionRoi | null): Note[] {
  const others = notes.filter((note) => note.id !== "subscription-roi");
  const roiNote = subscriptionRoiNote(roi);
  if (roiNote === null) return others;
  // Re-inserting by table order first keeps ties in table order after the stable sort.
  const order = (note: Note) => NOTE_RULES.findIndex((rule) => rule.id === note.id);
  return byStrength([...others, roiNote].sort((a, b) => order(a) - order(b)));
}

/** The strongest note that adds a fact beyond `persona`'s own line. */
export function selectNote(notes: readonly Note[], persona: PersonaId): Note | null {
  return notes.find((note) => note.restates !== persona) ?? null;
}
