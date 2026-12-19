<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/wordmark-dark.svg">
    <img alt="agentyear" src="docs/assets/wordmark-light.svg" width="300">
  </picture>
</p>

<h3 align="center">Your year with AI coding agents, wrapped.</h3>

<p align="center">
  Local-first Wrapped reveal, 6-second animated reels, and collectible recap cards for<br>
  <strong>Claude Code, Codex, OpenCode, Antigravity, Pi, Grok Build, and Grok Bot</strong>.
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/agentyear"><img alt="npm" src="https://img.shields.io/npm/v/agentyear?color=e3b25a&label=npm&style=flat-square"></a>
  <a href="https://github.com/ValenFelizia/agentyear/actions/workflows/ci.yml"><img alt="CI" src="https://img.shields.io/github/actions/workflow/status/ValenFelizia/agentyear/ci.yml?branch=main&label=CI&style=flat-square"></a>
  <a href="./LICENSE"><img alt="license" src="https://img.shields.io/badge/license-MIT-2b2a31?style=flat-square"></a>
  <img alt="node" src="https://img.shields.io/badge/node-%E2%89%A522.15-2b2a31?style=flat-square">
  <a href="https://valenfelizia.github.io/agentyear/"><img alt="live preview" src="https://img.shields.io/badge/live%20preview-valenfelizia.github.io-c84b31?style=flat-square"></a>
</p>

<p align="center">
  <a href="#quick-start">Quick start</a> &nbsp;·&nbsp;
  <a href="#wrapped-reveal--6s-export-reel">Wrapped &amp; Reel</a> &nbsp;·&nbsp;
  <a href="#cards--themes">Cards &amp; Themes</a> &nbsp;·&nbsp;
  <a href="#12-personas">Personas</a> &nbsp;·&nbsp;
  <a href="#supported-agents">Agents</a> &nbsp;·&nbsp;
  <a href="#private-by-design">Privacy &amp; Audit</a> &nbsp;·&nbsp;
  <a href="#commands">Commands</a>
</p>

<p align="center">
  <img alt="Press Ink Wrapped reveal cards showing 1.35B tokens processed, 22:00 peak hour, Claude Opus 5.5 top model, and proportional agent bands for Claude Code, Codex, Antigravity and OpenCode, generated from sample data" src="docs/assets/wrapped-strip.png" width="880">
</p>

## Quick start

Run one command in your terminal (or ask your coding agent to run it):

```bash
npx agentyear
```

No Node installed? `bunx agentyear` works with Bun; otherwise install [Node 22.15+](https://nodejs.org). Zero native compilation (`node-gyp`-free) on macOS, Linux, and Windows.

- **Preview without opening a browser:** `npx agentyear --no-open` prints the terminal summary, writes no files, and starts no server.
- **Try it online first:** [valenfelizia.github.io/agentyear](https://valenfelizia.github.io/agentyear/) has an interactive Wrapped preview, **Guess your year** quiz, and a live 12-persona card studio.
- **Want to audit before running?** Read [What each command touches](#what-each-command-touches) or paste the prompt under [Check it yourself](#check-it-yourself) to your agent.

## Wrapped reveal & 6s Export Reel

`agentyear` reads the session history your agents already keep on disk, prints a summary in your terminal, and opens a local Studio on `127.0.0.1`:

1. **Interactive Wrapped reveal.** Walk through your year in Press Ink cards: total tokens processed paired with tokens written by agents, Peak Hour, Model of the Year, full-bleed proportional Agent bands, your strongest Standout stat, and your Persona reveal.
2. **Guess your year (168 models offline).** Bet on your peak hour, top model (searchable offline catalog from `models.dev`, with exact vs. same-family grading), and top agent either inside Studio or ahead of time with `--guess`.
3. **One-click 6s Export Reel.** Export a 6-second animated recap in **Horizontal** or **Story** format straight from your browser — H.264 MP4 via WebCodecs with an automatic pure-JS GIF fallback and zero new runtime dependencies.

<p align="center">
  <img alt="Animated 6-second agentyear Export Reel moving from 1.35B tokens processed to proportional agent bands, standout stat, and the final Multi-Agent Conductor trading card, generated from sample data" src="docs/assets/reel-demo.gif" width="600">
</p>

## Cards & themes

After the reveal, customize and export a static PNG in **Horizontal** or **Story** format, with one-click **Hide USD** to strip every dollar amount before sharing.

### Card views

- **Persona** — your archetype, strongest stat note, headline output tokens, sessions, active days, and streak.
- **Numbers** — processed tokens, per-agent totals, weekly or monthly activity, and token breakdown.
- **API Cost** — estimated API cost vs. uncached input pricing to show cache savings, plus optional **plan ROI** when you confirm what you paid for subscriptions like Claude Pro or ChatGPT Plus.

<p align="center">
  <img alt="Poster Persona recap card for Multi-Agent Conductor, generated from sample data" src="docs/assets/card.png" width="420">
  &nbsp;
  <img alt="Numbers recap card showing processed tokens, per-agent totals, weekly activity, and token breakdown, generated from sample data" src="docs/assets/card-numbers.png" width="420">
</p>

<p align="center">
  <img alt="API Cost card comparing estimated API cost with uncached input pricing, generated from sample data" src="docs/assets/card-api-cost.png" width="760">
</p>

### Persona themes

Pick a look from the **Theme** menu in Studio before exporting:

- **Poster** — crisp editorial layout (above).
- **Trading card** — custom woodblock animal art for all 12 personas, with your strongest note as its special ability.
- **Receipt** — thermal-paper print with per-agent line items, cache savings as a discount, and your persona as the cashier stamp.
- **Boring v0** — the original launch look, kept for nostalgia.

<p align="center">
  <img alt="Trading card theme: Multi-Agent Conductor as an octopus in a bow tie with special ability Sampler, generated from sample data" src="docs/assets/card-trading-card.png" width="350">
  &nbsp;
  <img alt="Receipt theme: per-agent line items, cache discount, total, and Multi-Agent Conductor stamp, generated from sample data" src="docs/assets/card-receipt.png" width="350">
</p>

## 12 Personas

Your persona comes from how you actually worked, backed by the exact number that earned it (each specialist persona enforces minimum data thresholds so a quiet month can't skew the result):

| Persona | What earns it | Persona | What earns it |
| --- | --- | --- | --- |
| **Multi-Agent Conductor** | 2+ agents on the same day, on 30%+ of your active days | **Sprinter** | Many short sessions per active day |
| **Night Owl** | Sessions clustered between 10 pm and 4 am | **Pit Crew** | 40%+ of sessions logging 20 or more tool calls |
| **Early Bird** | Agents already shipping between 5 am and 9 am | **The Dispatcher** | 30%+ of Codex sessions spawning 2+ direct subagents |
| **Relentless Shipper** | A 30+ day streak backed by sustained active days | **The Encore** | 4+ returns after stepping away for a week or more |
| **Weekend Warrior** | An unusual share of active days on Saturdays and Sundays | **Loyalist** | One agent wrote 85%+ of your output (or one model wrote 80%+ on a single-agent history) |
| **Marathoner** | Long active sessions by median and record | **Daily Builder** | Steady shipping with no extremes — the grounded default |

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

Cursor CLI's local stores supply session dates and activity. The recap marks their token coverage
as partial. T3's Cursor account cache supplies Grok Build and Grok Bot usage separately.

Copilot's session summaries, Droid's sidecars, and Hermes' database may report totals for a whole
session or model window. These totals contribute to the recap without estimated daily token counts.
Use the override for a harness installed in a custom directory. SQLite databases open read-only.

The local retention ledger lives in `~/.agentyear` (`AGENTYEAR_HOME` to move it). Antigravity totals can differ from T3 Code's usage panel because `agentyear` covers the full year and deduplicates retried requests in older conversations.

## Keep next year's history

Claude Code deletes transcripts after 30 days by default, so a December recap only sees your last month. Run this once to keep a lightweight, numbers-only local ledger in `~/.agentyear`:

```bash
npx agentyear keep
```

It snapshots your current sessions now and installs a Claude Code `SessionEnd` hook that records counts only (tokens, models, timestamps, and costs — never prompts or tool output). `keep` shows the planned diff and asks before writing external settings (`--yes` skips the prompt; non-TTY runs exit with code 2 without `--yes`).

<details>
<summary>Hook resolution, Node version managers, <code>--raise-retention</code>, and uninstall details</summary>

- **Global install vs. pinned `npx`:** With a global install (`npm i -g agentyear`), the hook runs that binary by absolute path (fastest, works offline; requires Claude Code support for exec-form `args` hooks). Without one, it pins `npx agentyear@<version>` to the exact version you ran `keep` with (pnpm, Bun, and Volta global installs also use this form). A new release never runs automatically until you update (`npm i -g agentyear@latest` or `npx agentyear@latest keep`). If you switch Node versions with `nvm`, `fnm`, or `Volta`, rerun `agentyear keep`.
- **`--raise-retention`:** Also sets `cleanupPeriodDays` to `365` in Claude Code and `usageHistoryRetentionDays` to unlimited in T3 Code to catch sessions the hook missed. Note that this keeps a year of full Claude Code transcripts verbatim on disk (including file contents, command output, and pasted text), which can grow to hundreds of MB and remain in `--resume`. The planned diff warns before you confirm.
- **`--no-hook` / `--uninstall`:** `--no-hook` snapshots what is on disk without installing a hook. `npx agentyear keep --uninstall` reverts only settings `keep` changed, removes the hook from every Claude profile, and keeps your ledger. Before downgrading `agentyear`, run `agentyear keep --uninstall` with this version first.
- **With a coding agent:** Ask it to run `npx agentyear keep --dry-run`, show you the diff, and then run `npx agentyear keep --yes`.

</details>

## One recap from several machines

Code on both a desktop and a laptop? Combine them into a single card without copying raw session logs or clicking through Studio:

```bash
# On each machine (prints numbers-only JSON to stdout, needs no browser):
npx agentyear collect --year 2026 > desktop.json
ssh laptop npx agentyear collect --year 2026 > laptop.json

# Where Chrome, Edge, or Chromium is installed:
npx agentyear render --from desktop=desktop.json --from laptop=laptop.json \
  --view persona --format story --theme receipt --hide-usd --out wrapped-2026.png
```

`render` merges all machines before computing totals, active days, streaks, and personas, then saves the exact PNG that Studio's **Download PNG** button saves.

<details>
<summary>Multi-machine deduplication, overlap checks, and headless browser options</summary>

- Missing, empty, or unreadable files are marked `missing` or `invalid` (`partial: true`) and left out instead of counted as zero.
- Collecting the same machine twice counts it once (newest wins; older shows as `superseded`). Files over 64 MB, impossible dates, or wrong-year bundles are `invalid`.
- Machine-local session IDs appearing on two machines count on both; account-scoped usage (Grok Build / Grok Bot via T3 Code's Cursor account cache) counts once. Ambiguous copies are reported under `possibleOverlap` instead of guessed.
- Without a browser, `render` exits with code 1 and still prints JSON (`png: null`). Set `AGENTYEAR_BROWSER` to pick a Chrome, Edge, or Chromium executable. `--from -` reads a bundle from stdin.

</details>

## What a week of your Codex plan is worth

```bash
npx agentyear quota
```

Compares how far Codex's logged weekly quota percentage moved after each turn against API list prices for those same turns, estimating what 100% of a week is worth — grouped by model, plan, and month when a single model accounts for 90%+ of a week.

<details>
<summary>Estimation rules and caveats</summary>

- Only counts turns at most 30 minutes apart; rises across longer gaps go under "Not measured" so usage on another machine does not inflate the estimate. Simultaneous usage on another machine cannot be separated and biases the estimate low.
- Skips weeks with fewer than 20 measured points.
- A `+` marks a minimum when turns used an unpriced model (such as Codex's automatic review).
- Mixed-model weeks reflect that specific mix, not any single model.

</details>

## Private by design

- **Local only.** No account, no telemetry, no upload. Studio binds to `127.0.0.1`, opens through a one-time secret launch link, and exits on Ctrl+C or after 10 idle minutes (backgrounded in non-TTY shells so coding agents don't hang).
- **No raw paths or repo names.** Workspace paths are hashed before they reach the ledger, JSON output, or Studio payload. Model and tool names that look like paths are hashed too; `--hide-private-names` replaces unrecognized model and tool names with aliases in reports/Studio (and hashes them in `collect` bundles).
- **Numbers-only `collect` bundles.** Includes per-session IDs, token counts by model, timestamps/activity spans, local day, cost, hashed workspace, message counts and tool-call counts by tool name, per-agent coverage, a random machine ID (stored outside `~/.agentyear`), hashed hostname/OS user, and time zone — never prompts, raw paths, repo names, hostnames, or usernames.
- **Optional plans, zero credentials.** Reads only `oauthAccount.billingType` and `subscriptionCreatedAt` from `~/.claude.json`, never credentials or keychains. Confirmed plans live in `~/.agentyear/plans.json`, separate from the ledger.
- **Honest coverage.** Static shareable cards lead with output tokens instead of cache-inflated totals and mark partial history; Studio shows the real observed date range for each agent below the card.

## What each command touches

Every command except `quota` and `render` reads the agent history listed under [Supported agents](#supported-agents), plus the ledger and `host-id` in `~/.agentyear` when they exist. For Pi and Droid they also read settings to find a custom session directory or the session token counters. `quota` reads only Codex history and `host-id`. The default command, `--no-open` and `--json` also read `~/.agentyear/plans.json` and the two plan fields of `~/.claude.json` described above. `keep` also reads `~/.agentyear/config.json` and the Claude Code and T3 Code `settings.json` files it may change, and `keep --dry-run` reads only those. `render` reads only the files you pass with `--from`. No command opens a network connection except to `127.0.0.1`.

| Command | Writes | Starts |
| --- | --- | --- |
| `--no-open`, `--json` | Nothing. A test runs the built CLI over every supported agent's history and an existing `~/.agentyear`, and fails if a file is added or changed. | Nothing. |
| `agentyear` (default) | A one-time launch page in `~/.agentyear/studio`, deleted once your browser opens it. `~/.agentyear/plans.json` when you confirm a plan in the studio. | A server on `127.0.0.1`, and your default browser through `cmd /c start`, `open` or `xdg-open`. In a non-interactive shell, the server runs in a background Node process that stops after 10 idle minutes. |
| `keep` | The ledger, and `host-id` on the first run, in `~/.agentyear`, even when you decline the diff. After you approve the diff, the SessionEnd hook in Claude Code's `settings.json` and `config.json` in `~/.agentyear`. With `--raise-retention`, also `cleanupPeriodDays` in Claude Code's `settings.json` and `usageHistoryRetentionDays` in T3 Code's `settings.json`. `--dry-run` writes nothing. | `npm root -g`, to find a global install for the hook. Without a global install, the hook runs `npx agentyear@<version>`, which downloads that exact version from npm if it is not in the npm cache. |
| `snapshot` | The ledger, and `host-id` on the first run, in `~/.agentyear`. | Nothing. |
| `quota` | Nothing. The same test covers it. | Nothing. |
| `collect` | A random machine id, created on the first run, in `%LOCALAPPDATA%\agentyear`, `~/Library/Application Support/agentyear` or `~/.local/state/agentyear`. | Nothing. |
| `render` | The PNG, in the current directory or at `--out`. A temporary browser profile in your OS temp directory, deleted afterwards. | A server on `127.0.0.1` and a headless Chrome, Edge or Chromium with background networking, sync and extensions turned off. |

`npx` keeps its own copy of agentyear in the npm cache. Studio's **Export Reel** renders MP4/GIF locally inside your browser and downloads the file directly. Studio's **Share on X** button opens `x.com` in your browser with the post text filled in; nothing is sent unless you post it.

## Check it yourself

These checks take a few minutes and require zero trust in `agentyear`:

1. `npm view agentyear scripts dependencies` confirms there are no `preinstall`, `install`, or `postinstall` scripts and that `fzstd` is the only runtime dependency.
2. The Provenance section on [agentyear's npm page](https://www.npmjs.com/package/agentyear) names the exact commit and GitHub Actions run that built each release (`npm view agentyear dist.attestations` prints the signed attestation URL).
3. In a clone at that commit:
   - `grep -rnE "fetch\(|WebSocket|from \"node:(http|https|net|tls|dgram)\"" src` finds only Studio calling its own loopback server, `src/studio/server.ts`, and the local pipe `src/studio/browser.ts` uses under Bun on Windows.
   - `grep -rnE "(^|[^.A-Za-z])(spawn|exec|execFile|fork)\(" src` finds only the processes listed in the table above.
   - `grep -rnE "[wW]riteFile|copyFile|rename\(|mkdir|\brm\(|unlink" src` finds writes only in `src/ledger` and `src/studio` (`collect` writes its machine ID via `getOrCreateHostId` in `src/ledger/store.ts`).
   - `test/cli/scan-read-only.test.ts` enforces the `--no-open`, `--json`, and `quota` read-only rows.

To hand this to a coding agent, paste:

```text
Before running agentyear, audit it. Use `npm view agentyear scripts dependencies dist.attestations` to confirm there are no install scripts, that `fzstd` is the only dependency, and that the release has provenance. Then clone github.com/ValenFelizia/agentyear at the commit named in the Provenance section of npmjs.com/package/agentyear and compare its network calls, child processes and file writes with the "What each command touches" table in its README. Report anything the table leaves out. If nothing is missing, run `npx agentyear --no-open` and show me the summary.
```

## Commands

```bash
# Recap & Studio
npx agentyear                                       # summary + Wrapped reveal + Studio (previous year in January)
npx agentyear --year 2026                           # a specific year
npx agentyear --no-open                             # terminal summary only (writes nothing)
npx agentyear --json                                # full report as JSON
npx agentyear --guess night,claude-opus-5-5,claude  # pre-fill guesses (time, any model id/family, agent)
npx agentyear --hide-private-names                  # alias unrecognized model and tool names

# History retention
npx agentyear keep                                  # hook + numbers-only ledger (prompts; requires TTY)
npx agentyear keep --dry-run                        # show planned changes, touch nothing
npx agentyear keep --yes                            # apply planned changes without prompting
npx agentyear keep --raise-retention                # also raise Claude Code & T3 Code retention
npx agentyear keep --no-hook                        # snapshot only, no hook
npx agentyear keep --uninstall                      # revert keep changes & remove hook, keep ledger
npx agentyear snapshot --quiet                      # incremental ledger snapshot (used by hook)

# Codex quota & multi-machine cards
npx agentyear quota                                 # estimated API value of a full Codex quota week
npx agentyear quota --json                          # same estimate as JSON
npx agentyear collect --year 2026 > laptop.json     # export numbers-only machine bundle
npx agentyear render --from a=desktop.json --from b=laptop.json --hide-usd  # render merged PNG
```

<details>
<summary>JSON report schema notes (<code>byWeek</code>, <code>byMonth</code>, <code>dailyPeak</code>, <code>coverage</code>)</summary>

`--json` includes `byWeek` and `byMonth` (processed tokens per period, in total and per agent). Weeks are ISO weeks (Monday to Sunday, labeled like `2026-W27`) and months are calendar months, both in your local time zone. Only days inside the recap year count, so the first and last week can be short. Edge weeks keep their ISO week-numbering year label (a 2027 report opens with `2026-W53`), so join reports across years on `startDay`, not `period`. `dailyPeak` is your busiest dated day, and `dailyAttribution` reports how many tokens could be dated to a day. A zero before an agent's `coverage[].earliestDay` does not by itself mean missing history: someone who started in March was simply idle before it. A period lists an agent in `partialProviders` when that agent's `coverage[].partial` is `true` (see `partialReason`) and its history starts after the period does.

</details>

## How it compares

[ccusage](https://github.com/ccusage/ccusage) and [tokscale](https://github.com/junhoyeo/tokscale) are great for day-to-day token and cost tables. tokscale also has a Wrapped image and supports more agents than `agentyear`. `agentyear` focuses on the year-in-review story: interactive Press Ink Wrapped reveal, 6-second browser-side MP4/GIF reels, subscription ROI vs. API prices, active-time session measurement, honest coverage ranges, and local history retention for next year — with no login and zero credential access.

## More

- [ARCHITECTURE.md](./ARCHITECTURE.md) — domain model, adapter contract, token normalization, ledger, and pricing versioning.
- [CONTRIBUTING.md](./CONTRIBUTING.md) — branch, commit, and verification workflow.

## License

[MIT](./LICENSE). Bundled fonts (Big Shoulders Display, Schibsted Grotesk, Martian Mono, Geist, Geist Mono, Instrument Serif) are under the SIL Open Font License.
