import { formatActiveDuration } from "./duration.js";
import { displayModelName, isNamedModel } from "./modelName.js";
import { getLocalHour } from "./normalize.js";
import { collectActivityByDay, type ActivityByDay } from "./sessionRuns.js";
import type {
  NormalizedSessionRecord,
  PersonaEvidence,
  PersonaId,
  PersonaResult,
  PersonaRunnerUp,
  PersonaScore,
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
const PIT_CREW_MIN_SESSIONS = 20;
const PIT_CREW_CALL_THRESHOLD = 20;
const ENCORE_MIN_ACTIVE_DAYS = 12;
const ENCORE_MIN_INACTIVE_GAP_DAYS = 7;
const DISPATCHER_MIN_SESSIONS = 20;
const DISPATCHER_MIN_CHILDREN = 2;

const TOOL_CALL_BUCKETS = ["0", "1–4", "5–9", "10–19", "20–49", "50–99", "100+"] as const;
const TOOL_CALL_HIGHLIGHT_FROM = 4;
const CHILD_RUN_BUCKETS = ["0", "1", "2–4", "5+"] as const;
const CHILD_RUN_HIGHLIGHT_FROM = 2;

const PROVIDER_LABELS: Readonly<Record<ProviderId, string>> = {
  claude: "Claude Code",
  codex: "Codex",
  opencode: "OpenCode",
  antigravity: "Antigravity",
  pi: "Pi",
  "grok-build": "Grok Build",
  "grok-bot": "Grok Bot",
  copilot: "GitHub Copilot CLI",
  droid: "Factory Droid",
  hermes: "Hermes",
  cursor: "Cursor CLI",
  muse: "Muse",
  devin: "Devin CLI",
};

export interface DerivePersonasInput {
  readonly year: number;
  /** Last day the day grids can show as active or idle; later days are drawn as not yet happened. */
  readonly asOfLocalDay: string;
  /** Sessions already filtered to `year`. */
  readonly sessions: readonly NormalizedSessionRecord[];
  readonly activityByDay?: ActivityByDay;
  /** Sorted by output share, descending. */
  readonly providers: readonly ProviderSummary[];
}

export interface DerivedPersonas {
  readonly persona: PersonaResult;
  readonly alternatePersona: PersonaResult | null;
  readonly personaScores: readonly PersonaScore[];
  readonly runnersUp: readonly PersonaRunnerUp[];
}

const RUNNERS_UP_SHOWN = 2;

interface PersonaSignals {
  readonly year: number;
  readonly sessionCount: number;
  readonly activeDays: number;
  readonly multiAgentDays: number;
  readonly spanDays: number;
  readonly providers: readonly ProviderSummary[];
  readonly timedSessions: number;
  readonly sessionsByHour: readonly number[];
  readonly activeDaysByWeekday: readonly number[];
  readonly dailyOutputTokens: readonly (number | null)[];
  readonly dailyActive: readonly boolean[];
  readonly dailySessions: readonly number[];
  readonly dailyAgentCounts: readonly number[];
  readonly lastDayIndex: number;
  readonly streak: { readonly length: number; readonly start: number; readonly end: number };
  /** Active durations, longest first. */
  readonly durationsMs: readonly number[];
  readonly medianDurationMs: number | null;
  readonly modelOutputByProvider: ReadonlyMap<ProviderId, ReadonlyMap<string, number>>;
  readonly toolMeasuredSessions: number;
  readonly toolHeavySessions: number;
  readonly toolCallBuckets: readonly number[];
  readonly returnDayIndices: readonly number[];
  readonly codexSessionCount: number;
  readonly dispatcherMeasuredSessions: number;
  readonly dispatcherDelegatedSessions: number;
  readonly childRunBuckets: readonly number[];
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

function providersWithOutput(s: PersonaSignals): readonly ProviderSummary[] {
  return s.providers.filter((p) => p.tokens.outputTokens > 0);
}

function multiAgentDayShare(s: PersonaSignals): number {
  return s.activeDays > 0 ? s.multiAgentDays / s.activeDays : 0;
}

function topModelsForProvider(
  s: PersonaSignals,
  provider: ProviderSummary,
): readonly { readonly model: string; readonly share: number }[] {
  const byModel = s.modelOutputByProvider.get(provider.provider) ?? new Map<string, number>();
  return Array.from(byModel)
    .filter(([, output]) => output > 0)
    .sort(([ma, a], [mb, b]) => b - a || (ma < mb ? -1 : 1))
    .map(([model, output]) => ({ model, share: output / provider.tokens.outputTokens }));
}

function hourShare(s: PersonaSignals, hours: readonly number[]): number {
  const inWindow = hours.reduce((sum, h) => sum + (s.sessionsByHour[h] ?? 0), 0);
  return s.timedSessions > 0 ? inWindow / s.timedSessions : 0;
}

function measureHourShare(s: PersonaSignals, hours: readonly number[]): Measurement | null {
  return s.timedSessions >= HOUR_RULE_MIN_SESSIONS && s.activeDays >= HOUR_RULE_MIN_DAYS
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

function toolHeavyShare(s: PersonaSignals): number {
  return s.toolMeasuredSessions > 0 ? s.toolHeavySessions / s.toolMeasuredSessions : 0;
}

function dispatcherShare(s: PersonaSignals): number {
  return s.dispatcherMeasuredSessions > 0 ? s.dispatcherDelegatedSessions / s.dispatcherMeasuredSessions : 0;
}

function toolCallBucketIndex(calls: number): number {
  if (calls <= 0) return 0;
  if (calls <= 4) return 1;
  if (calls <= 9) return 2;
  if (calls <= 19) return 3;
  if (calls <= 49) return 4;
  if (calls <= 99) return 5;
  return 6;
}

function childRunBucketIndex(children: number): number {
  if (children <= 0) return 0;
  if (children === 1) return 1;
  if (children <= 4) return 2;
  return 3;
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
      s.activeDays === 0 && s.sessionCount === 0
        ? `No sessions recorded in ${s.year} yet.`
        : `${count(s.activeDays)} active ${s.activeDays === 1 ? "day" : "days"} and ${count(s.sessionCount)} ${s.sessionCount === 1 ? "session" : "sessions"} in ${s.year}.`,
    evidence: (s) => ({
      kind: "day-grid",
      year: s.year,
      dailyOutputTokens: s.dailyOutputTokens,
      dailyActive: s.dailyActive,
      lastDayIndex: s.lastDayIndex,
    }),
  },
  {
    id: "multi-agent-conductor",
    title: "Multi-Agent Conductor",
    accent: "#e3b25a",
    measure: (s) =>
      s.sessionCount >= CONDUCTOR_MIN_SESSIONS && providersWithOutput(s).length >= 2
        ? { value: multiAgentDayShare(s), threshold: 0.3, full: 0.7 }
        : null,
    line: (s) => `You ran 2+ agents on ${pct(multiAgentDayShare(s))} of your active days.`,
    evidence: (s) => ({
      kind: "multi-agent-days",
      year: s.year,
      dailyAgentCounts: s.dailyAgentCounts,
      lastDayIndex: s.lastDayIndex,
    }),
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
      dailyActive: s.dailyActive,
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
      `Median session ${formatActiveDuration(s.medianDurationMs)}. One session logged ${formatActiveDuration(maxDurationMs(s))} of activity.`,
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
    id: "pit-crew",
    title: "Pit Crew",
    accent: "#d8c964",
    measure: (s) =>
      s.toolMeasuredSessions >= PIT_CREW_MIN_SESSIONS &&
      s.sessionCount > 0 &&
      s.toolMeasuredSessions / s.sessionCount >= 0.7
        ? { value: toolHeavyShare(s), threshold: 0.4, full: 0.75 }
        : null,
    line: (s) => {
      const sessions = s.toolMeasuredSessions === s.sessionCount ? "your sessions" : "sessions with tool counts";
      return `Your agents logged 20+ tool calls in ${pct(toolHeavyShare(s))} of ${sessions}.`;
    },
    evidence: (s) => ({
      kind: "tool-calls-per-session",
      buckets: TOOL_CALL_BUCKETS.map((label, index) => ({ label, sessions: s.toolCallBuckets[index] ?? 0 })),
      highlightFromIndex: TOOL_CALL_HIGHLIGHT_FROM,
      measuredSessions: s.toolMeasuredSessions,
    }),
  },
  {
    id: "the-dispatcher",
    title: "The Dispatcher",
    accent: "#72b8d8",
    measure: (s) =>
      s.dispatcherMeasuredSessions >= DISPATCHER_MIN_SESSIONS &&
      s.codexSessionCount > 0 &&
      s.dispatcherMeasuredSessions / s.codexSessionCount >= 0.7
        ? { value: dispatcherShare(s), threshold: 0.3, full: 0.65 }
        : null,
    line: (s) => {
      const scope = s.dispatcherMeasuredSessions === s.codexSessionCount ? "Codex sessions" : "measured Codex sessions";
      return `You sent in two or more subagents in ${pct(dispatcherShare(s))} of ${scope}.`;
    },
    evidence: (s) => ({
      kind: "child-runs-per-session",
      buckets: CHILD_RUN_BUCKETS.map((label, index) => ({ label, sessions: s.childRunBuckets[index] ?? 0 })),
      highlightFromIndex: CHILD_RUN_HIGHLIGHT_FROM,
      measuredSessions: s.dispatcherMeasuredSessions,
    }),
  },
  {
    id: "the-encore",
    title: "The Encore",
    accent: "#df8db3",
    measure: (s) =>
      s.activeDays >= ENCORE_MIN_ACTIVE_DAYS
        ? { value: s.returnDayIndices.length, threshold: 4, full: 10 }
        : null,
    line: (s) =>
      `You logged ${count(s.returnDayIndices.length)} ${s.returnDayIndices.length === 1 ? "return" : "returns"} after a week or more between active days.`,
    evidence: (s) => ({
      kind: "return-grid",
      year: s.year,
      dailyOutputTokens: s.dailyOutputTokens,
      dailyActive: s.dailyActive,
      lastDayIndex: s.lastDayIndex,
      returnDayIndices: s.returnDayIndices,
    }),
  },
  {
    id: "loyalist",
    title: "Loyalist",
    accent: "#c9906f",
    fallback: true,
    measure: (s) => {
      const active = providersWithOutput(s);
      if (active.length === 0) return null;
      // The card lists the agent's models, so an agent whose logs name none has nothing to show.
      const topModel = topModelsForProvider(s, active[0]!)[0];
      if (topModel === undefined) return null;
      return active.length === 1
        ? { value: topModel.share, threshold: 0.8, full: 1 }
        : { value: active[0]!.share, threshold: 0.85, full: 1 };
    },
    line: (s) => {
      const active = providersWithOutput(s);
      if (active.length === 1) {
        const topModel = topModelsForProvider(s, active[0]!)[0];
        return topModel ? `${topModel.model} wrote ${pct(topModel.share)} of your output.` : "";
      }
      const top = active[0] ?? s.providers[0];
      return top ? `${PROVIDER_LABELS[top.provider]} wrote ${pct(top.share)} of your output.` : "";
    },
    evidence: (s) => {
      const top = providersWithOutput(s)[0] ?? s.providers[0]!;
      return {
        kind: "agent-models",
        provider: top.provider,
        models: topModelsForProvider(s, top).slice(0, AGENT_MODELS_SHOWN),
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
  const dailyOutputTokens = new Array<number | null>(daysInYear).fill(null);
  const dailySessions = new Array<number>(daysInYear).fill(0);
  const dailyAgentCounts = new Array<number>(daysInYear).fill(0);
  const durationsMs: number[] = [];
  const modelOutputByProvider = new Map<ProviderId, Map<string, number>>();
  const toolCallBuckets = new Array<number>(TOOL_CALL_BUCKETS.length).fill(0);
  let toolMeasuredSessions = 0;
  let toolHeavySessions = 0;
  const childRunBuckets = new Array<number>(CHILD_RUN_BUCKETS.length).fill(0);
  let codexSessionCount = 0;
  let dispatcherMeasuredSessions = 0;
  let dispatcherDelegatedSessions = 0;

  for (const session of input.sessions) {
    const dayIndex = Math.round((utcDayMs(session.localDay) - yearStartMs) / MS_PER_DAY);
    if (dayIndex >= 0 && dayIndex < daysInYear) {
      dailyOutputTokens[dayIndex] = (dailyOutputTokens[dayIndex] ?? 0) + session.totals.outputTokens;
    }

    try {
      const hour = getLocalHour(session.startedAtUtc, session.hostTimeZone);
      sessionsByHour[hour] = (sessionsByHour[hour] ?? 0) + 1;
    } catch {
      // A malformed start time or zone still counts toward the non-hour personas.
    }

    const ms = session.activeDurationMs;
    if (ms !== undefined && Number.isFinite(ms) && ms > 0) {
      durationsMs.push(ms);
    }

    if (session.behavior !== null) {
      let totalCalls = 0;
      for (const calls of Object.values(session.behavior.toolCalls)) {
        if (Number.isFinite(calls) && calls > 0) totalCalls += calls;
      }
      toolMeasuredSessions += 1;
      if (totalCalls >= PIT_CREW_CALL_THRESHOLD) toolHeavySessions += 1;
      const bucket = toolCallBucketIndex(totalCalls);
      toolCallBuckets[bucket] = (toolCallBuckets[bucket] ?? 0) + 1;
    }

    if (session.provider === "codex") {
      codexSessionCount += 1;
      const children = session.source === "codex" ? session.run?.directChildRunCount : undefined;
      if (children !== undefined && Number.isInteger(children) && children >= 0) {
        dispatcherMeasuredSessions += 1;
        if (children >= DISPATCHER_MIN_CHILDREN) dispatcherDelegatedSessions += 1;
        const bucket = childRunBucketIndex(children);
        childRunBuckets[bucket] = (childRunBuckets[bucket] ?? 0) + 1;
      }
    }

    let byModel = modelOutputByProvider.get(session.provider);
    if (!byModel) {
      byModel = new Map<string, number>();
      modelOutputByProvider.set(session.provider, byModel);
    }
    for (const [model, tokens] of Object.entries(session.models)) {
      const name = displayModelName(model);
      if (!isNamedModel(name)) continue;
      byModel.set(name, (byModel.get(name) ?? 0) + tokens.outputTokens);
    }
  }

  durationsMs.sort((a, b) => b - a);
  const upperMiddle = durationsMs[Math.floor((durationsMs.length - 1) / 2)];
  const lowerMiddle = durationsMs[Math.floor(durationsMs.length / 2)];
  const medianDurationMs = upperMiddle === undefined || lowerMiddle === undefined
    ? null
    : (upperMiddle + lowerMiddle) / 2;

  const activeDaysByWeekday = new Array<number>(7).fill(0);
  const returnDayIndices: number[] = [];
  let activeDays = 0;
  let multiAgentDays = 0;
  let firstDay = -1;
  let lastDay = -1;
  const activityByDay = input.activityByDay ?? collectActivityByDay(input.sessions, input.year);
  for (const [day, providers] of activityByDay) {
    const index = Math.round((utcDayMs(day) - yearStartMs) / MS_PER_DAY);
    if (!(index >= 0 && index < daysInYear)) continue;
    dailyAgentCounts[index] = providers.size;
    dailySessions[index] = [...providers.values()].reduce((sum, sessions) => sum + sessions, 0);
  }
  dailySessions.forEach((sessions, index) => {
    if (sessions === 0) return;
    if (lastDay >= 0 && index - lastDay - 1 >= ENCORE_MIN_INACTIVE_GAP_DAYS) {
      returnDayIndices.push(index);
    }
    activeDays += 1;
    if ((dailyAgentCounts[index] ?? 0) >= 2) {
      multiAgentDays += 1;
    }
    if (firstDay < 0) firstDay = index;
    lastDay = index;
    const mondayFirst = (new Date(yearStartMs + index * MS_PER_DAY).getUTCDay() + 6) % 7;
    activeDaysByWeekday[mondayFirst] = (activeDaysByWeekday[mondayFirst] ?? 0) + 1;
  });

  return {
    year: input.year,
    sessionCount: input.sessions.length,
    activeDays,
    multiAgentDays,
    spanDays: firstDay < 0 ? 0 : lastDay - firstDay + 1,
    providers: input.providers,
    timedSessions: sessionsByHour.reduce((sum, sessions) => sum + sessions, 0),
    lastDayIndex: Math.max(lastDay, lastDayIndex(input.asOfLocalDay, yearStartMs, daysInYear)),
    sessionsByHour,
    activeDaysByWeekday,
    dailyOutputTokens,
    dailyActive: dailySessions.map((sessions) => sessions > 0),
    dailySessions,
    dailyAgentCounts,
    streak: longestRun(dailySessions),
    durationsMs,
    medianDurationMs,
    modelOutputByProvider,
    toolMeasuredSessions,
    toolHeavySessions,
    toolCallBuckets,
    returnDayIndices,
    codexSessionCount,
    dispatcherMeasuredSessions,
    dispatcherDelegatedSessions,
    childRunBuckets,
  };
}

/**
 * A runner-up qualified too, so it never reads as 0%; and it lost, so it never reads as 100%,
 * even when Loyalist (ranked last whatever its score) or a tie outscores the winner.
 */
function closenessPercent(score: number, winnerScore: number): number {
  const ratio = winnerScore > 0 ? score / winnerScore : 1;
  return Math.min(99, Math.max(1, Math.floor(ratio * 100)));
}

export function derivePersonas(input: DerivePersonasInput): DerivedPersonas {
  const signals = collectSignals(input);
  const [fallback, ...rules] = PERSONA_RULES;
  const personaScores: PersonaScore[] = [];
  const ranked: { readonly rule: PersonaRule; readonly order: number; readonly score: number }[] = [];

  rules.forEach((rule, order) => {
    const m = rule.measure(signals);
    if (m === null) {
      personaScores.push({ id: rule.id, qualified: false });
      return;
    }
    const qualified = m.value >= m.threshold;
    const score = Math.max(0, Math.min(1, (m.value - m.threshold) / (m.full - m.threshold)));
    personaScores.push({
      id: rule.id,
      qualified,
      value: m.value,
      threshold: m.threshold,
      full: m.full,
      score,
    });
    if (qualified) {
      ranked.push({ rule, order, score });
    }
  });

  ranked.sort((a, b) =>
    Number(a.rule.fallback === true) - Number(b.rule.fallback === true) ||
    b.score - a.score || a.order - b.order
  );

  const [first, second] = ranked;
  return {
    persona: toResult(first?.rule ?? fallback, signals),
    alternatePersona: second ? toResult(second.rule, signals) : null,
    personaScores,
    runnersUp: ranked.slice(1, 1 + RUNNERS_UP_SHOWN).map(({ rule, score }) => ({
      id: rule.id,
      title: rule.title,
      accent: rule.accent,
      closenessPercent: closenessPercent(score, first!.score),
    })),
  };
}
