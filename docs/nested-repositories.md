# Nested repositories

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

`host.path` is absolute or relative to the nested checkout. `host` cannot be combined with `worktrees` or `volumes`, because the host's configuration sets the worktree directory and how volumes are cloned. The host checkout must not set `host` itself.

## Creating a worktree

Run the commands from the nested repository:

```sh
cd custom/plugins/SwagExample
wt create feature/checkout
```

`wt create` then:

1. Runs the host's `source.before_create` hook, then the nested repository's, before anything is created.
2. Creates a worktree of the host repository with a detached HEAD, so the host repository gets no new branch. It uses the host's `.wt.yml` for the worktree directory, copied files, cloned volumes, and hooks, just like `wt create` in the host checkout. The host worktree is named after the nested checkout's directory and the worktree name, for example `swagexample/feature/checkout`.
3. Adds a worktree of the nested repository on the new branch `feature/checkout` at the same relative path inside the host worktree, such as `custom/plugins/SwagExample`. The host's Compose bind mounts expose it to the containers.
4. Copies the nested repository's `copy` paths into it.
5. Starts the host environment and runs the remaining hooks in this order: the host's `worktree.before_create`, the nested repository's `worktree.before_create`, Docker Compose startup, the host's after hooks, then the nested repository's after hooks. The host is fully set up before the nested after hooks run.

The host repository should ignore the nested path, as Shopware does for `custom/plugins`. Otherwise the nested worktree shows up as untracked files in the host worktree. `wt create` stops if the host repository tracks files at that path.

## Hook variables

The nested repository's hooks run in its own checkouts: `hooks.worktree` in the new nested worktree and `hooks.source` in the checkout `wt create` was run from. `COMPOSE_PROJECT_NAME` and `COMPOSE_FILE` address the host environment, so plain `docker compose exec` reaches its containers. `WORKTREE_NAME`, `WORKTREE_BRANCH`, and `WORKTREE_PATH` describe the nested worktree.

These additional variables describe the host worktree:

| Variable | Value |
| --- | --- |
| `HOST_WORKTREE_NAME` | Its Docker-safe slug, such as `swagexample--feature--checkout`. |
| `HOST_WORKTREE_ORIGINAL_NAME` | Its name. |
| `HOST_WORKTREE_PATH` | Its absolute path. |
| `HOST_SOURCE_WORKTREE_PATH` | The host checkout it was created from. |

The host's hooks see the host worktree as usual. Their `WORKTREE_BRANCH` is empty because the host worktree is detached.

## Other commands

From the nested repository:

- `wt ls`, `info`, `start`, `stop`, `restart`, and `docker` work on the host environment.
- `wt path` and `wt cd` lead to the nested worktree inside the host worktree.
- `wt reset` refreshes the host environment and the nested `copy` paths, and runs the worktree hooks of both repositories again, but not their source hooks.
- `wt rm` removes the nested worktree first, then the host worktree and its Docker resources. The nested branch is kept. The confirmation shows how many files in the nested worktree have uncommitted changes.

The host repository lists the host worktree as detached. It refuses `wt rm` and `wt reset` for that worktree, because they would delete the nested worktree or skip its hooks. Run those commands from the nested repository instead. With `--format json`, `wt ls` and `wt info` in the host repository report the nested worktree and the checkout to run them in as [`nested`](json-output.md#linked-worktrees), and the nested repository reports the host environment as `host`.
