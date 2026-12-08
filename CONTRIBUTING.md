# Contributing to agentyear

## Pull Requests and Merge Strategy

- Open pull requests against `main` from a short-lived feature branch (for example `feat/m3-cli-studio` or `fix/codex-zst-warning`).
- `main` uses **Squash and merge**, so each PR lands as one clean Conventional Commit on `main`.
- Keep PRs focused on a single milestone, feature, or fix.

## Issue Types

- Every issue needs a GitHub issue type: `Bug` for unexpected behavior, `Task` for a specific piece of work, `Feature` for a new capability or request. Agents creating issues must set it explicitly with `--type` (for example `gh issue create --type Task ...`). Never leave it unset.

## Conventional Commits

PR titles (and commit messages going forward) follow [Conventional Commits](https://www.conventionalcommits.org/):

```text
<type>(<optional scope>): <concise imperative summary>
```

### Allowed types

- `feat`: new user-facing capability or adapter
- `fix`: bug fix or invariant correction
- `docs`: documentation only
- `refactor`: behavior-preserving code restructure
- `test`: adding or improving tests and fixtures
- `perf`: measurable performance improvement
- `ci`: CI/CD workflow changes
- `chore`: build, dependencies, or tooling maintenance

### Optional scopes

`domain`, `pricing`, `adapters`, `cli`, `studio`, `ledger`

Examples:
- `feat(cli): add npx agentyear terminal summary and browser studio`
- `fix(pricing): reject unlisted model tier suffixes`
- `ci: validate PR titles and run Vitest on Node 22+`

CI enforces the PR title format automatically via `.github/workflows/ci.yml`. No local git hooks are required.

## Verification

Before opening a PR, run:

```bash
npm run typecheck
npm run build
npm test
npm pack --dry-run
```

Follow the testing and invariant rules in [AGENTS.md](./AGENTS.md).

With Google Chrome installed, run `npm run build && node scripts/render-demo-card.mjs` to regenerate `docs/assets/card.png` from synthetic data.
