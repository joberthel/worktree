# <img src="https://raw.githubusercontent.com/joberthel/worktree/main/vscode/images/icon.png" alt="" width="40" height="40" align="top"> wt

[![npm](https://img.shields.io/npm/v/@joberthel/worktree)](https://www.npmjs.com/package/@joberthel/worktree)
[![Test](https://github.com/joberthel/worktree/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/joberthel/worktree/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/npm/l/@joberthel/worktree)](LICENSE)

Work on several branches of a Docker Compose project at the same time, each with its own containers and its own copy of the data.

Git worktrees give you a second checkout. They do not give you a second database. `wt` creates a Git worktree and pairs it with its own Docker Compose project. It copies selected files such as `.env` from your checkout and clones the named Docker volumes. Migrations, seed data and experiments in one branch then leave the others alone.

## How it works

- `wt create` adds a Git worktree under `../worktrees` (configurable) and, by default, a new branch with the same name. A name such as `feature/login` keeps that branch name and uses the flat directory `feature--login`.
- Each worktree gets its own Compose project name and its own copies of the source project's named volumes. External volumes stay shared.
- `wt` finds the running Compose project of the checkout you run it from and uses that as the source.
- Its state is stored in the repository's shared Git metadata, so every command works from any worktree of the repository.

## Install

You need macOS or Linux, Node.js 22 or newer, Git, and Docker Compose 2.24.4 or newer.

```sh
npm install --global @joberthel/worktree
wt --version
```

Update with `npm update --global @joberthel/worktree` and uninstall with `npm uninstall --global @joberthel/worktree`. Uninstalling the CLI leaves your worktrees and Docker resources in place, so remove them with `wt rm` first.

To install from a clone of this repository instead:

```sh
pnpm install
pnpm build
pnpm pack --out /tmp/wt.tgz
pnpm add --global /tmp/wt.tgz
```

## Quick start

Start the project's Compose environment from the root of your checkout, so that its project directory is the checkout root. Then create a worktree:

```sh
docker compose up -d
wt create feature/login
wt ls
cd "$(wt path feature/login)"
```

This creates the branch `feature/login`, the worktree `../worktrees/feature--login`, and a running copy of the Compose project. With the [shell function](#changing-to-a-worktree), `wt cd feature/login` changes to the worktree. To check out an existing local or remote branch instead, give the worktree a name and pass `--branch`. To branch off a ref other than `HEAD`, pass `--from`:

```sh
wt create login-review --branch origin/feature/login
wt create feature/signup --from main
```

When you are done, remove the worktree and its Docker resources. The branch is kept:

```sh
wt rm feature/login
```

## Commands

| Command | What it does |
| --- | --- |
| `wt create <name> [--branch <branch> \| --from <ref>]` | Create a worktree, branch, and isolated Compose environment. |
| `wt ls [--filter <key=value>...]` | List managed worktrees, their Docker status and, with OrbStack, their [main URL](docs/json-output.md#orbstack-domains). Filter by `name`, `branch` or `state`. |
| `wt info [name \| --main]` | Show a worktree's branch, path, status, services in the [order of its Compose files](docs/json-output.md#container-order), published ports, OrbStack domains and volumes. With `--main`, show the [main checkout's Compose project](docs/commands.md#the-main-checkout) instead. |
| `wt path [name]` | Print the absolute path of a worktree. |
| `wt cd [name]` | Change to a worktree's directory. Needs the [shell function](#changing-to-a-worktree). |
| `wt start [name]` | Start its Compose services. |
| `wt stop [name]` | Stop its Compose services. |
| `wt restart [name]` | Restart its Compose services. |
| `wt docker [name] -- <compose args...>` | Run a Docker Compose command in that worktree's project. |
| `wt reset [name] [--force \| --dry-run]` | Stop the environment, recopy configured paths, refresh cloned volumes, and start it again. |
| `wt rm <name> [--force \| --dry-run]` | Remove the managed environment and Git worktree while keeping its branch. |
| `wt unlock <name> \| --repository [--force \| --dry-run]` | Remove a lock that a killed command left behind and `wt` could not take over by itself. |
| `wt completion <zsh\|bash>` | Print a shell completion script. |
| `wt shell-init <zsh\|bash>` | Print the shell function for `wt cd`. |

Run them from any worktree of the repository. Commands with an optional `[name]` default to the worktree that contains the current directory.

```sh
wt docker feature/login -- logs -f app
wt docker -- exec app sh   # from inside the feature/login worktree
```

Two options are shared by the commands:

- `-w <dir>` or `--working-dir <dir>` runs `wt` as if it was started in `<dir>`, for example for a repository in a subdirectory. It can go before or after the command, but not after `--`.
- `--format json` prints the result, or an error with a stable code, as JSON on stdout, for every command except `wt docker`, `wt cd`, `wt completion` and `wt shell-init`. Set `WT_FORMAT=json` to make it the default. See [JSON output](docs/json-output.md).

`wt reset`, `wt rm` and `wt unlock` ask before they change anything. Pass `--force` to skip the question, for example in scripts, or `--dry-run` to only see what would change. See [Commands](docs/commands.md) for how branches are resolved, the confirmation prompt, locks, and the progress view.

### Shell completion

Tab completes commands, options, worktree names, branches after `--branch` and `--from`, and directories after `-w`. Load it from your shell's startup file:

```sh
# ~/.zshrc, after compinit
source <(wt completion zsh)

# ~/.bashrc
eval "$(wt completion bash)"
```

### Changing to a worktree

`wt path [name]` prints the absolute path of a worktree and nothing else. It reads only `wt`'s state, never Docker, so it is quick enough for scripts:

```sh
cd "$(wt path feature/login)"
```

A program cannot change the directory of the shell that started it, so `wt cd` needs a shell function. Load it from your shell's startup file:

```sh
# ~/.zshrc
eval "$(wt shell-init zsh)"

# ~/.bashrc
eval "$(wt shell-init bash)"
```

Then `wt cd feature/login` changes to that worktree, and `wt cd` without a name to the root of the worktree you are in. The function passes every other command to `wt` unchanged.

### Coding agents

The repository ships an [agent skill](skills/wt/SKILL.md) that teaches coding agents such as Claude Code, Codex or Cursor when and how to use `wt`: create an isolated environment for a task, find its ports and URLs, run Compose commands in it, and remove it only after asking you. It also covers nested repositories and, when you ask for it, writing a `.wt.yml`. Install it with the [`skills`](https://github.com/vercel-labs/skills) CLI:

```sh
npx skills add joberthel/worktree
```

Agents work with the [JSON output](docs/json-output.md): results, published ports, dry runs of `rm` and `reset`, and errors with stable codes.

### VS Code extension

The [VS Code extension](vscode/README.md) shows your environments in the Source Control view, with their state, branch, and URL. It is not on the Marketplace yet. Download the `.vsix` file of the latest `vscode-v…` [release](https://github.com/joberthel/worktree/releases) and install it with `code --install-extension <file>.vsix`.

## Configuration

`wt` works without a configuration file. Put `.wt.yml` at the root of your checkout to copy files into new worktrees, run setup hooks, or change the worktree directory:

```yaml
# yaml-language-server: $schema=https://unpkg.com/@joberthel/worktree@1/schema/wt.schema.json
worktrees:
  directory: ../worktrees

copy:
  - .env
  - storage

hooks:
  worktree:
    after_create:
      script: |
        set -eu
        docker compose exec -T app bin/migrate
```

The first line enables completion and validation in editors; see [Editor support](docs/configuration.md#editor-support). See [Configuration](docs/configuration.md) for every option, the hook order and variables, and how volumes are cloned. For a repository that runs inside another one, such as a Shopware plugin, see [Nested repositories](docs/nested-repositories.md).

By default, the source services keep running while `wt` copies their volumes, so a database that writes during the copy can leave an inconsistent clone. Set [`volumes.pause_source`](docs/configuration.md#volumespause_source) to pause them during the copy, or stop them first. Use dynamic host ports and leave out fixed `container_name` values, so the source and worktree projects can run side by side.

## Documentation

- [Commands](docs/commands.md): branches, confirmations, progress, `wt cd`, and shell completion in detail.
- [Configuration](docs/configuration.md): `.wt.yml`, hooks, environment variables, and Docker volumes.
- [Nested repositories](docs/nested-repositories.md): worktrees of a repository that lives inside another checkout.
- [JSON output](docs/json-output.md): the output of `--format json` for scripts and coding agents, including error codes.
- [Troubleshooting](docs/troubleshooting.md): recovering from a failed create or reset and stale locks.

## Versioning

`wt` follows [Semantic Versioning](https://semver.org). Breaking changes to the following need a new major version: commands and their options, the `.wt.yml` format, the environment variables passed to hooks, and the JSON output including its error codes. The state files in the Git metadata are internal and may change in any release. See the [changelog](CHANGELOG.md) for what changed.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md).

## License

[MIT](LICENSE)
