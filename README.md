<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/wordmark-dark.svg">
    <img alt="agentyear" src="docs/assets/wordmark-light.svg" width="300">
  </picture>
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/agentyear"><img alt="npm" src="https://img.shields.io/npm/v/agentyear?color=e3b25a&label=npm"></a>
  <a href="https://github.com/ValenFelizia/agentyear/actions/workflows/ci.yml"><img alt="CI" src="https://img.shields.io/github/actions/workflow/status/ValenFelizia/agentyear/ci.yml?branch=main&label=CI"></a>
  <a href="./LICENSE"><img alt="license" src="https://img.shields.io/badge/license-MIT-3b3b3b"></a>
  <img alt="node" src="https://img.shields.io/badge/node-%E2%89%A522.15-3b3b3b">
  <img alt="agents" src="https://img.shields.io/badge/agents-Claude%20Code%20%C2%B7%20Codex%20%C2%B7%20OpenCode%20%C2%B7%20Antigravity%20%C2%B7%20Pi%20%C2%B7%20Grok%20Build%20%C2%B7%20Grok%20Bot-3b3b3b">
</p>

<h3 align="center">Your year with AI coding agents, wrapped.</h3>

<p align="center">
  Like Spotify Wrapped for Claude Code, Codex, OpenCode, Antigravity, Pi, Grok Build and Grok Bot.<br>
  One command. Nothing leaves your machine.<br>
  <a href="https://valenfelizia.github.io/agentyear/">valenfelizia.github.io/agentyear</a>
</p>

<p align="center">
  <img alt="An agentyear recap card for the Multi-Agent Conductor persona, generated from sample data" src="docs/assets/card.png" width="800">
</p>

<p align="center">
  <img alt="An agentyear Numbers recap card showing processed tokens, per-agent totals, weekly activity, and token breakdown, generated from sample data" src="docs/assets/card-numbers.png" width="800">
</p>

## Get your recap

Ask your agent (Claude Code, Codex, OpenCode…): `run npx agentyear`. It runs locally and opens the studio in your browser. Or run it in a terminal:

```bash
npx agentyear
```

No Node installed? `bunx agentyear` works if you have Bun; otherwise install [Node 22.15+](https://nodejs.org).

Want to check it first? `npx agentyear --no-open` prints the same summary, writes no files, and starts no server or browser. [What each command touches](#what-each-command-touches) lists every file each command reads and writes, and [Check it yourself](#check-it-yourself) shows how you or your agent can confirm that list in a few minutes.

agentyear reads the session history your agents already keep on disk, prints a summary in the terminal, and opens a local page. It starts with a Wrapped reveal, where you can guess your peak hour, top model and top agent before you see them, and then lets you export your recap card as a PNG, in landscape or story format. Hide the dollar amounts with one click before you share it.

The **API Cost** card shows your estimated API cost next to what the same usage would cost if cache reads were billed as regular input, so you can see how much the cheaper cache rate saved. If you pay for plans such as Claude Pro or ChatGPT Plus, add what you paid in the studio and the card compares it with the same usage at API prices. agentyear suggests plans it detects; nothing counts until you confirm it.

<p align="center">
  <img alt="An agentyear API Cost card comparing the estimated API cost with the cost if cache reads were billed as regular input, generated from sample data" src="docs/assets/card-api-cost.png" width="800">
</p>

You also get a persona for your year, picked from how you actually worked: Multi-Agent Conductor, Night Owl, Early Bird, Relentless Shipper, Weekend Warrior, Marathoner, Sprinter, Pit Crew, The Dispatcher, The Encore, Loyalist or Daily Builder. Each one comes with the number that earned it. A note adds one more fact from your year, such as your busiest day against a typical one; the terminal lists every note that qualifies.

## Themes

Pick a look for the Persona card from the **Theme** menu in the studio before you export:

- **Poster**: the default card above.
- **Receipt**: your year printed on thermal paper. One line item per agent, the cache savings as a discount, and your persona as the cashier stamp.
- **Trading card**: your persona as a collectible animal, one per persona, with the strongest note of your year as its special ability.
- **Boring v0**: the launch look, kept for nostalgia.

<p align="center">
  <img alt="The agentyear Receipt theme: per-agent line items, a cache discount, the total, and a Multi-Agent Conductor stamp, generated from sample data" src="docs/assets/card-receipt.png" width="360">
  <img alt="The agentyear Trading card theme: the Multi-Agent Conductor as an octopus in a bow tie, with the special ability Sampler, 8 models, and four stats, generated from sample data" src="docs/assets/card-trading-card.png" width="360">
</p>

## Keep next year's history

Claude Code deletes transcripts after 30 days by default, so a December recap only sees your last month. Run this once in a terminal:

```bash
npx agentyear keep
```

It installs a Claude Code SessionEnd hook that snapshots each session into a local ledger in `~/.agentyear` as it ends, and snapshots your current sessions now. The ledger stores numbers only: tokens, models, times and costs, no prompts or tool output. Your agents' retention settings stay as they are.

`keep` shows the planned diff and asks for confirmation. Pass `--yes` to apply without prompting. Without an interactive terminal, `keep` leaves external settings unchanged and exits with code 2 unless you pass `--yes`.

With a global install (`npm i -g agentyear`), the hook runs that copy by absolute path, which is the fastest and works offline; this form needs a Claude Code version that supports exec-form hooks (`args`). Without one, it runs `npx` pinned to the exact agentyear version you ran `keep` with, from the npm cache. That fallback needs `npm` and `npx` on your PATH, and pnpm, Bun and Volta global installs also use it. Either way a new release never runs until you choose it: run `npm i -g agentyear@latest`, or rerun `npx agentyear@latest keep` to move the pin. If you switch Node versions with nvm, fnm or Volta, rerun `agentyear keep` so the hook points at a Node that still exists.

`--raise-retention` also raises the retention settings (`cleanupPeriodDays` to 365 in Claude Code, `usageHistoryRetentionDays` to unlimited in T3 Code). That catches sessions the hook missed, but the Claude Code change keeps a year of full transcripts on disk: tool results verbatim, including file contents, command output and anything pasted into a session, such as a secret. Transcripts can reach hundreds of MB on busy projects, and old sessions keep showing up in `--resume`. The planned diff repeats this before you confirm. `--no-hook` skips the hook and only snapshots what is on disk now.

Using an AI agent? Ask it to run `npx agentyear keep --dry-run`, show you the diff, and then run `npx agentyear keep --yes`. `npx agentyear keep --uninstall` reverts only the settings `keep` changed, removes the hook, and keeps the ledger. Before downgrading agentyear, run `agentyear keep --uninstall` with this version to remove the hook from every Claude profile.

## One recap from several machines

If you code on a desktop and a laptop, a coding agent that can reach both can make one card for both, with no file copying or studio clicks. Ask it something like "Make my 2026 Wrapped for my desktop and laptop as a Receipt Story, and hide dollars". It runs:

```bash
# On each machine, over the agent's own connection. collect prints JSON to stdout and needs no browser.
npx agentyear collect --year 2026 > desktop.json
ssh laptop npx agentyear collect --year 2026 > laptop.json

# Where a Chrome, Edge or Chromium is installed:
npx agentyear render --from desktop=desktop.json --from laptop=laptop.json \
  --view persona --format story --theme receipt --hide-usd --out wrapped-2026.png
```

`collect` prints this machine's usage for that year as numbers only (see [Private by design](#private-by-design)). `render` adds the machines together before it counts totals, active days, streaks and the persona, draws the card in the studio in a headless browser, and saves the same PNG the studio's Download PNG button saves. It prints JSON with the PNG path, each source's status, and the summary numbers.

- A machine whose file is missing, empty or unreadable is reported as `missing` or `invalid`, and `partial` is `true`. It is left out of the card, never counted as zero.
- Collecting the same machine twice counts it once: the newest collection wins and the older one shows as `superseded`. A file over 64 MB, an impossible date or a bundle collected for another year is `invalid`.
- A session id that appears on two machines counts on both. Usage that belongs to an account rather than a machine (Grok Build and Grok Bot from T3 Code's Cursor account cache) counts once. When agentyear cannot tell whether two copies are the same session, it says so under `possibleOverlap` instead of guessing.
- Without a browser, `render` exits with code 1 and still prints the JSON, with `png: null`. Set `AGENTYEAR_BROWSER` to a Chrome, Edge or Chromium executable to choose one. `--from -` reads a file from stdin.

## Private by design

- No account, no telemetry, no upload. The studio runs on `127.0.0.1`, opens through a one-time secret link that only your browser receives, and stops on Ctrl+C or after 10 idle minutes. In non-interactive shells (such as coding agents), the studio runs in the background so the command exits right away.
- Workspace paths are hashed before they reach the ledger, the JSON output or the card.
- `agentyear collect` prints, per session: its id, token counts by model, start and end times and activity spans, local day, cost, a hashed workspace, the message count and tool-call counts by tool name, plus per-agent coverage. It adds a random machine id kept outside `~/.agentyear`, a hash of the hostname and OS user, and the time zone. It never includes prompts, paths, repo names, the hostname or the user name. Model or tool names that look like paths are replaced with a hash; `--hide-private-names` also hashes names agentyear does not recognize.
- Plans are optional. agentyear reads only `oauthAccount.billingType` and `subscriptionCreatedAt` from `~/.claude.json`, never credentials or the keychain. Plans you confirm stay in `~/.agentyear/plans.json`, never in the ledger.
- Numbers are honest about coverage. The card leads with output tokens instead of cache-inflated totals and marks partial history; the studio lists the real date range found for each agent below the card.

## What a week of your Codex plan is worth

```bash
npx agentyear quota
```

Codex logs how much of your weekly quota is used after each turn. `quota` compares how far that percentage rose with what the same turns cost at API list prices, and estimates what 100% of a week is worth. Weeks where one model was at least 90% of the value are also grouped by model, plan and month, so you can see whether the quota buys more or less over time.

It is an estimate from this machine's logs:

- It only counts turns at most 30 minutes apart. When the percentage rises across a longer gap, that can be use on another machine, so it goes under "Not measured" and stays out of the estimate. Use on another machine while you also work here cannot be told apart, and makes the estimate too low.
- It skips weeks where fewer than 20 points were measured.
- A `+` marks a minimum: some turns used a model without an API price, such as Codex's automatic review.
- In a week that mixes models, the estimate describes that mix, not any one model.

## What each command touches

Every command except `quota` and `render` reads the agent history listed under [Supported agents](#supported-agents), plus the ledger and `host-id` in `~/.agentyear` when they exist. For Pi they also read its `settings.json`, to find a custom `sessionDir`. `quota` reads only Codex history and `host-id`. The default command, `--no-open` and `--json` also read `~/.agentyear/plans.json` and the two plan fields of `~/.claude.json` described above. `keep` also reads `~/.agentyear/config.json` and the Claude Code and T3 Code `settings.json` files it may change, and `keep --dry-run` reads only those. `render` reads only the files you pass with `--from`. No command opens a network connection except to `127.0.0.1`.

| Command | Writes | Starts |
| --- | --- | --- |
| `--no-open`, `--json` | Nothing. A test runs the built CLI over every supported agent's history and an existing `~/.agentyear`, and fails if a file is added or changed. | Nothing. |
| `agentyear` (default) | A one-time launch page in `~/.agentyear/studio`, deleted once your browser opens it. `~/.agentyear/plans.json` when you confirm a plan in the studio. | A server on `127.0.0.1`, and your default browser through `cmd /c start`, `open` or `xdg-open`. In a non-interactive shell, the server runs in a background Node process that stops after 10 idle minutes. |
| `keep` | The ledger, and `host-id` on the first run, in `~/.agentyear`, even when you decline the diff. After you approve the diff, the SessionEnd hook in Claude Code's `settings.json` and `config.json` in `~/.agentyear`. With `--raise-retention`, also `cleanupPeriodDays` in Claude Code's `settings.json` and `usageHistoryRetentionDays` in T3 Code's `settings.json`. `--dry-run` writes nothing. | `npm root -g`, to find a global install for the hook. Without a global install, the hook runs `npx agentyear@<version>`, which downloads that exact version from npm if it is not in the npm cache. |
| `snapshot` | The ledger, and `host-id` on the first run, in `~/.agentyear`. | Nothing. |
| `quota` | Nothing. The same test covers it. | Nothing. |
| `collect` | A random machine id, created on the first run, in `%LOCALAPPDATA%\agentyear`, `~/Library/Application Support/agentyear` or `~/.local/state/agentyear`. | Nothing. |
| `render` | The PNG, in the current directory or at `--out`. A temporary browser profile in your OS temp directory, deleted afterwards. | A server on `127.0.0.1` and a headless Chrome, Edge or Chromium with background networking, sync and extensions turned off. |

`npx` keeps its own copy of agentyear in the npm cache. The studio's Share on X button opens `x.com` in your browser with the post text filled in. Nothing is sent unless you post it.

## Check it yourself

These checks take a few minutes and need no trust in agentyear.

1. `npm view agentyear scripts dependencies` shows that the published package has no `preinstall`, `install` or `postinstall` script, and that its only dependency is `fzstd`.
2. The Provenance section on [agentyear's npm page](https://www.npmjs.com/package/agentyear) names the commit and the GitHub Actions run that built each release. `npm view agentyear dist.attestations` gives the URL of the same signed attestation.
3. In a clone at that commit:
   - `grep -rnE "fetch\(|WebSocket|from \"node:(http|https|net|tls|dgram)\"" src` finds the studio page calling its own server with relative URLs, the studio's HTTP server in `src/studio/server.ts`, and the local pipe `src/studio/browser.ts` uses to drive the headless browser under Bun on Windows.
   - `grep -rnE "(^|[^.A-Za-z])(spawn|exec|execFile|fork)\(" src` finds the four processes in the table above.
   - `grep -rnE "[wW]riteFile|copyFile|rename\(|mkdir|\brm\(|unlink" src` finds writes only in `src/ledger` and `src/studio`. `collect` writes its machine id through `getOrCreateHostId` in `src/ledger/store.ts`.
   - `test/cli/scan-read-only.test.ts` is the test behind the `--no-open` and `--json` row.

To hand this to a coding agent, paste:

```text
Before running agentyear, audit it. Use `npm view agentyear scripts dependencies dist.attestations` to confirm there are no install scripts, that `fzstd` is the only dependency, and that the release has provenance. Then clone github.com/ValenFelizia/agentyear at the commit named in the Provenance section of npmjs.com/package/agentyear and compare its network calls, child processes and file writes with the "What each command touches" table in its README. Report anything the table leaves out. If nothing is missing, run `npx agentyear --no-open` and show me the summary.
```

## Supported agents

| Agent | Default location | Override |
| --- | --- | --- |
| Claude Code | `~/.claude/projects` | `CLAUDE_CONFIG_DIR` |
| Codex | `~/.codex/sessions`, `~/.codex/archived_sessions` | `CODEX_HOME` |
| OpenCode | `~/.local/share/opencode` and platform equivalents | `OPENCODE_DATA_DIR` |
| Antigravity | `~/.gemini/antigravity/brain` and platform equivalents | `ANTIGRAVITY_DATA_DIR` |
| Pi | `~/.pi/agent/sessions` | `PI_CODING_AGENT_SESSION_DIR`, `PI_CODING_AGENT_DIR`, or `sessionDir` in Pi's `settings.json` |
| Grok Build, Grok Bot | `~/.t3/userdata/usage-cursor-account-cache-v*.json`, T3 Code's copy of your Cursor account usage | `T3_HOME` |
| T3 Code scan cache | `~/.t3/userdata/usage-scan-cache-v*.json`, used to fill in pruned sessions | `T3_HOME` |
| Antigravity via T3 Code | `~/.t3/userdata/usage-antigravity-cache-v*.json`, usage T3 Code reads from Antigravity's conversation databases, for sessions whose transcripts record no tokens | `T3_HOME` |

Antigravity numbers can still differ from T3 Code's usage panel for two reasons. agentyear covers the whole year, while the panel shows only its selected range. Older Antigravity conversations log each request several times, and agentyear counts it once.

The ledger lives in `~/.agentyear` (`AGENTYEAR_HOME` to move it).

## Commands

```bash
npx agentyear                   # summary + studio for the current year (previous year in January)
npx agentyear --year 2026       # a specific year
npx agentyear --json            # the full report as JSON
npx agentyear --no-open         # terminal summary only
npx agentyear --guess night,claude-opus-5-5,claude  # bet on time of day, model (any id, or a family such as opus) and agent
npx agentyear --hide-private-names  # replace model and tool names agentyear does not recognize with aliases

npx agentyear keep              # hook + ledger (numbers only), retention untouched; prompts (requires a TTY)
npx agentyear keep --dry-run    # show planned changes, touch nothing
npx agentyear keep --yes        # apply planned changes without prompting
npx agentyear keep --raise-retention  # also raise retention (keeps a year of full Claude Code transcripts)
npx agentyear keep --no-hook    # snapshot only, no hook
npx agentyear keep --uninstall  # revert what keep changed and remove the hook, keep the ledger

npx agentyear snapshot --quiet  # incremental ledger snapshot (what the hook runs)

npx agentyear quota             # what a full week of your Codex plan is worth at API prices
npx agentyear quota --json      # the same estimate as JSON

npx agentyear collect --year 2026 > laptop.json  # this machine's usage as JSON, for render
npx agentyear render --from desktop=desktop.json --from laptop=laptop.json --hide-usd  # one card from several machines
```

`--json` includes `byWeek` and `byMonth`: processed tokens per period, in total and per agent, for charting elsewhere. Weeks are ISO weeks (Monday to Sunday, labeled like `2026-W27`) and months are calendar months, both in your local time zone. Only days inside the recap year count, so the first and last week can be short. Edge weeks keep their ISO week-numbering year label (a 2027 report opens with `2026-W53`), so join reports across years on `startDay`, not `period`. `dailyPeak` is your busiest dated day, and `dailyAttribution` says how many tokens could be dated to a day. A zero before an agent's `coverage[].earliestDay` does not by itself mean missing history: someone who started in March was simply idle before it. A period lists an agent in `partialProviders` when that agent's `coverage[].partial` is true (see `partialReason`) and its history starts after the period does.

Requires Node 22.15 or newer. No native compilation on Windows, macOS or Linux.

## How it compares

[ccusage](https://github.com/ccusage/ccusage) and [tokscale](https://github.com/junhoyeo/tokscale) are great for day-to-day token and cost tables. tokscale also has a Wrapped image and supports more agents than agentyear. agentyear compares what you paid for your plans with the same usage at API prices, measures sessions by active time, says which date ranges it could actually see, and keeps your history around for next year. It needs no login and reads no credentials.

## More

- [ARCHITECTURE.md](./ARCHITECTURE.md): domain model, adapter contract, token normalization, ledger and pricing versioning.
- [CONTRIBUTING.md](./CONTRIBUTING.md): branch, commit and verification workflow.

## License

[MIT](./LICENSE). Bundled fonts (Geist, Geist Mono, Instrument Serif) are under the SIL Open Font License.
