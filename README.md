# wt

`wt` creates and manages isolated development environments from Git worktrees. It pairs each worktree with its own Docker Compose project, copies selected files from the source checkout, and clones eligible named Docker volumes so you can work on multiple branches without sharing mutable app data.

## How it works

- A worktree is created under the directory configured by `worktrees.directory` (default: `../worktrees`).
- By default, the worktree name is also used as the new Git branch name. Slash-separated names such as `feature/login` keep that exact branch name and use a flat directory such as `feature--login`.
- Each worktree gets a separate Compose project name and a separate set of cloned named volumes.
- `wt` discovers the running Compose project for the current checkout. Start that project before creating a worktree.
- State and Compose volume overrides are stored in the repository's shared Git metadata, so they are available from any linked worktree.

## Install from this repository

Requires Node.js, pnpm, Git, and Docker Compose. From a clone of this repository:

```sh
pnpm install
pnpm build
pnpm add --global .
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

A remote branch that has not been fetched yet is fetched automatically. This also works in clones that only track some branches (for example `git clone --single-branch`): the branch is added to the remote's fetch configuration. In a shallow clone the branch is fetched with a depth of one commit, so run `git fetch --deepen=<n>` in the worktree if you need more history.

To create a new branch from a ref other than `HEAD`:

```sh
wt create feature/login --from main
```

`--branch` and `--from` cannot be used together.

## Commands

Run commands from any worktree in the same repository:

| Command | What it does |
| --- | --- |
| `wt create <name> [--branch <local-branch> \| --from <ref>]` | Create a worktree, branch, and isolated Compose environment. |
| `wt ls` | List managed worktrees and their Docker status. |
| `wt info [name]` | Print the saved environment metadata. |
| `wt start [name]` | Start its Compose services. |
| `wt stop [name]` | Stop its Compose services. |
| `wt restart [name]` | Restart its Compose services. |
| `wt docker [name] -- <compose args...>` | Run a Docker Compose command in that worktree's project. |
| `wt reset [name]` | Stop the environment, recopy configured paths, refresh cloned volumes, and start it again. |
| `wt rm <name>` | Remove the managed environment and Git worktree. |

Commands with an optional `[name]` default to the managed worktree that contains the current directory.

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

Long-running commands show the current step and completed steps, including when each configured hook starts and finishes. For example, the progress view identifies `worktree.before_create` and `source.after_create` hooks by their executable path or as an inline script. Confirmation prompts list the directory, Compose project, paths, and volumes that are affected. Cancel is preselected, so Enter alone changes nothing: choose with the arrow keys and Enter, or answer directly with `y` or `n`. Esc cancels.

## Configuration

Create a `.wt.yml` file at the root of the source checkout. All fields are optional; defaults are an adjacent `../worktrees` directory, no copied paths, and no hooks.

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

The directory where worktrees are created. Relative paths are resolved from the main repository root. The default is `../worktrees`.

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

Executable paths are relative to the directory the hook runs in, and inline scripts run there with `/bin/sh`. Source hooks wrap the worktree hooks, so the order is:

1. `source.before_create`
2. `worktree.before_create`
3. Docker Compose startup
4. `worktree.after_create`
5. `source.after_create`

Because `wt reset` runs every hook again, keep them safe to repeat. Executable source hooks are checked before anything is created or reset.

All hooks receive these environment variables:

- `WORKTREE_NAME`: a Docker-safe slug derived from the worktree name (for example, `feature/login` becomes `feature--login`).
- `WORKTREE_PATH`: absolute path to the worktree.
- `WORKTREE_COMPOSE_PROJECT_NAME`: Compose project name of the new environment.
- `SOURCE_WORKTREE_PATH`: absolute path to the source checkout.
- `SOURCE_COMPOSE_PROJECT_NAME`: Compose project name of the running source environment.
- `COMPOSE_PROJECT_NAME`: the Compose project of the directory the hook runs in. It is the new environment's project in `hooks.worktree` and the source project in `hooks.source`, so a plain `docker compose exec ...` reaches the services that live next to the hook. To reach the other project, pass `-p "$WORKTREE_COMPOSE_PROJECT_NAME"` or `-p "$SOURCE_COMPOSE_PROJECT_NAME"`.

The slug is useful in hostnames and resource names. The original branch and worktree name remain unchanged and are shown by `wt ls`.

## Docker volumes

Named volumes from the running source Compose project are cloned automatically when creating a worktree and refreshed by `wt reset`. The generated Compose override points the worktree project at its own cloned volumes. External volumes are treated as shared resources and are not cloned. There is no volume-copy setting in `.wt.yml`.

Copying a live database volume can capture inconsistent data while the source database is running. Stop writes or stop the source services first when you need a consistent snapshot.

## Development checks

```sh
pnpm build
pnpm test
pnpm test:coverage
pnpm test:e2e
pnpm lint
```
