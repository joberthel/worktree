# Agent Instructions

Read [Coding Guidelines](CODING_GUIDELINES.md) before making changes.

## Checks before handing work back

Run all of these checks for this package.

- `pnpm build` compiles the CLI.
- `pnpm typecheck` checks source and test files.
- `pnpm test` runs the unit suite.
- `pnpm test:coverage` enforces the unit coverage thresholds.
- `WT_DOCKER_INTEGRATION=1 pnpm test:e2e` builds and runs the CLI and Docker lifecycle tests. It requires a running Docker daemon.
- `pnpm lint` checks ESLint errors and the warning budget.
- `pnpm audit` checks dependencies for known vulnerabilities.
- `echo "<commit-msg>" | pnpm run commitlint` validates a proposed Conventional Commit message.
- `pinact run --check` verifies immutable workflow action pins. Install pinact separately.
