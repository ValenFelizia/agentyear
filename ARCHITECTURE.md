# agentyear Architecture (v0.1 Spec)

This document defines the domain model, ingestion rules, retention ledger, CLI flow, and v0.1 delivery milestones for `agentyear`.

## 1. Product goals and non-goals

### Goals

- Run with `npx agentyear` or `bunx agentyear` on Node 22+ and Bun across Windows, macOS, and Linux with zero native compilation (`node-gyp` free).
- Keep all data 100% local. No account, telemetry, or cloud upload.
- Produce a high-craft 1200x675 PNG recap card (dark and light themes, one-click **Hide USD** privacy toggle, honest per-provider date coverage footer).
- Surface behavioral insights from raw transcripts (peak hour, longest session, top tools) alongside normalized token and API-equivalent cost metrics.
- Provide `npx agentyear keep` (and `npx agentyear keep --uninstall`) to prevent 30-day and 92-day history loss via native retention settings and an idempotent local session ledger.

### Non-goals for v0.1

- No background daemon, no global leaderboard, and no hosted server.
- No live multi-tab observability TUI competing with `tokscale` or `ccusage`.
- No cloud API token prompts (Cursor API support is deferred to v0.2+).
- No automatic Git sync in v0.1 (the ledger file layout is designed so per-host JSONL sync can be added cleanly in v0.2).

## 2. Core domain model

All providers normalize into a single session-level shape at ingestion time. Downstream aggregation, terminal output, ledger persistence, and browser rendering only read normalized types.

```ts
export type ProviderId = "claude" | "codex" | "opencode" | "antigravity";

export type SourceId = ProviderId | "t3-cache";

export type TokenDefinition = "anthropic-split" | "openai-inclusive";

/**
 * Normalized token counts where all four categories are mutually exclusive
 * except `reasoningTokens`, which is a subset of `outputTokens`.
 *
 * - `uncachedInputTokens`: fresh prompt tokens billed at standard input rate.
 * - `cachedInputTokens`: cache-read tokens.
 * - `cacheCreationTokens`: cache-write tokens.
 * - `outputTokens`: generated completion tokens (includes `reasoningTokens`).
 */
export interface NormalizedTokens {
	readonly uncachedInputTokens: number;
	readonly cachedInputTokens: number;
	readonly cacheCreationTokens: number;
	readonly outputTokens: number;
	readonly reasoningTokens: number;
}

export interface BehavioralSignals {
	readonly toolCalls: Readonly<Record<string, number>>;
	readonly durationMs: number | null;
	readonly messageCount: number;
	readonly peakLocalHour: number; // 0..23 in hostTimeZone
}

/**
 * Primary unit of storage and deduplication.
 * Unique key: (hostId, provider, sessionId).
 */
export interface NormalizedSessionRecord {
	readonly schemaVersion: 1;
	readonly hostId: string;
	readonly hostTimeZone: string; // IANA zone, e.g. "America/Argentina/Buenos_Aires"
	readonly provider: ProviderId;
	readonly source: SourceId;
	readonly sessionId: string;
	readonly workspaceHash: string | null; // SHA-256 prefix of workspace path, never raw path
	readonly startedAtUtc: string; // ISO-8601 UTC
	readonly endedAtUtc: string; // ISO-8601 UTC
	readonly localDay: string; // YYYY-MM-DD in hostTimeZone at session start
	readonly primaryModel: string;
	readonly models: Readonly<Record<string, NormalizedTokens>>;
	readonly totals: NormalizedTokens;
	readonly tokenDefinitionApplied: TokenDefinition;
	readonly costUsd: number | null; // API-equivalent estimate, never billed amount
	readonly cacheSavingsUsd: number | null;
	readonly pricingVersion: string; // Embedded snapshot tag, e.g. "litellm-2026-12-06"
	readonly behavior: BehavioralSignals | null; // null when recovered from token-only cache
}
```

### Normalization invariants

1. **No raw paths in the ledger or card.** Hash workspace or project directories with SHA-256 before writing ledger records. Never pass repo names or filesystem paths to the browser studio payload.
2. **Normalize token semantics once at the adapter boundary.** OpenAI-style logs report `input_tokens` inclusive of `cached_tokens`; the Codex adapter subtracts cached tokens to compute `uncachedInputTokens`. Anthropic-style logs report `input_tokens`, `cache_read_input_tokens`, and `cache_creation_input_tokens` separately.
3. **Store UTC plus host time zone.** Streaks, peak hour, and busiest day derive from `hostTimeZone` so multi-zone travel or future multi-host sync stays deterministic.
4. **Explicit year selection.** Default target year is the current calendar year from February through December, and the previous calendar year during January (so running `npx agentyear` on January 3 summarizes the year that just ended). Always honor `--year YYYY`.

## 3. ProviderAdapter contract and source precedence

```ts
export interface ProviderAdapter {
	readonly id: SourceId;
	readonly providersCovered: readonly ProviderId[];
	detectRoots(env: NodeJS.ProcessEnv, homeDir: string): Promise<readonly string[]>;
	scan(options: {
		readonly roots: readonly string[];
		readonly sinceUtcMs: number;
		readonly untilUtcMs: number;
		readonly hostId: string;
		readonly hostTimeZone: string;
	}): Promise<{
		readonly sessions: readonly NormalizedSessionRecord[];
		readonly coverage: readonly ProviderCoverage[];
		readonly warnings: readonly string[];
	}>;
}
```

### Source precedence (preventing double counting)

When multiple sources contain records for the same provider (for example, raw Claude Code transcripts, the `agentyear` local ledger, and T3 Code's scan cache), merge strictly at the `(hostId, provider, sessionId)` level with fixed precedence:

1. **Native raw transcripts** (`claude`, `codex`, `opencode`, `antigravity`) win because they include behavioral signals and full per-turn structure.
2. **`agentyear` session ledger** fills sessions that native transcripts no longer have on disk (for example, Claude Code transcripts older than 30 days).
3. **T3 Code scan cache** (`~/.t3/userdata/usage-scan-cache-v*.json`) fills remaining missing sessions (for example, historical Claude sessions preserved in T3 Code's 92-day cache before `agentyear keep` was ever installed).

If a `sessionId` exists in a higher-precedence source, lower-precedence records for that same `(hostId, provider, sessionId)` are ignored rather than summed.

Codex and OpenCode apply precedence to each provider-native run ID before grouping runs by their root ancestor for the recap. The recap selects each year's runs by their own start dates, then uses the root's date and hour when the root is present.

### v0.1 adapter sources and overrides

| Adapter | Default locations | Env var overrides | Format |
| --- | --- | --- | --- |
| `claude` | `~/.claude/projects/**/*.jsonl` | `CLAUDE_CONFIG_DIR` | JSONL |
| `codex` | `~/.codex/sessions/**/*.{jsonl,jsonl.zst}` and `archived_sessions/` | `CODEX_HOME` | JSONL / Zstd JSONL |
| `opencode` | Platform data dir `opencode/opencode.db` and legacy JSON | `OPENCODE_DATA_DIR` | SQLite / JSON |
| `antigravity` | Platform data dir and T3-managed Antigravity profiles | `ANTIGRAVITY_DATA_DIR` | SQLite |
| `t3-cache` | `~/.t3/userdata/usage-scan-cache-v*.json` | `T3_HOME` | JSON (interned arrays) |

## 4. Pricing engine (offline-first, drift-safe)

- Bundle a pruned LiteLLM model-pricing snapshot in `src/pricing/rates.snapshot.json` tagged with `pricingVersion` (for example, `litellm-2026-12-06`). `node scripts/update-rates.mjs` generates it; run it before each release and never edit the rates by hand.
- Every `NormalizedSessionRecord` stores its computed `costUsd`, `cacheSavingsUsd`, and `pricingVersion` at snapshot time. Never silently rewrite historical ledger costs when a new pricing table ships.
- Optional `--refresh-rates` flag updates a local 24-hour cache in `~/.agentyear/rates-cache.json` from LiteLLM without blocking default offline runs.
- Label all dollar outputs as **Est. API value** everywhere in terminal and UI so subscription users never confuse them with billing statements.

## 5. Retention layer (`npx agentyear keep`)

### Storage layout

Store all `agentyear` state under `~/.agentyear/` (overridable via `AGENTYEAR_HOME`):

- `~/.agentyear/host-id` stores a stable generated UUID per machine.
- `~/.agentyear/ledger/v1/<hostId>/<YYYY-MM>.jsonl` stores append-or-compact session records (one file per host per month, eliminating future Git merge conflicts if multi-machine sync is added later).
- `~/.agentyear/config.json` records which native settings or hooks `keep` touched so `--uninstall` reverts cleanly.

### Idempotent snapshot behavior

Upserting into `<YYYY-MM>.jsonl` keys every record by `(hostId, provider, sessionId)`. Re-running a snapshot replaces an existing record only when the new scan has equal or higher precedence and newer `endedAtUtc` or higher `totals.outputTokens`. A partially pruned directory can never overwrite an already-archived complete session.

New Codex and OpenCode rows carry optional ancestor IDs and compact activity spans in v1. Each run retains its own usage and pricing, so overlap dedupes before grouping and a legacy row with no observed ancestry remains standalone.

### Opt-in native retention and hooks

Running `npx agentyear keep` executes three explicit, transparent steps (with `--dry-run` support):

1. **Show planned settings edits** and ask for confirmation before touching external files:
   - `~/.claude/settings.json`: set `"cleanupPeriodDays": 365` (never `0`, which breaks Claude retention).
   - `~/.t3/userdata/settings.json` (only if present): suggest or set `"usageHistoryRetentionDays": "unlimited"`.
2. **Run an initial snapshot** into `~/.agentyear/ledger/v1/` so everything currently on disk is archived immediately.
3. **Optional session-end hook** (opt-in): register a fast incremental `agentyear snapshot --quiet` command on Claude Code's `Stop` or `SessionEnd` hook (skipping files whose `mtimeMs` and `size` are unchanged). Running `npx agentyear keep --uninstall` removes the hook entry and optionally restores prior settings without deleting the ledger.

## 6. Hybrid CLI and browser studio (`npx agentyear`)

1. Scan enabled sources + local ledger, normalize sessions, compute the `RecapReport` for the target year.
2. Print a crisp terminal summary (output tokens, sessions, active days, streak, top model, peak hour, longest session, per-provider coverage, and a one-line CTA to `agentyear keep` if coverage is partial).
3. Unless `--no-open` or `--json` is passed, start an ephemeral `127.0.0.1` HTTP server on an OS-assigned port, serve the self-contained single-file HTML studio + `/api/recap.json` (bound to loopback only), open the default browser, and shut down cleanly on Ctrl+C or after idle timeout.
4. Inside the browser studio:
   - Layout switcher (`Bento` and `Editorial`), theme switcher (`Dark` and `Light`), **Hide USD** privacy toggle, and **What's on this card** preview.
   - Native 2x retina Canvas2D PNG renderer (2400x1350) for **Copy PNG** and **Download PNG**, keeping the npm package free of native graphics binaries.
   - Headline metrics highlight **Output tokens + Active days + Sessions + Top model** alongside full Input/Cache/Output breakdown so cache reads never masquerade as raw output.

## 7. Package structure and zero-native-build strategy

```text
agentyear/
  package.json
  tsconfig.json
  src/
    cli.ts                 # Entrypoint: default recap, keep, snapshot, --json, --year
    domain/
      types.ts             # NormalizedSessionRecord, RecapReport, ProviderCoverage
      aggregate.ts         # Pure aggregation: streaks, peak hour, archetypes, coverage
      dedupe.ts            # Precedence-aware session merger
    pricing/
      rates.snapshot.json  # Versioned LiteLLM snapshot
      pricing.ts           # Model lookup, alias matching, cost & cache savings
    adapters/
      interface.ts         # ProviderAdapter contract
      claude.ts            # ~/.claude/projects JSONL + behavioral tool/duration extraction
      codex.ts             # ~/.codex/sessions JSONL + .jsonl.zst
      opencode.ts          # SQLite via node:sqlite + legacy JSON
      antigravity.ts       # Local SQLite conversation databases
      t3Cache.ts           # ~/.t3/userdata/usage-scan-cache-v*.json fallback
    ledger/
      store.ts             # Idempotent per-host monthly JSONL ledger
      keep.ts              # Safe settings diff, hook install, --uninstall
    studio/
      server.ts            # Ephemeral loopback HTTP server
      template.html        # Self-contained interactive recap studio + Canvas2D PNG export
    terminal/
      render.ts            # Compact ANSI terminal summary
  test/
    fixtures/              # Anonymized real-format fixtures per provider
```

### Runtime dependencies

- Node 22+ built-in `node:sqlite` for OpenCode and Antigravity databases (with a pure-JS `sql.js` fallback only if a runtime lacks `node:sqlite`).
- Pure-JS or WASM Zstandard decompressor (such as `fzstd`) for Codex `.jsonl.zst` files.
- Single bundled CLI via `tsdown` or `esbuild` so `npx agentyear` cold-starts fast with zero native compilation.

## 8. v0.1 build milestones (target: before Dec 20, 2026)

1. **M1: Scaffold and pure domain core.** Initialize `package.json`, TypeScript, Vitest, domain types, normalization, precedence dedupe, pricing snapshot, and `aggregate.ts` with unit tests.
2. **M2: Core adapters with real-format fixtures.** Implement `claude`, `codex`, `opencode`, `antigravity`, and `t3-cache` adapters with anonymized fixtures and verify against real local data on Windows.
3. **M3: Terminal summary and browser studio.** Wire `npx agentyear` CLI flags (`--year`, `--json`, `--no-open`), terminal output, ephemeral loopback server, and the upgraded 1200x675 studio card (fixing the prototype's headline metric, cost calculation, session counting, and January year default).
4. **M4: `agentyear keep` and ledger.** Implement idempotent session ledger, incremental snapshotter, `--dry-run`, Claude/T3 retention setting updates, opt-in hook installation, and `--uninstall` round-trip tests.
5. **M5: Polish, cross-platform smoke checks, and npm publish.** README screenshots, Windows/macOS/Linux path handling tests, `npm pack` dry run, and `0.1.0` release.
