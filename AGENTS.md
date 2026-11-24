# Agent Instructions

@[Coding Guidelines](CODING_GUIDELINES.md)

## Checks before handing work back

All of the following checks must pass before handing work back:

- `pnpm build`: All packages build successfully
- `pnpm test`: Full suite green across all packages
- `pnpm test:coverage`: Unit coverage thresholds met across all packages
- `pnpm test:e2e`: Full suite green across all packages
- `pnpm lint`: Zero ESLint errors across all packages
- `echo "<commit-msg>" | pnpm run commitlint`: Commit messages must follow conventional commits
- `pinact run --check`: All workflow actions pinned to immutable commit SHAs