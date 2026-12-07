import { formatActiveDuration } from "./duration.js";
import { getLocalHour } from "./normalize.js";
import type {
  NormalizedSessionRecord,
  PersonaEvidence,
  PersonaId,
  PersonaResult,
  ProviderId,
  ProviderSummary,
} from "./types.js";

const MS_PER_DAY = 86_400_000;
const MS_PER_MINUTE = 60_000;
const NIGHT_HOURS = [22, 23, 0, 1, 2, 3] as const;
const MORNING_HOURS = [5, 6, 7, 8] as const;
const SESSIONS_PER_DAY_BUCKETS = 16;
const LONGEST_SESSIONS_SHOWN = 10;
const AGENT_MODELS_SHOWN = 5;
const CONDUCTOR_MIN_SESSIONS = 12;
const HOUR_RULE_MIN_SESSIONS = 12;
const HOUR_RULE_MIN_DAYS = 5;
const WEEKEND_MIN_DAYS = 8;
const MARATHON_MIN_MEASURED_SESSIONS = 10;
const SPRINT_MIN_MEASURED_SESSIONS = 10;
const SPRINT_MIN_DAYS = 5;

const PROVIDER_LABELS: Readonly<Record<ProviderId, string>> = {
  claude: "Claude Code",
  codex: "Codex",
  opencode: "OpenCode",
  antigravity: "Antigravity",
};

export interface DerivePersonasInput {
  readonly year: number;
  /** Last day the day grids can show as active or idle; later days are drawn as not yet happened. */
  readonly asOfLocalDay: string;
  /** Sessions already filtered to `year`. */
  readonly sessions: readonly NormalizedSessionRecord[];
  /** Sorted by output share, descending. */
  readonly providers: readonly ProviderSummary[];
}

export interface DerivedPersonas {
  readonly persona: PersonaResult;
  readonly alternatePersona: PersonaResult | null;
}

interface PersonaSignals {
  readonly year: number;
  readonly sessionCount: number;
  readonly activeDays: number;
  readonly spanDays: number;
  readonly providers: readonly ProviderSummary[];
  readonly timedSessions: number;
  readonly timedDays: number;
  readonly sessionsByHour: readonly number[];
  readonly activeDaysByWeekday: readonly number[];
  readonly dailyOutputTokens: readonly (number | null)[];
  readonly dailySessions: readonly number[];
  readonly lastDayIndex: number;
  readonly streak: { readonly length: number; readonly start: number; readonly end: number };
  /** Active durations, longest first. */
  readonly durationsMs: readonly number[];
  readonly medianDurationMs: number | null;
  readonly providerMonthlyOutput: ReadonlyMap<ProviderId, readonly number[]>;
  readonly modelOutputByProvider: ReadonlyMap<ProviderId, ReadonlyMap<string, number>>;
}

/**
 * `value` must reach `threshold` to qualify. The score runs from 0 at `threshold`
 * to 1 at `full`, so personas measured in different units compete on one scale.
 */
interface Measurement {
  readonly value: number;
  readonly threshold: number;
  readonly full: number;
}

interface PersonaRule {
  readonly id: PersonaId;
  readonly title: string;
  readonly accent: string;
  readonly fallback?: true;
  /** Null when the persona's precondition fails outright. */
  readonly measure: (s: PersonaSignals) => Measurement | null;
  readonly line: (s: PersonaSignals) => string;
  readonly evidence: (s: PersonaSignals) => PersonaEvidence;
}

function pct(ratio: number): string {
  return `${Math.round(ratio * 100)}%`;
}

function count(value: number): string {
  return Math.round(value).toLocaleString("en-US");
}

const NUMBER_WORDS = ["Zero", "One", "Two", "Three", "Four", "Five", "Six"];

function hourShare(s: PersonaSignals, hours: readonly number[]): number {
  const inWindow = hours.reduce((sum, h) => sum + (s.sessionsByHour[h] ?? 0), 0);
  return s.timedSessions > 0 ? inWindow / s.timedSessions : 0;
}

function measureHourShare(s: PersonaSignals, hours: readonly number[]): Measurement | null {
  return s.timedSessions >= HOUR_RULE_MIN_SESSIONS && s.timedDays >= HOUR_RULE_MIN_DAYS
    ? { value: hourShare(s, hours), threshold: 0.35, full: 0.7 }
    : null;
}

function hourShareLine(s: PersonaSignals, hours: readonly number[], window: string): string {
  const sessions = s.timedSessions === s.sessionCount ? "sessions" : "sessions with a known start hour";
  return `${pct(hourShare(s, hours))} of your ${sessions} started between ${window}.`;
}

function weekendShare(s: PersonaSignals): number {
  const weekend = (s.activeDaysByWeekday[5] ?? 0) + (s.activeDaysByWeekday[6] ?? 0);
  return s.activeDays > 0 ? weekend / s.activeDays : 0;
}

function maxDurationMs(s: PersonaSignals): number {
  return s.durationsMs[0] ?? 0;
}

const MARATHON_SESSION_MS = 4 * 60 * MS_PER_MINUTE;
const SPRINT_MEDIAN_MS = 10 * MS_PER_MINUTE;

type PersonaPresentation = Omit<PersonaRule, "measure">;

// The remaining entries are in tie-break order after the fallback.
const PERSONA_RULES: readonly [PersonaPresentation, ...PersonaRule[]] = [
  {
    id: "daily-builder",
    title: "Daily Builder",
    accent: "#ecebe6",
    line: (s) =>
      s.sessionCount === 0
        ? `No sessions recorded in ${s.year} yet.`
        : `${count(s.activeDays)} active ${s.activeDays === 1 ? "day" : "days"} and ${count(s.sessionCount)} ${s.sessionCount === 1 ? "session" : "sessions"} in ${s.year}.`,
    evidence: (s) => ({
      kind: "day-grid",
      year: s.year,
      dailyOutputTokens: s.dailyOutputTokens,
      lastDayIndex: s.lastDayIndex,
    }),
  },
  {
    id: "multi-agent-conductor",
    title: "Multi-Agent Conductor",
    accent: "#e3b25a",
    measure: (s) => s.sessionCount >= CONDUCTOR_MIN_SESSIONS
      ? { value: s.providers[2]?.share ?? 0, threshold: 0.15, full: 0.3 }
      : null,
    line: (s) => {
      const agents = s.providers.filter((p) => p.tokens.outputTokens > 0).length;
      return `${NUMBER_WORDS[agents] ?? count(agents)} agents, and none wrote more than ${pct(s.providers[0]?.share ?? 0)} of your output.`;
    },
    evidence: (s) => {
      const providers = s.providers.filter((p) => p.share > 0).map((p) => p.provider);
      return {
        kind: "agent-months",
        providers,
        monthlyOutputTokens: Array.from({ length: 12 }, (_, month) =>
          providers.map((p) => s.providerMonthlyOutput.get(p)?.[month] ?? 0),
        ),
      };
    },
  },
  {
    id: "night-owl",
    title: "Night Owl",
    accent: "#8fa8e0",
    measure: (s) => measureHourShare(s, NIGHT_HOURS),
    line: (s) => hourShareLine(s, NIGHT_HOURS, "10 pm and 4 am"),
    evidence: (s) => ({
      kind: "hours",
      sessionsByHour: s.sessionsByHour,
      highlightHours: NIGHT_HOURS,
    }),
  },
  {
    id: "early-bird",
    title: "Early Bird",
    accent: "#f0b48a",
    measure: (s) => measureHourShare(s, MORNING_HOURS),
    line: (s) => hourShareLine(s, MORNING_HOURS, "5 am and 9 am"),
    evidence: (s) => ({
      kind: "hours",
      sessionsByHour: s.sessionsByHour,
      highlightHours: MORNING_HOURS,
    }),
  },
  {
    id: "relentless-shipper",
    title: "Relentless Shipper",
    accent: "#93c08a",
    measure: (s) => ({ value: s.streak.length, threshold: 30, full: 120 }),
    line: (s) =>
      `A ${s.streak.length}-day streak, and ${count(s.activeDays)} active days out of ${count(s.spanDays)}.`,
    evidence: (s) => ({
      kind: "streak-grid",
      year: s.year,
      dailyOutputTokens: s.dailyOutputTokens,
      lastDayIndex: s.lastDayIndex,
      streakStartIndex: s.streak.start,
      streakEndIndex: s.streak.end,
    }),
  },
  {
    id: "weekend-warrior",
    title: "Weekend Warrior",
    accent: "#e8836f",
    measure: (s) => s.activeDays >= WEEKEND_MIN_DAYS
      ? { value: weekendShare(s), threshold: 0.4, full: 0.7 }
      : null,
    line: (s) => `${pct(weekendShare(s))} of your active days fell on a weekend.`,
    evidence: (s) => ({
      kind: "weekdays",
      activeDaysByWeekday: s.activeDaysByWeekday,
    }),
  },
  {
    id: "marathoner",
    title: "Marathoner",
    accent: "#b39ddb",
    measure: (s) =>
      s.durationsMs.length >= MARATHON_MIN_MEASURED_SESSIONS &&
      s.medianDurationMs !== null && maxDurationMs(s) > MARATHON_SESSION_MS
        ? { value: s.medianDurationMs, threshold: 45 * MS_PER_MINUTE, full: 120 * MS_PER_MINUTE }
        : null,
    line: (s) =>
      `Median session ${formatActiveDuration(s.medianDurationMs)}, and your longest ran ${formatActiveDuration(maxDurationMs(s))}.`,
    evidence: (s) => ({
      kind: "longest-sessions",
      durationsMs: s.durationsMs.slice(0, LONGEST_SESSIONS_SHOWN),
      highlightAboveMs: MARATHON_SESSION_MS,
    }),
  },
  {
    id: "sprinter",
    title: "Sprinter",
    accent: "#6cc4b8",
    measure: (s) =>
      s.activeDays >= SPRINT_MIN_DAYS && s.durationsMs.length >= SPRINT_MIN_MEASURED_SESSIONS &&
      s.medianDurationMs !== null && s.medianDurationMs < SPRINT_MEDIAN_MS
        ? { value: s.sessionCount / s.activeDays, threshold: 8, full: 24 }
        : null,
    line: (s) =>
      `${(s.sessionCount / s.activeDays).toFixed(1)} sessions per active day, with a median of ${formatActiveDuration(s.medianDurationMs)} each.`,
    evidence: (s) => {
      const buckets = new Array<number>(SESSIONS_PER_DAY_BUCKETS).fill(0);
      for (const sessions of s.dailySessions) {
        if (sessions > 0) {
          const index = Math.min(sessions, SESSIONS_PER_DAY_BUCKETS) - 1;
          buckets[index] = (buckets[index] ?? 0) + 1;
        }
      }
      return { kind: "sessions-per-day", activeDaysBySessionCount: buckets, highlightFrom: 8 };
    },
  },
  {
    id: "loyalist",
    title: "Loyalist",
    accent: "#c9906f",
    fallback: true,
    measure: (s) => ({ value: s.providers[0]?.share ?? 0, threshold: 0.85, full: 1 }),
    line: (s) => {
      const top = s.providers[0];
      return top ? `${PROVIDER_LABELS[top.provider]} wrote ${pct(top.share)} of your output.` : "";
    },
    evidence: (s) => {
      const top = s.providers[0]!;
      const byModel = s.modelOutputByProvider.get(top.provider) ?? new Map<string, number>();
      return {
        kind: "agent-models",
        provider: top.provider,
        models: Array.from(byModel)
          .filter(([, output]) => output > 0)
          .sort(([ma, a], [mb, b]) => b - a || (ma < mb ? -1 : 1))
          .slice(0, AGENT_MODELS_SHOWN)
          .map(([model, output]) => ({ model, share: output / top.tokens.outputTokens })),
      };
    },
  },
];

function toResult(rule: PersonaPresentation, s: PersonaSignals): PersonaResult {
  return {
    id: rule.id,
    title: rule.title,
    line: rule.line(s),
    accent: rule.accent,
    evidence: rule.evidence(s),
  };
}

function utcDayMs(day: string): number {
  return Date.UTC(Number(day.slice(0, 4)), Number(day.slice(5, 7)) - 1, Number(day.slice(8, 10)));
}

function lastDayIndex(asOfLocalDay: string, yearStartMs: number, daysInYear: number): number {
  const index = Math.round((utcDayMs(asOfLocalDay) - yearStartMs) / MS_PER_DAY);
  return Number.isFinite(index) ? Math.min(daysInYear - 1, index) : daysInYear - 1;
}

function longestRun(dailySessions: readonly number[]): PersonaSignals["streak"] {
  let best = { length: 0, start: 0, end: 0 };
  let runStart = 0;
  for (let i = 0; i < dailySessions.length; i += 1) {
    if ((dailySessions[i] ?? 0) === 0) {
      runStart = i + 1;
    } else if (i - runStart + 1 > best.length) {
      best = { length: i - runStart + 1, start: runStart, end: i };
    }
  }
  return best;
}

function collectSignals(input: DerivePersonasInput): PersonaSignals {
  const yearStartMs = Date.UTC(input.year, 0, 1);
  const daysInYear = (Date.UTC(input.year + 1, 0, 1) - yearStartMs) / MS_PER_DAY;
  const sessionsByHour = new Array<number>(24).fill(0);
  const timedDays = new Set<number>();
  const dailyOutputTokens = new Array<number | null>(daysInYear).fill(null);
  const dailySessions = new Array<number>(daysInYear).fill(0);
  const durationsMs: number[] = [];
  const providerMonthlyOutput = new Map<ProviderId, number[]>();
  const modelOutputByProvider = new Map<ProviderId, Map<string, number>>();

  for (const session of input.sessions) {
    const dayIndex = Math.round((utcDayMs(session.localDay) - yearStartMs) / MS_PER_DAY);
    if (dayIndex >= 0 && dayIndex < daysInYear) {
      dailySessions[dayIndex] = (dailySessions[dayIndex] ?? 0) + 1;
      dailyOutputTokens[dayIndex] = (dailyOutputTokens[dayIndex] ?? 0) + session.totals.outputTokens;
    }

    try {
      const hour = getLocalHour(session.startedAtUtc, session.hostTimeZone);
      sessionsByHour[hour] = (sessionsByHour[hour] ?? 0) + 1;
      if (dayIndex >= 0 && dayIndex < daysInYear) timedDays.add(dayIndex);
    } catch {
      // A malformed start time or zone still counts toward the non-hour personas.
    }

    const ms = session.activeDurationMs;
    if (ms !== undefined && Number.isFinite(ms) && ms > 0) {
      durationsMs.push(ms);
    }

    const month = Number(session.localDay.slice(5, 7)) - 1;
    let monthly = providerMonthlyOutput.get(session.provider);
    if (!monthly) {
      monthly = new Array<number>(12).fill(0);
      providerMonthlyOutput.set(session.provider, monthly);
    }
    if (month >= 0 && month < 12) {
      monthly[month] = (monthly[month] ?? 0) + session.totals.outputTokens;
    }

    let byModel = modelOutputByProvider.get(session.provider);
    if (!byModel) {
      byModel = new Map<string, number>();
      modelOutputByProvider.set(session.provider, byModel);
    }
    for (const [model, tokens] of Object.entries(session.models)) {
      byModel.set(model, (byModel.get(model) ?? 0) + tokens.outputTokens);
    }
  }

  durationsMs.sort((a, b) => b - a);
  const upperMiddle = durationsMs[Math.floor((durationsMs.length - 1) / 2)];
  const lowerMiddle = durationsMs[Math.floor(durationsMs.length / 2)];
  const medianDurationMs = upperMiddle === undefined || lowerMiddle === undefined
    ? null
    : (upperMiddle + lowerMiddle) / 2;

  const activeDaysByWeekday = new Array<number>(7).fill(0);
  let activeDays = 0;
  let firstDay = -1;
  let lastDay = -1;
  dailySessions.forEach((sessions, index) => {
    if (sessions === 0) return;
    activeDays += 1;
    if (firstDay < 0) firstDay = index;
    lastDay = index;
    const mondayFirst = (new Date(yearStartMs + index * MS_PER_DAY).getUTCDay() + 6) % 7;
    activeDaysByWeekday[mondayFirst] = (activeDaysByWeekday[mondayFirst] ?? 0) + 1;
  });

  return {
    year: input.year,
    sessionCount: input.sessions.length,
    activeDays,
    spanDays: firstDay < 0 ? 0 : lastDay - firstDay + 1,
    providers: input.providers,
    timedSessions: sessionsByHour.reduce((sum, sessions) => sum + sessions, 0),
    timedDays: timedDays.size,
    lastDayIndex: Math.max(lastDay, lastDayIndex(input.asOfLocalDay, yearStartMs, daysInYear)),
    sessionsByHour,
    activeDaysByWeekday,
    dailyOutputTokens,
    dailySessions,
    streak: longestRun(dailySessions),
    durationsMs,
    medianDurationMs,
    providerMonthlyOutput,
    modelOutputByProvider,
  };
}

export function derivePersonas(input: DerivePersonasInput): DerivedPersonas {
  const signals = collectSignals(input);
  const [fallback, ...rules] = PERSONA_RULES;
  const ranked = rules.flatMap((rule, order) => {
    const m = rule.measure(signals);
    return m !== null && m.value >= m.threshold
      ? [{ rule, order, score: Math.min(1, (m.value - m.threshold) / (m.full - m.threshold)) }]
      : [];
  }).sort((a, b) =>
    Number(a.rule.fallback === true) - Number(b.rule.fallback === true) ||
    b.score - a.score || a.order - b.order
  );

  const [first, second] = ranked;
  return {
    persona: toResult(first?.rule ?? fallback, signals),
    alternatePersona: second ? toResult(second.rule, signals) : null,
  };
}
