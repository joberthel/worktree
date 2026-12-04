# Contributing

Thanks for helping with `wt`. Please open an issue before a larger change, so we can agree on the approach first.

## Setup

You need Node.js (see [`.nvmrc`](.nvmrc)), pnpm, Git, and Docker for the end-to-end tests.

```sh
pnpm install
pnpm build
node dist/cli.js --help
```

Read the [Coding Guidelines](CODING_GUIDELINES.md) before you change code.

## Checks

Run these before you open a pull request. CI runs them too.

```sh
pnpm build
pnpm typecheck
pnpm test
pnpm test:coverage
WT_DOCKER_INTEGRATION=1 pnpm test:e2e
pnpm -C vscode test:coverage
pnpm -C vscode run package
pnpm lint
pnpm audit
pinact run --check
```

- `pnpm test:coverage` enforces the unit coverage thresholds.
- `pnpm -C vscode test:coverage` runs the [VS Code extension](#vs-code-extension) tests and enforces their coverage thresholds.
- `pnpm test:e2e` builds the CLI and runs the CLI and Docker lifecycle tests. It needs a running Docker daemon.
- `pnpm lint` allows no warnings.
- `pnpm test` fails when [`schema/wt.schema.json`](schema/wt.schema.json) no longer matches the configuration schema in `src/config/schema.ts`. Regenerate it with `pnpm schema`.
- `pinact run --check` verifies the pinned GitHub Actions. Install [pinact](https://github.com/suzuki-shunsuke/pinact) separately.

## VS Code extension

The extension lives in [`vscode/`](vscode) as a second package of the pnpm workspace. `pnpm install` at the root installs it too, and `pnpm typecheck` and `pnpm lint` check it. It bundles [`src/environment-state.ts`](src/environment-state.ts), so `wt ls` and the extension describe states the same way.

`pnpm -C vscode run package` builds `vscode/wt-<version>.vsix`. To try a change, install it with `code --install-extension vscode/wt-<version>.vsix`. The unit tests replace the `vscode` module with [`vscode/test/vscode.ts`](vscode/test/vscode.ts).

`pnpm -C vscode screenshots` takes the screenshots of the [extension's README](vscode/README.md) again and writes them to `vscode/images/`. Run it when a change shows in them. It needs macOS with VS Code in `/Applications` (or `WT_SCREENSHOTS_VSCODE` set to the path of the app), `wt` on the `PATH`, and a running Docker daemon. It creates a demo repository with a few environments in `/tmp/wt-demo`, packs the extension of this checkout, and drives VS Code with Playwright in a profile of its own. Afterwards it removes the environments, their Docker resources, and the directory. The script is in [`vscode/scripts/screenshots/`](vscode/scripts/screenshots).

## Commits and releases

Commit messages follow [Conventional Commits](https://www.conventionalcommits.org) without scopes; see the [Coding Guidelines](CODING_GUIDELINES.md#commits-and-git-hygiene) for the allowed types. Check a message with:

```sh
echo "docs: explain nested repositories" | pnpm run commitlint
```

Releases are automated. [Release Please](https://github.com/googleapis/release-please) opens a release pull request from the commit messages. Merging it tags the release, updates the [changelog](CHANGELOG.md), and publishes the package to npm. Before publishing, the release workflow runs `pnpm typecheck` and `pnpm test` and fails if the package would contain test code (`*.test.*` files or `*.test/` folders). `feat` commits raise the minor version, `fix` and `perf` commits the patch version, and a `BREAKING CHANGE` footer the major version.

The VS Code extension has its own version and release pull request, titled `chore: release vscode <version>`. It contains the commits that change `vscode/`, and the CLI release leaves those out. Merging it tags `vscode-v<version>` and attaches the `.vsix` file to the GitHub release.

Update the documentation in [README.md](README.md) and [docs/](docs) in the same pull request as the change it describes.
