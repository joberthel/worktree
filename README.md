# wt

`wt` creates and manages isolated development environments from Git worktrees. It pairs each worktree with its own Docker Compose project, copies selected files from the source checkout, and clones eligible named Docker volumes so you can work on multiple branches without sharing mutable app data.

## How it works

- A worktree is created under the directory configured by `worktrees.directory` (default: `../worktrees`).
- By default, the worktree name is also used as the new Git branch name. Slash-separated names such as `feature/login` keep that exact branch name and use a flat directory such as `feature--login`.
- Each worktree gets a separate Compose project name and a separate set of cloned named volumes.
- `wt` discovers the running Compose project for the current checkout. Start that project with the Git checkout root as the Compose project directory before creating a worktree.
- State and Compose volume overrides are stored in the repository's shared Git metadata, so they are available from any linked worktree.

## Install

Supported platforms are macOS and Linux. You need Node.js 22 or newer, Git, and Docker Compose 2.24.4 or newer. Install the CLI globally from npm:

```sh
npm install --global @joberthel/worktree
```

To install from a clone of this repository instead, build and install a packaged copy with pnpm:

```sh
pnpm install
pnpm build
pnpm pack --out /tmp/wt.tgz
pnpm add --global /tmp/wt.tgz
```

Check the installation with:

```sh
wt --help
```

## Quick start

From a project checkout with its Docker Compose environment running:

```sh
wt create feature/login
wt ls
cd ../worktrees/feature--login
```

The new branch is `feature/login` and the worktree directory is `../worktrees/feature--login`. To use an existing branch instead, provide a separate worktree name and `--branch`:

```sh
wt create login-review --branch feature/login
```

`--branch` accepts a local branch or a remote one. A remote branch such as `origin/feature/login` is checked out as a new local branch `feature/login` that tracks it; if that local branch already exists, it is used as it is. A bare name that is not a local branch is looked up on your remotes and used when exactly one remote has it.

A remote branch that has not been fetched yet is fetched automatically. This also works in clones that only track some branches (for example `git clone --single-branch`): the branch is added to the remote's fetch configuration. A shallow clone keeps its existing shallow boundaries when `wt` fetches another branch. Fetching a new branch can bring in more history for that branch.

To create a new branch from a ref other than `HEAD`:

```sh
wt create feature/login --from main
```

`--branch` and `--from` cannot be used together.

## Commands

Run commands from any worktree in the same repository:

| Command | What it does |
| --- | --- |
| `wt create <name> [--branch <branch> \| --from <ref>]` | Create a worktree, branch, and isolated Compose environment. |
| `wt ls` | List managed worktrees and their Docker status. |
| `wt info [name]` | Print the saved environment metadata. |
| `wt start [name]` | Start its Compose services. |
| `wt stop [name]` | Stop its Compose services. |
| `wt restart [name]` | Restart its Compose services. |
| `wt docker [name] -- <compose args...>` | Run a Docker Compose command in that worktree's project. |
| `wt reset [name] [--force]` | Stop the environment, recopy configured paths, refresh cloned volumes, and start it again. |
| `wt rm <name> [--force]` | Remove the managed environment and Git worktree while keeping its branch. |
| `wt completion <zsh\|bash>` | Print a shell completion script. |

Commands with an optional `[name]` default to the managed worktree that contains the current directory.

Pass `-w <dir>` (or `--working-dir <dir>`) to run a command as if `wt` was started in that directory, for example for a repository in a subdirectory. It can go before or after the command, but not after `--`:

```sh
wt -w apps/shop create feature/login
wt ls --working-dir apps/shop
wt docker -w apps/shop feature/login -- logs -f app
```

### Shell completion

Tab completes commands, options, worktree names (shown with their branch in zsh), branches after `--branch` and `--from`, and directories after `-w`. Load it from your shell's startup file:

```sh
# ~/.zshrc, after compinit
source <(wt completion zsh)

# ~/.bashrc
eval "$(wt completion bash)"
```

In zsh you can instead save the script as `_wt` in a directory on your `fpath`. In bash, use `eval` as shown: the bash 3.2 that ships with macOS cannot `source` a process substitution. Worktree names are read from `wt`'s state files. Only `wt start`, `wt stop` and `wt restart` also ask Docker, to offer just the worktrees that are stopped or running. If Docker does not answer within 1.5 seconds, they offer every worktree.

### JSON output

Every command except `wt docker` accepts `--format json` (or `--format=json`) to print its result as JSON on stdout. Use it from scripts and coding agents instead of parsing the tables. Progress still goes to stderr, and errors are printed to stderr as text with a non-zero exit status.

```sh
wt ls --format json
wt info feature/login --format json | jq -r .path
```

`wt ls` prints an array of environments. `wt info` prints one environment. Each container has its `name`, Compose `service`, Docker `state` (such as `running` or `exited`) and human-readable `status` (such as `Up 2 hours (healthy)`). Values that are absent, such as the branch of a detached checkout, are `null`.

```json
[
  {
    "name": "feature/login",
    "branch": "feature/login",
    "path": "/code/worktrees/feature--login",
    "status": "ready",
    "dockerStatus": "running",
    "projectName": "wt-1a2b3c-feature--login"
  }
]
```

`create`, `start`, `stop`, `restart`, `reset`, and `rm` print `{ "name", "action", "completed" }`. `create` also includes `path` and `projectName`. A declined `reset` or `rm` prints `"completed": false` and exits with status 0. Without a terminal, `reset` and `rm` need `--force`.

For example, inspect or run a command against a worktree's Compose project:

```sh
wt docker feature/login -- ps
wt docker feature/login -- logs -f app

# from inside the feature/login worktree
wt docker -- exec app sh
```

`reset` and `rm` ask before destructive changes. Pass `--force` to skip the confirmation:

```sh
wt reset feature/login --force
wt rm feature/login --force
```

Long-running commands show the current step and completed steps, including when each configured hook starts and finishes. For example, the progress view identifies `worktree.before_create` and `source.after_create` hooks by their executable path or as an inline script. Confirmation prompts list the directory, Compose project, paths, and volumes that are affected. Cancel is preselected. Use the arrow keys or `y` to select an action, then press Enter. Esc or `n` cancels. When stdout is redirected, type `yes` at the prompt on stderr to proceed.

## Configuration

Put `.wt.yml` at the root of the source checkout or the main checkout. If the source checkout has no config file, `wt create` uses the main checkout’s file. Reset reloads the same configuration path used at creation. If that file is missing, restore it before retrying. Defaults are an adjacent `../worktrees` directory, empty copy paths, and empty hooks.

```yaml
worktrees:
  directory: ../worktrees

copy:
  - .env
  - storage

hooks:
  worktree:
    before_create:
      script: |
        set -eu
        echo "Preparing $WORKTREE_NAME at $WORKTREE_PATH"
        # Add any per-worktree setup here.
    after_create:
      script: |
        set -eu
        echo "Started $COMPOSE_PROJECT_NAME"
  source:
    after_create: scripts/register-worktree.sh
```

### `worktrees.directory`

The directory where worktrees are created. Relative paths are resolved from the main checkout, or from the parent of the Git directory for a bare repository. When an existing linked checkout uses a separate Git directory and Git cannot identify its main checkout, `wt` uses the main checkout recorded in its state or falls back to the current checkout. The default is `../worktrees`.

### `copy`

Relative files and directories copied from the source checkout into each new worktree. `wt reset` replaces these paths with fresh copies from the source checkout. Paths must stay inside the repository, and overlapping entries are not allowed. Use this for files such as `.env` or seed data; Docker volumes are handled separately.

### `hooks`

Hooks run while an environment is created by `wt create` and again when it is rebuilt by `wt reset`. They do not run for `wt start`, `wt stop`, or `wt restart`. There are two events:

- `before_create`: after the worktree, copied files, and cloned volumes are in place, before Docker Compose starts the services.
- `after_create`: after Docker Compose has started the services.

Hooks are grouped by where they run:

- `hooks.worktree`: in the new worktree directory. Use these for per-worktree setup.
- `hooks.source`: in the source checkout, which is the checkout `wt create` was run from and the same directory as `SOURCE_WORKTREE_PATH`. Use these for work that belongs to the originating repository, such as dumping data or registering the new environment in a shared proxy config.

A hook can be an executable path or an inline shell script:

```yaml
hooks:
  worktree:
    before_create: scripts/before-create.sh
    after_create:
      script: |
        ./bin/clear-cache
  source:
    after_create:
      script: |
        echo "$WORKTREE_NAME is up at $WORKTREE_PATH" >> .wt-environments.log
```

Executable paths are relative to the directory the hook runs in. Inline scripts run with `/bin/sh` and need `set -e` if they should stop at the first failure. Hooks run with stdin closed and no terminal. Redirect background jobs’ output to a file if you need to keep their logs. Hooks execute repository commands during create and reset, so use them with repositories you trust. Source hooks wrap the worktree hooks in this order.

1. `source.before_create`
2. `worktree.before_create`
3. Docker Compose startup
4. `worktree.after_create`
5. `source.after_create`

Because `wt reset` runs every hook again, keep them safe to repeat. Executable source hooks are checked before anything is created or reset.

All hooks receive these environment variables:

- `WORKTREE_NAME`: a Docker-safe slug derived from the worktree name (for example, `feature/login` becomes `feature--login`).
- `WORKTREE_ORIGINAL_NAME`: the name accepted by `wt`, including any slashes.
- `WORKTREE_BRANCH`: the checked-out Git branch.
- `WORKTREE_PATH`: absolute path to the worktree.
- `WORKTREE_COMPOSE_PROJECT_NAME`: Compose project name of the new environment.
- `SOURCE_WORKTREE_PATH`: absolute path to the source checkout.
- `SOURCE_COMPOSE_PROJECT_NAME`: Compose project name of the running source environment.
- `WORKTREE_COMPOSE_FILE` and `SOURCE_COMPOSE_FILE` give the Compose files for each project.
- `COMPOSE_PROJECT_NAME` and `COMPOSE_FILE` identify the project in the hook’s checkout. A worktree hook can use plain `docker compose run` or `docker compose exec` and will use the cloned volumes.

The slug is useful in hostnames and resource names. Use the original name for commands such as `wt info "$WORKTREE_ORIGINAL_NAME"`.

## Worktrees of a nested repository

Some repositories only run inside another one. A Shopware plugin, for example, lives in its own Git repository under `custom/plugins/` of a Shopware checkout and needs that checkout's Docker environment. Set `host` in the nested repository's `.wt.yml` to work on it with `wt`:

```yaml
# custom/plugins/SwagExample/.wt.yml
host:
  path: ../../.. # root of the host checkout, relative to this checkout
  from: trunk # optional host ref to check out; defaults to the host checkout's HEAD

copy:
  - .env.local

hooks:
  worktree:
    after_create:
      script: |
        set -eu
        docker compose exec -T web bin/console plugin:refresh
        docker compose exec -T web bin/console plugin:install --activate --reinstall SwagExample
```

Run the commands from the nested repository:

```sh
cd custom/plugins/SwagExample
wt create feature/checkout
```

`wt create` then:

1. Creates a worktree of the host repository with a detached HEAD, so the host repository gets no new branch. It uses the host’s `.wt.yml` for the worktree directory, copied files, cloned volumes, and hooks, just like `wt create` in the host checkout. The host worktree is named after the nested checkout’s directory and the worktree name, for example `swagexample/feature/checkout`.
2. Adds a worktree of the nested repository on the new branch `feature/checkout` at the same relative path inside the host worktree, such as `custom/plugins/SwagExample`. The host’s Compose bind mounts expose it to the containers.
3. Copies the nested repository’s `copy` paths into it.
4. Starts the host environment. Hooks run in this order: the host’s before hooks, the nested repository’s before hooks, Docker Compose startup, the host’s after hooks, then the nested repository’s after hooks. The host is fully set up before the nested hooks run.

The nested repository’s hooks run in its own checkouts: `hooks.worktree` in the new nested worktree and `hooks.source` in the checkout `wt create` was run from. `COMPOSE_PROJECT_NAME` and `COMPOSE_FILE` address the host environment, so plain `docker compose exec` reaches its containers. `WORKTREE_NAME`, `WORKTREE_BRANCH`, and `WORKTREE_PATH` describe the nested worktree. These variables describe the host worktree:

- `HOST_WORKTREE_NAME`: its Docker-safe slug, such as `swagexample--feature--checkout`.
- `HOST_WORKTREE_ORIGINAL_NAME`: its name.
- `HOST_WORKTREE_PATH`: its absolute path.
- `HOST_SOURCE_WORKTREE_PATH`: the host checkout it was created from.

The host hooks see the host worktree as usual. Their `WORKTREE_BRANCH` is empty because the host worktree is detached.

From the nested repository, `wt ls`, `info`, `start`, `stop`, `restart`, and `docker` work on the host environment. `wt reset` refreshes the host environment and the nested `copy` paths and runs both sets of hooks again. `wt rm` removes the nested worktree first, then the host worktree and its Docker resources. The nested branch is kept. The confirmation shows how many files in the nested worktree have uncommitted changes.

The host repository lists the host worktree as detached. It refuses `wt rm` and `wt reset` for that worktree, because they would delete the nested worktree or skip its hooks. Run those commands from the nested repository instead.

`host` cannot be combined with `worktrees`, because the host’s configuration sets the worktree directory. The host checkout must not set `host` itself. The host repository should ignore the nested path, as Shopware does for `custom/plugins`. Otherwise the nested worktree shows up as untracked files in the host worktree. `wt create` stops if the host repository tracks files at that path.

## Docker volumes

`wt` copies non-external named volumes declared in the source Compose configuration, including volumes that currently have no container attached. Reset can read volumes the source project retained after `docker compose down`. If source data is missing, reset stops before tearing down the target or removing its old volumes. External volumes remain shared. Anonymous volumes start empty and are removed when you reset or remove a worktree.

The volume copy runs in a digest-pinned Debian image. Set `WT_VOLUME_COPY_IMAGE` to use a different image that contains Bash and GNU tar with sparse file, extended attribute, and ACL support.

Stop writes or stop the source services before cloning a database volume if you need a consistent snapshot. Use dynamic host ports and omit fixed `container_name` values when running the source and worktree projects side by side.

## Recovering an environment

After a partial create or reset, run `wt info <name>` to see the saved error. Fix the issue and rerun `wt reset <name>` to retry setup, or run `wt rm <name>` to remove the checkout and its Docker resources. Removing a source worktree leaves its children running, but they need that source to reset. Reuse the branch from a removed worktree with `wt create <name> --branch <branch>`.

If the process is killed before it can release its lock, verify that the process shown in the error has exited before removing the lock file named in the error.

## Development checks

```sh
pnpm build
pnpm test
pnpm typecheck
WT_DOCKER_INTEGRATION=1 pnpm test:e2e
pnpm test:coverage
pnpm lint
pnpm audit
pinact run --check
```

## License

[MIT](LICENSE)
