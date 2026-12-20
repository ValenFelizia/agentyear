# Audit agentyear

Review what agentyear reads, writes, and starts, then verify the published package against its source.

- [Private by design](#private-by-design)
- [How local agents count input tokens](#how-local-agents-count-input-tokens)
- [What each command touches](#what-each-command-touches)
- [Check it yourself](#check-it-yourself)

## Private by design

- **Local only.** No account, no telemetry, no upload. Studio binds to `127.0.0.1`, opens through a one-time secret launch link, and exits on Ctrl+C or after 10 idle minutes (backgrounded in non-TTY shells so coding agents don't hang).
- **No raw paths or repo names.** Workspace paths are hashed before they reach the ledger, JSON output, or Studio payload. Model and tool names that look like paths are hashed too; `--hide-private-names` replaces unrecognized model and tool names with aliases in reports/Studio (and hashes them in `collect` bundles).
- **Numbers-only `collect` bundles.** Includes per-session IDs, token counts by model, timestamps/activity spans, local day, cost, hashed workspace, message counts and tool-call counts by tool name, per-agent coverage, a random machine ID (stored outside `~/.agentyear`), hashed hostname/OS user, and time zone — never prompts, raw paths, repo names, hostnames, or usernames.
- **Optional plans, zero credentials.** Reads only `oauthAccount.billingType` and `subscriptionCreatedAt` from `~/.claude.json`, never credentials or keychains. Confirmed plans live in `~/.agentyear/plans.json`, separate from the ledger.
- **Honest coverage.** Static shareable cards lead with output tokens instead of cache-inflated totals and mark partial history; Studio shows the real observed date range for each agent below the card.

## How local agents count input tokens

These examples show counters from local records with identifiers and conversation content removed. The recap counts each input token once. Reasoning tokens are part of output.

When a total spans New Year, Droid and Hermes keep it in the year the session or model window started. For repeated Copilot shutdown summaries, only the increase beyond earlier usage counts toward the shutdown year. These estimates do not contribute to daily peaks.

| Agent and source | How to read the counters |
| --- | --- |
| GitHub Copilot CLI, `assistant_usage_events` | `input_tokens` includes both cache reads and writes. One row reports 44,802 input. Its `token_details_json` itemizes 3 input, 42,201 cache reads and 2,598 cache writes. The same split applies to `inputTokens` in usage events and shutdown summaries. |
| Factory Droid, `*.settings.json` | `tokenUsage` reports 506 `inputTokens`, 9,897,504 `cacheReadTokens` and 269,783 `cacheCreationTokens` separately. Use this session total once. |
| Hermes, `session_model_usage` or `sessions` | [Hermes adds input, cache reads and cache writes](https://github.com/NousResearch/hermes-agent/blob/2bd378ed1b8d6bf2192cb26e0a55ff3091e6bd19/agent/usage_pricing.py#L65-L77) to get prompt tokens. Prefer the per-model rows when available. |
| Cursor CLI, `store.db` | The conversation metadata has `agentId`, `createdAt` and `latestRootBlobId` but no usage counters. A matching T3 Cursor account record supplies usage under Grok Build or Grok Bot. |
| Muse, `model_completed` | A record with 40,235 `input_tokens` reports 32,625 in both `cache_read_tokens` and `cached_tokens`. Treat those as the same cached subset. Count 7,610 uncached. |
| Devin CLI, assistant `metadata.metrics` | A record reports 59,631 `context_input_tokens`, the sum of 2,287 `input_tokens` and 57,344 `cache_read_tokens`. |

## What each command touches

Every command except `quota`, `render`, and `--demo` reads the agent history listed under [Supported agents](README.md#supported-agents), plus the ledger and `host-id` in `~/.agentyear` when they exist. For Pi they also read its `settings.json`, to find a custom `sessionDir`. For Droid they read `*.settings.json` alongside session logs for token counts and the model. `quota` reads only Codex history and `host-id`. The default command, `--no-open` and `--json` also read `~/.agentyear/plans.json` and the two plan fields of `~/.claude.json` described above. `--demo` builds its report from bundled sample data and skips every agent, ledger, `~/.claude.json`, and plans read; its Studio has no plan editor and never writes `plans.json`. `keep` also reads `~/.agentyear/config.json` and the Claude Code and T3 Code `settings.json` files it may change, and `keep --dry-run` reads only those. `render` reads only the files you pass with `--from`. No command opens a network connection except to `127.0.0.1`.

| Command | Writes | Starts |
| --- | --- | --- |
| `--no-open`, `--json` | Nothing. A test runs the built CLI over every supported agent's history and an existing `~/.agentyear`, and fails if a file is added or changed. | Nothing. |
| `--demo --no-open`, `--demo --json` | Nothing. The same read-only test covers both. | Nothing. |
| `--demo` (default Studio) | A one-time launch page in `~/.agentyear/studio`, deleted once your browser opens it. Never writes `plans.json` or the ledger. | A server on `127.0.0.1` and your default browser, same as the default command. |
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
   - `test/cli/scan-read-only.test.ts` enforces the `--no-open`, `--json`, `quota`, and `--demo` read-only rows.
