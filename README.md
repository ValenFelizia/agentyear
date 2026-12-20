<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/wordmark-dark.svg">
    <img alt="agentyear" src="docs/assets/wordmark-light.svg" width="300">
  </picture>
</p>

<h3 align="center">Your year with AI coding agents, wrapped.</h3>

<p align="center">
  Make a 6-second reel and trading card from your local sessions in<br>
  <strong>Claude Code, Codex, OpenCode, Antigravity, Pi, Grok Build, Grok Bot, GitHub Copilot CLI, Factory Droid, Hermes, Cursor CLI, Muse, and Devin CLI</strong>.
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/agentyear"><img alt="npm" src="https://img.shields.io/npm/v/agentyear?color=e3b25a&label=npm&style=flat-square"></a>
  <a href="./LICENSE"><img alt="license" src="https://img.shields.io/badge/license-MIT-2b2a31?style=flat-square"></a>
  <img alt="node" src="https://img.shields.io/badge/node-%E2%89%A522.15-2b2a31?style=flat-square">
</p>

<p align="center">
  <img alt="Six-second sample reel with 1.35B tokens, agent bands, a standout stat, and the Multi-Agent Conductor card" src="docs/assets/reel-demo.gif" width="600">
</p>

<p align="center">
  <a href="#quick-start">Quick start</a> &nbsp;·&nbsp;
  <a href="#wrapped-reveal--6s-export-reel">Wrapped &amp; Reel</a> &nbsp;·&nbsp;
  <a href="#cards--themes">Cards &amp; Themes</a> &nbsp;·&nbsp;
  <a href="#supported-agents">Agents</a> &nbsp;·&nbsp;
  <a href="#private-by-design">Privacy &amp; Audit</a> &nbsp;·&nbsp;
  <a href="#commands">Commands</a>
</p>

## Quick start

```bash
npx agentyear
```

Use [Node 22.15+](https://nodejs.org) or run `bunx agentyear` with Bun. No native compilation (`node-gyp`-free) on macOS, Linux, or Windows.

- Run `npx agentyear --no-open` for a terminal preview with no file writes or server.
- Run `npx agentyear --demo` to try the full summary, Wrapped, Guess your year, cards, and Export Reel on bundled sample data without reading or writing local history. Demo defaults to the 2026 sample year; add `--year YYYY` to generate the sample for another year.
- Try the [live preview](https://valenfelizia.github.io/agentyear/) for sample Wrapped stats, Guess your year, and the 12-persona card studio.
- See [what each command touches](AUDIT.md#what-each-command-touches) or [give your coding agent the audit prompt](#check-it-yourself).

## Wrapped reveal & 6s Export Reel

`agentyear` reads local session history, prints a terminal summary, and opens Studio on `127.0.0.1`.

- **Wrapped reveal.** Interactive Press Ink cards show tokens processed, tokens written by agents, Peak Hour, Model of the Year, proportional agent bands, your strongest Standout stat, and your Persona.
- **Guess your year.** Pick your peak hour, top model, and top agent in Studio or ahead of time with `--guess`. Search 168 models offline from `models.dev`, with exact and same-family grading.
- **6s Export Reel.** Export a Horizontal or Story reel in one click. Studio encodes H.264 MP4 with WebCodecs and falls back to pure-JS GIF, with zero new runtime dependencies.

## Cards & themes

Export a Horizontal or Story PNG. **Hide USD** removes every dollar amount.

| View | What it shows |
| --- | --- |
| Persona | Archetype, strongest stat, output tokens, sessions, active days, and streak |
| Numbers | Processed tokens, per-agent totals, weekly or monthly activity, and token breakdown |
| API Cost | Estimated API cost, uncached input pricing for comparison, cache savings, and plan ROI if you confirm what you paid for plans such as Claude Pro or ChatGPT Plus |

Choose a **Theme** in Studio. **Poster** uses an editorial layout. **Trading card** gives each persona woodblock animal art and uses your strongest stat as its special ability. **Receipt** prints per-agent line items, cache savings as a discount, and your persona as the cashier stamp. **Terminal / CRT** renders the card as a phosphor-green terminal with a `$ agentyear --year 2026` prompt, scanlines, block-bar evidence and agent-mix meters. **Boring v0** keeps the original launch look.

<p align="center">
  <img alt="Sample Multi-Agent Conductor trading card with an octopus and the Sampler ability" src="docs/assets/card-trading-card.png" width="350">
</p>

<details>
<summary>How personas are earned</summary>

### 12 personas

Each persona shows the stat that earned it. Specialists have minimum data thresholds.

| Persona | What earns it | Persona | What earns it |
| --- | --- | --- | --- |
| **Multi-Agent Conductor** | 2+ agents on the same day, on 30%+ of your active days | **Sprinter** | Many short sessions per active day |
| **Night Owl** | Sessions clustered between 10 pm and 4 am | **Pit Crew** | 40%+ of sessions logging 20 or more tool calls |
| **Early Bird** | Agents already shipping between 5 am and 9 am | **The Dispatcher** | 30%+ of Codex sessions spawning 2+ direct subagents |
| **Relentless Shipper** | A 30+ day streak backed by sustained active days | **The Encore** | 4+ returns after stepping away for a week or more |
| **Weekend Warrior** | An unusual share of active days on Saturdays and Sundays | **Loyalist** | One agent wrote 85%+ of your output (or one model wrote 80%+ on a single-agent history) |
| **Marathoner** | Long active sessions by median and record | **Daily Builder** | Steady shipping with no extremes (the default) |

</details>

## Supported agents

| Agent | Default location | Override |
| --- | --- | --- |
| **Claude Code** | `~/.claude/projects` | `CLAUDE_CONFIG_DIR` |
| **Codex** | `~/.codex/sessions`, `~/.codex/archived_sessions` | `CODEX_HOME` |
| **OpenCode** | `~/.local/share/opencode` and platform equivalents | `OPENCODE_DATA_DIR` |
| **Antigravity** | `~/.gemini/antigravity/brain` and platform equivalents | `ANTIGRAVITY_DATA_DIR` |
| **GitHub Copilot CLI** | `~/.copilot/session-store.db` and `~/.copilot/session-state` | `COPILOT_HOME` |
| **Factory Droid** | `~/.factory/sessions` | `FACTORY_HOME` |
| **Hermes** | `~/.hermes/state.db` | `HERMES_HOME` |
| **Cursor CLI** | `~/.cursor/chats` | `CURSOR_HOME` |
| **Muse** | `$XDG_DATA_HOME/muse/sessions` (default `~/.local/share/muse/sessions`) | `MUSE_DATA_DIR` |
| **Devin CLI** | `$XDG_DATA_HOME/devin/cli/sessions.db` (default `~/.local/share/devin/cli/sessions.db`) | `DEVIN_CLI_HOME` |
| **Pi** | `~/.pi/agent/sessions` | `PI_CODING_AGENT_SESSION_DIR`, `PI_CODING_AGENT_DIR`, or `sessionDir` in Pi's `settings.json` |
| **Grok Build, Grok Bot** | `~/.t3/userdata/usage-cursor-account-cache-v*.json` (T3 Code Cursor cache) | `T3_HOME` |
| **T3 Code scan cache** | `~/.t3/userdata/usage-scan-cache-v*.json` (fills in pruned sessions) | `T3_HOME` |
| **Antigravity via T3 Code** | `~/.t3/userdata/usage-antigravity-cache-v*.json` (fills in tokenless transcripts) | `T3_HOME` |

Cursor CLI stores session dates without token counts. When T3 Code has usage for the same session, the recap counts it once under Grok Build or Grok Bot. Other Cursor CLI sessions show partial coverage.

Copilot, Droid, and Hermes can report totals for a session or model window. The recap includes those totals without assigning them to individual days. SQLite databases open read-only.

Set `AGENTYEAR_HOME` to move the `~/.agentyear` ledger. Antigravity totals can differ from T3 Code because agentyear covers the full year and deduplicates retries in older conversations.

## Keep next year's history

Claude Code deletes transcripts after 30 days by default. `npx agentyear keep` snapshots current sessions and installs a Claude Code `SessionEnd` hook. The ledger keeps token counts, models, timestamps, and costs, with no prompts or tool output.

`keep` shows planned edits and asks before writing external settings. `--yes` skips confirmation. Without it, non-TTY runs exit with code 2.

<details>
<summary>Hook, retention, and uninstall</summary>

- With `npm i -g agentyear`, the hook uses the absolute binary path for faster, offline runs. Claude Code must support exec-form `args`. Otherwise (including pnpm, Bun, and Volta globals), the hook pins `npx agentyear@<version>` to the version that ran `keep`. Update with `npm i -g agentyear@latest` or `npx agentyear@latest keep`. Rerun `agentyear keep` after switching Node with `nvm`, `fnm`, or `Volta`.
- `--raise-retention` sets Claude Code's `cleanupPeriodDays` to 365 and T3 Code's `usageHistoryRetentionDays` to unlimited to catch missed sessions. The diff warns that full Claude transcripts (file contents, command output, pasted text) can take hundreds of MB and stay visible in `--resume`.
- `--no-hook` just snapshots. `npx agentyear keep --uninstall` reverts only settings changed by `keep`, removes the hook from every Claude profile, and preserves the ledger. Run it with the current version before downgrading.
- Ask your agent to run `npx agentyear keep --dry-run`, show the diff, and then run `npx agentyear keep --yes` after approval.

</details>

## One recap from several machines

Collect numbers-only bundles without a browser, then render one card without copying raw logs or opening Studio.

```bash
# On each machine (prints numbers-only JSON to stdout, needs no browser):
npx agentyear collect --year 2026 > desktop.json
ssh laptop npx agentyear collect --year 2026 > laptop.json

# Where Chrome, Edge, or Chromium is installed:
npx agentyear render --from desktop=desktop.json --from laptop=laptop.json \
  --view persona --format story --theme receipt --hide-usd --out wrapped-2026.png
```

`render` merges bundles before computing totals, active days, streaks, and personas. It saves the same PNG as Studio's **Download PNG**.

<details>
<summary>Deduplication, incomplete bundles, and browser selection</summary>

- Missing, empty, or unreadable files are `missing` or `invalid` and omitted (`partial: true`). Files over 64 MB, with impossible dates, or for the wrong year are `invalid`.
- The newest bundle per machine wins. Older ones are `superseded`. Machine-local session IDs count on both machines. Grok Build and Grok Bot usage from T3 Code's Cursor account cache counts once. Ambiguous copies appear under `possibleOverlap`.
- Without a supported browser, `render` exits with code 1 and prints JSON with `png: null`. Set `AGENTYEAR_BROWSER` to choose Chrome, Edge, or Chromium. `--from -` reads stdin.

</details>

## What a week of your Codex plan is worth

```bash
npx agentyear quota
```

Estimate the API value of 100% of your weekly quota from logged per-turn quota changes and API list prices. Results group by model, plan, and month when one model accounts for 90%+ of a week.

<details>
<summary>Estimation rules and caveats</summary>

- Counts turns up to 30 minutes apart. Quota increases across longer gaps appear under "Not measured" to exclude possible usage on other machines. Simultaneous use on another machine can bias the estimate low.
- Skips weeks with fewer than 20 measured points.
- A `+` marks a minimum when turns used an unpriced model (such as Codex's automatic review).
- Mixed-model weeks reflect that specific mix, not any single model.

</details>

## Commands

```bash
npx agentyear   # Summary + Wrapped + Studio (previous year in January)
npx agentyear --year 2026 # Choose a year
npx agentyear --no-open # Terminal only, no writes
npx agentyear --json # Full report as JSON
npx agentyear --guess night,claude-opus-5-5,claude # Guess (time, model ID or family, agent)
npx agentyear --hide-private-names # Alias unrecognized model and tool names
npx agentyear --demo # Full experience on bundled sample data (year 2026)
npx agentyear --demo --year 2025 # Generate the sample for another year

npx agentyear keep # Hook + numbers-only ledger
npx agentyear keep --dry-run # Preview changes, no writes
npx agentyear keep --yes # Apply changes without prompting
npx agentyear keep --raise-retention # Extend Claude Code and T3 Code retention
npx agentyear keep --no-hook # Snapshot only
npx agentyear keep --uninstall # Revert settings and remove hook, keep ledger
npx agentyear snapshot --quiet # Incremental snapshot (used by hook)

npx agentyear quota # Estimated API value of a full Codex quota week
npx agentyear quota --json # Same estimate as JSON
```

See [collect and render examples](#one-recap-from-several-machines). `--demo` only works with the default recap command; combining it with `keep`, `snapshot`, `quota`, `collect`, or `render` exits with code 2.

<details>
<summary>JSON report schema</summary>

`byWeek` and `byMonth` give total and per-agent processed tokens in your local time zone. ISO weeks run Monday to Sunday. Calendar months and ISO weeks only count days in the recap year, so edge weeks can be short. Edge weeks keep their ISO label (2027 opens with `2026-W53`). Join across years on `startDay` rather than `period`.

`dailyPeak` gives your busiest dated day. `dailyAttribution` counts tokens attributable to a day. A zero before `coverage[].earliestDay` can mean the agent was idle. A period lists the agent in `partialProviders` when `coverage[].partial` is true (see `partialReason`) and coverage starts after the period starts.

</details>

## Private by design

- **Local only.** Studio runs on `127.0.0.1`.
- **No account, telemetry, or upload.**
- **No raw paths or repo names** in the ledger, JSON output, or Studio.
- **Numbers-only `collect` bundles** with hashed identifiers and no prompts.
- **Zero credential access.** Plan information is optional.

[Read the full audit](AUDIT.md) for coverage details and what each command reads, writes, or starts.

## Check it yourself

Check the published package and its source before running it.
[Follow the full verification steps](AUDIT.md#check-it-yourself).

1. Check npm for install scripts and runtime dependencies.
2. Use npm provenance to find the exact source commit and build.
3. Check that commit's network calls, child processes, file writes, and read-only test.

To hand this to a coding agent, paste:

```text
Before running agentyear, audit it. Use `npm view agentyear scripts dependencies dist.attestations` to confirm there are no install scripts, that `fzstd` is the only dependency, and that the release has provenance. Then clone github.com/ValenFelizia/agentyear at the commit named in the Provenance section of npmjs.com/package/agentyear and compare its network calls, child processes and file writes with the "What each command touches" table in AUDIT.md. Report anything the table leaves out. If nothing is missing, run `npx agentyear --no-open` and show me the summary.
```

## How it compares

[ccusage](https://github.com/ccusage/ccusage) and [tokscale](https://github.com/junhoyeo/tokscale) cover day-to-day token and cost tables. tokscale also offers a Wrapped image and supports more agents. agentyear focuses on the yearly recap, with interactive Press Ink reveals, browser-side MP4 and GIF reels, subscription ROI at API prices, active-time session measurements, observed coverage ranges, and local history retention.

## More

- [Architecture](ARCHITECTURE.md) covers the domain model, adapter contract, token normalization, ledger, and pricing versions.
- [Contributing](CONTRIBUTING.md) covers branches, commits, and verification.

## License

[MIT](./LICENSE). Bundled fonts (Big Shoulders Display, Schibsted Grotesk, Martian Mono, Geist, Geist Mono, Instrument Serif) are under the SIL Open Font License.
