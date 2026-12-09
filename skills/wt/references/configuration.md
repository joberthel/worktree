# Configuring `.wt.yml`

Read this before you write or change a repository's `.wt.yml`. Only do so when the user asks.

## Where wt reads it

`wt` reads `.wt.yml` from the root of the source checkout, the checkout `wt create` runs in. If it has none, `wt` uses the main checkout's file. Without any file it uses the defaults: worktrees in `../worktrees`, no copied paths, no hooks. The file does not need to be committed for `wt create` to use it. `wt reset` reloads the file that was used at creation.

## Before writing it

1. Read the Compose file of the repository. Note which files the services need that Git does not track (`git status --ignored` lists them), such as `.env.local`, and which setup commands a fresh environment needs, such as cache clearing or migrations.
2. Check that the Compose file allows a second project to run next to the first: no fixed `container_name`, and dynamic host ports (`"80"` or `"127.0.0.1::80"` instead of `"8080:80"`). Otherwise the worktree's services clash with the source project. Suggest these changes to the user; do not make them unasked.
3. Ask the user which untracked files to copy and which commands to run, if it is not clear.

## Full example

```yaml
# yaml-language-server: $schema=https://unpkg.com/@joberthel/worktree@1/schema/wt.schema.json
worktrees:
  directory: ../worktrees

copy:
  - .env.local
  - storage

hooks:
  worktree:
    before_create: scripts/wt-before-create.sh
    after_create:
      script: |
        set -eu
        docker compose exec -T app bin/console cache:clear
  source:
    after_create:
      script: |
        set -eu
        echo "$WORKTREE_ORIGINAL_NAME is up at $WORKTREE_PATH" >> .wt-environments.log
```

Keep the schema comment as the first line; editors then complete and validate the file. Unknown keys and wrong types are rejected with `invalid_config`, so a typo fails early.

## Keys

| Key | Meaning |
| --- | --- |
| `worktrees.directory` | Where worktrees are created, absolute or relative to the main checkout. Default `../worktrees`. |
| `copy` | Files and directories copied from the source checkout into each new worktree, for anything Git does not track. Paths are relative, stay inside the repository, and must not overlap (`storage` and `storage/app` together are rejected). `wt reset` replaces them with fresh copies. On copy-on-write file systems such as APFS each entry is cloned in one step, so large directories such as `vendor` are cheap to copy. |
| `volumes.pause_source` | `true` pauses the running source containers that use the volumes while `wt create` and `wt reset` copy them, for a consistent copy of a database that is being written to. The paused services do not respond during the copy. Default `false`. |
| `hooks.worktree.before_create`, `hooks.worktree.after_create` | Run in the new worktree. |
| `hooks.source.before_create`, `hooks.source.after_create` | Run in the source checkout, for work that belongs there, such as refreshing data the worktree copies or registering the environment in a shared proxy config. |
| `host.path`, `host.from` | Make this a nested repository; see [Nested repositories](#nested-repositories). |

Docker volumes work without configuration. `wt` clones every non-external named volume of the source Compose project. External volumes stay shared between all environments; anonymous volumes start empty. By default the source services keep running during the copy, so a database that writes meanwhile can leave an inconsistent clone, and `wt` does not detect that. Suggest `volumes.pause_source: true` if the user needs consistent copies; the copy is then crash-consistent, like after a power failure.

## Hooks

`wt create` runs these steps:

1. `source.before_create`
2. Creating the Git worktree
3. Copying the `copy` paths
4. Cloning the Docker volumes
5. `worktree.before_create`
6. Docker Compose startup
7. `worktree.after_create`
8. `source.after_create`

`source.before_create` runs before anything is created, so it can prepare what the worktree takes from the source: update the branch it starts from, write or refresh a `copy` path (which may not exist before the hook), or change source data before the volumes are cloned. `WORKTREE_PATH` does not exist yet while it runs. If it fails, nothing is created.

`wt reset` runs steps 3 to 7 again, never the source hooks. `wt start`, `stop` and `restart` do not run hooks.

A hook is either a path to an executable, relative to the directory it runs in, or an inline `script` run with `/bin/sh`:

- Start inline scripts with `set -eu`, or a failing command does not stop them.
- An executable worktree hook must be committed at the revision the worktree checks out, or be inside a `copy` path. Otherwise `wt create` refuses to start.
- Hooks run without a terminal and with stdin closed, so use `docker compose exec -T` and non-interactive flags.
- `wt reset` runs the worktree hooks again. Make them safe to repeat, for example `plugin:install --reinstall` instead of `plugin:install`.
- A failing worktree hook or `source.after_create` leaves the worktree in the `failed` state; `wt reset` retries the worktree hooks. A failed `source.after_create` is not retried, so run its commands by hand in the source checkout.

Variables available in every hook:

| Variable | Value |
| --- | --- |
| `WORKTREE_NAME` | Docker-safe slug of the name, such as `feature--login`. Use it in hostnames and resource names. |
| `WORKTREE_ORIGINAL_NAME` | The name given to `wt`, such as `feature/login`. Use it in `wt` commands. |
| `WORKTREE_BRANCH` | The checked-out branch. |
| `WORKTREE_PATH` | Absolute path of the new worktree. |
| `WORKTREE_COMPOSE_PROJECT_NAME`, `WORKTREE_COMPOSE_FILE` | Compose project and files of the new environment. |
| `SOURCE_WORKTREE_PATH` | Absolute path of the source checkout. |
| `SOURCE_COMPOSE_PROJECT_NAME`, `SOURCE_COMPOSE_FILE` | Compose project and files of the source environment. |
| `COMPOSE_PROJECT_NAME`, `COMPOSE_FILE` | The project of the checkout the hook runs in, so plain `docker compose exec` reaches the right containers. |

## Nested repositories

A repository that only runs inside another checkout, such as a Shopware plugin in `custom/plugins/SwagExample`, points at its host instead of having its own environment:

```yaml
# custom/plugins/SwagExample/.wt.yml
host:
  path: ../../.. # root of the host checkout, relative to this checkout
  from: trunk # optional host ref; defaults to the host checkout's HEAD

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

Rules:

- `host.path` must be the root of the host checkout, absolute or relative to this checkout, and this checkout must lie inside it.
- `host` cannot be combined with `worktrees` or `volumes`; the host's `.wt.yml` sets the worktree directory and how volumes are cloned. The host's file must not set `host` itself.
- The host repository must ignore the nested path, as Shopware does for `custom/plugins`. `wt create` stops if the host tracks files there.
- The host's `.wt.yml` still applies to the host worktree: its `copy` paths, volumes and hooks.

Hook order: the host's `source.before_create`, the nested `source.before_create` (both before anything is created), then the host's and the nested `worktree.before_create`, Docker Compose startup, the host's after hooks, then the nested after hooks. The host is fully set up before the nested after hooks run.

The nested hooks run in the nested checkouts. `COMPOSE_PROJECT_NAME` and `COMPOSE_FILE` address the host environment, and `WORKTREE_*` describes the nested worktree. These variables describe the host worktree:

| Variable | Value |
| --- | --- |
| `HOST_WORKTREE_NAME` | Its Docker-safe slug, such as `swagexample--feature--checkout`. |
| `HOST_WORKTREE_ORIGINAL_NAME` | Its name. |
| `HOST_WORKTREE_PATH` | Its absolute path. |
| `HOST_SOURCE_WORKTREE_PATH` | The host checkout it was created from. |

## Checking the result

No command only validates the file. `wt create` reports problems with `invalid_config` before it creates anything. To try a new configuration end to end, ask the user before you create a test worktree, because it copies volumes and runs the hooks, and remove it afterwards following the usual `wt rm` rules.
