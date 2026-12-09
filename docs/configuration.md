# Configuration

`wt` reads `.wt.yml` from the root of the source checkout, the checkout you run `wt create` from. If the source checkout has no config file, `wt create` uses the main checkout's file. Without any file, `wt` uses the defaults: an adjacent `../worktrees` directory, no copied paths, and no hooks.

`wt reset` reloads the same configuration path that was used at creation. If that file is missing, restore it before retrying.

A full example:

```yaml
# yaml-language-server: $schema=https://unpkg.com/@joberthel/worktree@1/schema/wt.schema.json
worktrees:
  directory: ../worktrees

copy:
  - .env
  - storage

volumes:
  pause_source: true

hooks:
  worktree:
    before_create:
      script: |
        set -eu
        echo "Preparing $WORKTREE_NAME at $WORKTREE_PATH"
    after_create:
      script: |
        set -eu
        echo "Started $COMPOSE_PROJECT_NAME"
  source:
    after_create: scripts/register-worktree.sh
```

Unknown keys are rejected, so a typo fails early instead of being ignored. For the `host` key, see [Nested repositories](nested-repositories.md).

## Editor support

`wt` publishes a [JSON Schema](../schema/wt.schema.json) for `.wt.yml`. Add this comment as the first line of the file to get completion, descriptions, and validation in editors that read this comment, such as VS Code with the Red Hat YAML extension:

```yaml
# yaml-language-server: $schema=https://unpkg.com/@joberthel/worktree@1/schema/wt.schema.json
```

The schema catches unknown keys and wrong types. `wt` still checks the rest when it loads the file, such as paths that leave the repository or overlapping `copy` entries.

## `worktrees.directory`

The directory where worktrees are created. The default is `../worktrees`.

Relative paths are resolved from the main checkout, or from the parent of the Git directory for a bare repository. When an existing linked checkout uses a separate Git directory and Git cannot identify its main checkout, `wt` uses the main checkout recorded in its state or falls back to the current checkout.

## `copy`

Relative files and directories copied from the source checkout into each new worktree. Use this for files that Git does not track, such as `.env` or seed data. Docker volumes are cloned separately; see [Docker volumes](#docker-volumes).

`wt reset` replaces these paths with fresh copies from the source checkout. Paths must stay inside the repository, and overlapping entries such as `storage` and `storage/app` are not allowed.

On file systems with copy-on-write, such as APFS on macOS, `wt` clones each entry in one step instead of copying its data, so large directories such as `vendor` or `node_modules` take little time and space. A cloned directory keeps its special files, such as FIFOs, and the modification times of its files; its directories get the current time. Where an entry cannot be cloned, for example across volumes, `wt` copies it file by file and skips special files.

## `hooks`

Hooks run while `wt create` sets up an environment. `wt reset` runs the worktree hooks again when it rebuilds the environment, but not the source hooks. Hooks do not run for `wt start`, `wt stop`, or `wt restart`.

There are two events:

- `before_create`: before Docker Compose starts the services. `source.before_create` runs first, before anything is created, so it can prepare what the new environment takes from the source checkout. `worktree.before_create` runs after the worktree, copied files, and cloned volumes are in place.
- `after_create`: after Docker Compose has started the services.

Hooks are grouped by where they run:

- `hooks.worktree` runs in the new worktree directory. Use it for per-worktree setup.
- `hooks.source` runs in the source checkout, the checkout `wt create` was run from and the same directory as `SOURCE_WORKTREE_PATH`. Use it for work that belongs to the originating repository, such as refreshing data that the new worktree copies or registering the new environment in a shared proxy config. `wt reset` does not run them, because it rebuilds only the worktree's environment and leaves the source checkout as it is.

A hook is an executable path or an inline shell script:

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

Executable paths are relative to the directory the hook runs in. Executable source hooks are checked before anything is created. Inline scripts run with `/bin/sh` and need `set -e` if they should stop at the first failure.

Hooks run with stdin closed and no terminal. If a hook starts background jobs, redirect their output to a file to keep their logs. Hooks execute repository commands during create and reset, so use them only with repositories you trust.

### Order

`wt create` runs these steps:

1. `source.before_create`
2. Creating the Git worktree
3. Copying the `copy` paths
4. Cloning the Docker volumes
5. `worktree.before_create`
6. Docker Compose startup
7. `worktree.after_create`
8. `source.after_create`

Because `source.before_create` runs first, it can change what the later steps take from the source checkout. For example, it can update the source branch the new branch starts from, write or refresh a file listed in `copy`, or change data in the source database before its volume is cloned. `wt` checks that the `copy` paths exist after this hook, so the hook can also create them. Its variables describe the worktree that is about to be created, but `WORKTREE_PATH`, the copied files, and the cloned volumes do not exist yet. If it fails, `wt create` stops without creating anything.

`wt reset` runs only steps 3 to 7 again, so keep the worktree hooks safe to repeat.
If `wt create` failed in `source.after_create`, `wt reset` does not run it; run its commands by hand in the source checkout.

### Variables

All hooks receive these environment variables:

| Variable | Value |
| --- | --- |
| `WORKTREE_NAME` | A Docker-safe slug of the worktree name, for example `feature--login` for `feature/login`. |
| `WORKTREE_ORIGINAL_NAME` | The name given to `wt`, including any slashes. |
| `WORKTREE_BRANCH` | The checked-out Git branch. |
| `WORKTREE_PATH` | Absolute path to the worktree. |
| `WORKTREE_COMPOSE_PROJECT_NAME` | Compose project name of the new environment. |
| `WORKTREE_COMPOSE_FILE` | Compose files of the new environment. |
| `SOURCE_WORKTREE_PATH` | Absolute path to the source checkout. |
| `SOURCE_COMPOSE_PROJECT_NAME` | Compose project name of the running source environment. |
| `SOURCE_COMPOSE_FILE` | Compose files of the source environment. |
| `COMPOSE_PROJECT_NAME`, `COMPOSE_FILE` | The project of the checkout the hook runs in. |

The `*_COMPOSE_FILE` and `COMPOSE_FILE` lists are separated by `COMPOSE_PATH_SEPARATOR`, or by `:` if it is not set. The worktree's list includes the override file that points the project at its cloned volumes.

Because `COMPOSE_PROJECT_NAME` and `COMPOSE_FILE` are set, a worktree hook can use plain `docker compose run` or `docker compose exec` and reaches the new environment with its cloned volumes.

The slug is useful in hostnames and resource names. Use the original name for commands such as `wt info "$WORKTREE_ORIGINAL_NAME"`.

[Nested repositories](nested-repositories.md#hook-variables) receive additional `HOST_*` variables.

## Docker volumes

`wt` clones the non-external named volumes declared in the source Compose configuration, including volumes that currently have no container attached. It copies up to three volumes at a time.

- External volumes remain shared between the source and all worktrees.
- Anonymous volumes start empty and are removed when you reset or remove a worktree.
- `wt reset` can read volumes that the source project kept after `docker compose down`. If source data is missing, reset stops before it tears down the target or removes its old volumes.

Use dynamic host ports and leave out fixed `container_name` values, so the source and worktree projects can run side by side.

### `volumes.pause_source`

By default, the source services keep running while `wt` copies their volumes. A database that writes during the copy can leave the clone inconsistent, and `wt` does not notice: it only stops with an error when a source volume was removed or recreated during the copy.

Set `volumes.pause_source` to `true` for a consistent copy:

```yaml
volumes:
  pause_source: true
```

`wt create` and `wt reset` then pause the running containers that mount any of the copied volumes before the first copy starts, and unpause them after the last copy has finished, also when a copy fails or the command is interrupted. Containers that were paused already or not running are left alone.

- The copy is crash-consistent: it holds what the containers had written when they were paused, as after pulling the plug, not as after a clean shutdown. Databases with a write-ahead log, such as PostgreSQL or MySQL with InnoDB, recover from it when the clone starts.
- The paused services do not respond while the volumes are copied. Requests to them wait, and their clients can time out.
- Run one `wt create` or `wt reset` at a time from the same source checkout. A second command leaves alone the containers that the first one paused, so the first one can unpause them while the second one still copies.
- If `wt` is killed before it can unpause the containers, they stay paused; see [Troubleshooting](troubleshooting.md#source-containers-stay-paused).

For a copy after a clean shutdown instead, stop the source services with `docker compose stop` before you run `wt create` or `wt reset`, and start them again afterwards.

## Environment variables

| Variable | Effect |
| --- | --- |
| `WT_VOLUME_COPY_IMAGE` | The image that copies volumes. The default is a digest-pinned Debian image. A replacement needs Bash and GNU tar with sparse file, extended attribute, and ACL support. |
| `NO_COLOR` | Turns off colored output. |
