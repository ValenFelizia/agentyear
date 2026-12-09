# agentyear

## Structure over prose
- Encode enforceable rules in TypeScript types, lints, scripts, or tests. Delete prose once code or a check enforces it.
- Do not restate `package.json` scripts, directory trees, or types already defined in `src/domain/types.ts`.
- Keep this file short. Add a line here only for an irreducible judgment call that no automated check can catch.

## Testing discipline
- Prefer end-to-end tests that exercise real boundaries (real fixture files on disk, real CLI invocations, real loopback HTTP responses, real ledger files) over mocked or redundant unit tests.
- Keep pure unit tests only for high-risk math and invariants (token semantics, precedence dedupe, pricing lookup, timezone and streak boundaries).
- Every test must fail if user-visible behavior breaks and survive internal refactors. Delete tests that assert implementation details or duplicate higher-level coverage.

## Hard invariants
- Zero native compilation (`node-gyp`-free) across Node 22+ and Bun on Windows, macOS, and Linux.
- Never write raw filesystem paths or repo names to the ledger, terminal JSON, or browser studio payload.
- Never silently rewrite historical ledger costs when pricing snapshots change, and never bill `reasoningTokens` separately from `outputTokens`.

## Releases
- `.github/workflows/release.yml` publishes to npm when a `v*` tag is pushed. Never approve a deployment to the `npm` environment and never run `npm publish` locally; the operator approves every release.

## On-demand references
- Read `ARCHITECTURE.md` only when starting a new milestone or checking v0.1 scope boundaries.
