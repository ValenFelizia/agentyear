# agentyear

Local-first year-in-review and retention ledger for AI coding agents. Zero accounts, zero cloud uploads, and honest coverage per provider.

![Example agentyear recap card with synthetic data](docs/assets/card.png)

> Status: `v0.1.0` implemented. Runs on Node 22.13+ across Windows, macOS, and Linux with zero native compilation.

## Usage

```bash
npx agentyear                       # scan, print summary, open the local studio
npx agentyear --year 2026           # recap a specific year (default: current year, previous year in January)
npx agentyear --json                # print the RecapReport JSON and exit
npx agentyear --no-open             # print the summary without starting the studio

npx agentyear keep --dry-run        # show planned retention changes, touch nothing
npx agentyear keep                  # raise retention settings (after confirmation) and snapshot the ledger
npx agentyear keep --hook           # also install a reversible Claude Code SessionEnd hook
npx agentyear keep --uninstall      # revert settings and remove the hook, keep the ledger

npx agentyear snapshot --quiet      # incremental ledger snapshot (the hook runs `npx --yes agentyear snapshot --quiet`)
```

Example terminal summary (synthetic data):

```text
agentyear 2026  2026-01-05..2026-12-04  Multi-Agent Conductor
Three agents, and none wrote more than 55% of your output.

Output tokens:  9.42M   Sessions: 1,412   Active days: 214
Longest streak: 23 days (current: 6 days)   Top model: claude-sonnet-4-5 (41.2%)
Total tokens:   691.33M (Input 48.21M · Cache Read 612.40M · Cache Write 21.30M · Output 9.42M)
Est. API value: $1,284.37   Cache savings: $2,961.12   (4 unpriced)
Peak hour: 22:00   Longest session: 4h 12m (claude/claude-opus-4-5)
Top tools:      Bash (18,233), Read (14,902), Edit (9,877), Grep (4,410), apply_patch (3,105)

Coverage
  claude    54.8%  802 sessions   2026-01-05..2026-12-04
  codex     29.7%  431 sessions   2026-02-11..2026-12-03
  opencode  15.5%  179 sessions   2026-06-20..2026-11-28
```

The studio runs locally and exports a persona recap as a 1200×675 horizontal PNG or a 1080×1920 story PNG. Use **Hide USD** to omit the estimated API value and story cache savings. If a second persona qualifies, select its name below the card to switch. Workspace paths are hashed before they reach the ledger, the JSON output, or the studio.

## Why another usage tool

Existing CLIs such as `tokscale` and `ccusage` already cover broad multi-agent token tables and leaderboards. `agentyear` focuses on three gaps:

1. **Honest coverage and metrics.** Total tokens inflated by 85%+ cache reads mislead across providers. `agentyear` leads with output tokens, sessions, active days, streaks, top models, and API-equivalent cost, and prints the real covered date span per provider.
2. **Behavioral stats from transcripts.** Peak coding hour, longest session, and top tool calls.
3. **Retention for next year.** Claude Code deletes transcripts after 30 days by default. `agentyear keep` raises native retention (`cleanupPeriodDays` in Claude Code, `usageHistoryRetentionDays` in T3 Code) after showing an explicit diff, and archives sessions into an idempotent local ledger, without a background daemon.

## Providers

| Provider | Default location | Override |
| --- | --- | --- |
| Claude Code | `~/.claude/projects` | `CLAUDE_CONFIG_DIR` |
| Codex | `~/.codex/sessions`, `~/.codex/archived_sessions` | `CODEX_HOME` |
| OpenCode | `~/.local/share/opencode`, `$XDG_DATA_HOME/opencode`, `%LOCALAPPDATA%\opencode`, `%APPDATA%\opencode`, `~/Library/Application Support/opencode` | `OPENCODE_DATA_DIR` |
| Antigravity | `~/.gemini/antigravity/brain`, `~/.t3/userdata/providers/antigravity`, `%APPDATA%\antigravity` | `ANTIGRAVITY_DATA_DIR` |
| T3 Code scan cache | `~/.t3/userdata/usage-scan-cache-v*.json` (fallback for pruned sessions) | `T3_HOME` |

The ledger lives in `~/.agentyear` (override with `AGENTYEAR_HOME`).

## Documentation

- [ARCHITECTURE.md](./ARCHITECTURE.md): domain model, `ProviderAdapter` contract, token normalization, session ledger, and pricing versioning.
- [CONTRIBUTING.md](./CONTRIBUTING.md): branch, commit, and verification workflow.

## License

[MIT](./LICENSE)
