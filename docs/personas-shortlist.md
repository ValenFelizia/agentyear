# Personas with more personality

Ten candidates for the [#13 design session](https://github.com/valenfelizia/agentyear/issues/13). Each line uses example numbers. Thresholds and frequency are design guesses. Frequency means how often a candidate might qualify among recaps with enough data for its rule. Winning will be rarer.

Use the report year's grouped sessions, except where a rule names a different input. Active days come from `collectActivityByDay`. Timed starts use `startedAtUtc` in `hostTimeZone`. Measured durations use positive, finite `activeDurationMs`. Percentages use the eligible denominator for that rule. Skip missing measurements. Start with at least 70% coverage for optional fields, within the named provider or source where specified.

Each rule gives a qualifying threshold and a `full` value for score 1. Scores climb linearly between the two and cap at 1. Daily Builder is the no-match fallback and Loyalist ranks behind qualified behavioral personas. Use the score ranges below to compare contenders before choosing any tie order. [Current rules](../src/domain/persona.ts) · [Evidence types](../src/domain/types.ts) · [Fun Notes (#12)](https://github.com/valenfelizia/agentyear/issues/12)

## Pit Crew

- **Signal and threshold.** Sum `behavior.toolCalls` per session, including recorded child calls already rolled into the session. With at least 20 sessions with `behavior`, qualify when 40% log 20+ calls. Full at 75%.
- **Card.** “Your agents logged 20 or more tool calls in 56% of sessions with tool counts.”
- **Evidence.** New kind with session counts by tool-call bucket and a highlight at 20. Show the measured session count.
- **Overlap and frequency.** Likely uncommon. Competes with Marathoner when heavy tool use accompanies long sessions. Repeated short tool-heavy sessions can qualify on their own.

## Rubber Duck

- **Signal and threshold.** For `source = "claude"` sessions with `behavior`, count sessions with `behavior.messageCount >= 8` and zero summed `behavior.toolCalls`. Require at least 20 measured sessions from that source. Qualify at 35% of measured sessions, full at 65%. Start with one transcript source because adapters count message events differently.
- **Card.** “44% of measured Claude Code sessions logged at least 8 messages and zero tool calls.”
- **Evidence.** New kind with session counts split by fewer than 8 or 8+ messages and zero or any recorded calls.
- **Overlap and frequency.** Likely rare. Can beat Loyalist for people who often talk through work in one agent. Pit Crew can also qualify when someone alternates chat-heavy and tool-heavy sessions.

## The Dispatcher

- **Signal and threshold.** For `source = "codex"`, add an optional count of direct child runs launched per root session in the report year. Use the native `source.subagent.thread_spawn` parent relation the adapter already reads, the child's `localDay`, and distinct `(hostId, sessionId)` pairs before year splitting. Preserve the count through compaction. With at least 20 sessions with a measured count, qualify at 30% with at least 2 children, full at 65%. Older records without this count are unknown.
- **Card.** “You sent in two or more subagents in 41% of measured Codex sessions.”
- **Evidence.** New kind with sessions grouped by 0, 1, 2–4 and 5+ child runs. Store and display counts only.
- **Overlap and frequency.** Likely rare. Multi-Agent Conductor counts different providers used on a day. The Dispatcher can qualify with a single provider and often competes with Pit Crew when child runs add many tool calls.

## Clockwork

- **Signal and threshold.** Find the busiest pair of consecutive local start hours between 09:00 and 22:00, breaking ties toward the earlier pair. Use all timed starts as the denominator. Require 30 timed starts on at least 15 distinct `localDay` dates. Qualify at 55%, full at 85%.
- **Card.** “62% of your timed sessions started between 9 and 11 am.”
- **Evidence.** Reuse `hours` with the winning two bars highlighted.
- **Overlap and frequency.** Likely uncommon. Extends the time-of-day family into daytime. Its 55% minimum leaves room for a separate morning or night cluster to qualify and compete.

## The Encore

- **Signal and threshold.** Sort active local dates. Count a return when an active date follows at least 7 full inactive dates since the previous active date in the report year. With at least 12 active days, qualify at 4 returns, full at 10.
- **Card.** “You logged 6 returns after a week or more between active days.”
- **Evidence.** New kind with a calendar marking returns after gaps. The `day-grid` renderer can supply the layout.
- **Overlap and frequency.** Likely uncommon. Recognizes recurring use that Daily Builder would flatten into a count. It can compete with Relentless Shipper when a daily streak gives way to spaced-out returns.

## Tab Hoarder

- **Signal and threshold.** Sum the per-provider session-family counts in `collectActivityByDay` for each local date. With at least 20 active days, qualify when 45% have 8+ active sessions. Full at 80%.
- **Card.** “You had 8 or more agent sessions active on 53% of your active days.”
- **Evidence.** Reuse `sessions-per-day` with `highlightFrom = 8`.
- **Overlap and frequency.** Likely rare. Close to Sprinter, which requires short sessions and scores average volume. This version rewards regularly crowded days, including days with long sessions. Consider it as a Sprinter alternative if both would usually win for the same readers.

## The Homebody

- **Signal and threshold.** Group non-null `workspaceHash` by `(hostId, workspaceHash)`. With at least 30 known-workspace sessions across at least 3 distinct groups, qualify when the top group has 85% of those sessions. Full at 98%.
- **Card.** “You started 89% of your sessions with a known workspace in the same workspace.”
- **Evidence.** New kind with two bars, most-used workspace and all others. Output counts and shares only.
- **Overlap and frequency.** Likely uncommon. Can compete with Loyalist or Multi-Agent Conductor because one workspace can host many agents. A workspace is a location, so separate checkouts and machines count separately.

## The Understudy

- **Signal and threshold.** For the provider with the most output, rank known models by summed `models[*].outputTokens`. Require at least 30 sessions for that provider, at least 10 distinct sessions with output from the second model, and at least 70% of provider output attributed to named models. Qualify when the second model wrote 30% of provider output, full at 48%.
- **Card.** “Your second-most-used model wrote 38% of your output in Codex.”
- **Evidence.** Reuse `agent-models` for the top provider. The second bar shows the qualifying share.
- **Overlap and frequency.** Likely uncommon. Competes with Multi-Agent Conductor if someone splits both providers and models. It cannot meet single-provider Loyalist's 80% top-model rule at the same time. A permanent model switch can qualify, so the copy describes the annual split without claiming a deliberate pairing.

## Friday Closer

- **Signal and threshold.** Count Fridays among active local dates from `collectActivityByDay`. With at least 15 active days, qualify when 40% are Fridays. Full at 70%.
- **Card.** “47% of your active days were Fridays.”
- **Evidence.** Reuse `weekdays` with a Friday highlight in the presentation.
- **Overlap and frequency.** Likely rare. Can compete with Weekend Warrior when the working week spills into Saturday and Sunday. The card can verify the timetable without claiming a deploy happened.

## Two Gears

- **Signal and threshold.** Among measured `activeDurationMs` values, take the smaller of the share below 10 minutes and the share at or above 60 minutes. Require 30 measured sessions. Qualify at 25%, full at 45%.
- **Card.** “34% of your timed sessions logged under 10 minutes of activity, and 29% logged an hour or more.”
- **Evidence.** New kind with a duration histogram that highlights both tails and keeps the middle visible.
- **Overlap and frequency.** Likely uncommon. Sprinter and Marathoner use the median as a gate. Two Gears can qualify even when the median falls between their cutoffs.

## Recommended top 3

1. **Pit Crew.** Tool calls give it a recognizably agentic story. A per-session share captures recurring behavior and keeps a single runaway session from deciding the card.
2. **The Encore.** It recognizes people who return throughout the year without using agents daily. A calendar shows the pauses and returns at a glance.
3. **The Dispatcher.** It captures how a user delegates within one agent, a pattern the current lineup misses. Its place depends on reliable coverage for child-run counts.
