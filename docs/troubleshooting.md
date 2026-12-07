# Troubleshooting

## A create or reset failed

`wt` records how far setup got. After a partial create or reset:

1. Run `wt info <name>` to see the saved error.
2. Fix the cause, for example a failing hook or a missing `.wt.yml`.
3. Run `wt reset <name>` to retry the setup, or `wt rm <name>` to remove the checkout and its Docker resources.

`wt start`, `stop` and `restart` refuse an environment whose setup did not get far enough to start it, and point you to these two commands.

## Reset cannot find the source data

`wt reset` copies files and volumes from the source checkout the worktree was created from. It stops before it tears anything down if that data is missing:

- Restore the `.wt.yml` that was used at creation if it was deleted.
- Make sure the source project's volumes still exist. They survive `docker compose down`, but not `docker compose down --volumes`.
- Removing a source worktree leaves the worktrees created from it running, but they cannot be reset anymore.

## Commands fail with "Worktree … is busy" or "Worktree operations are locked"

`wt` locks a worktree while `create`, `reset`, `rm`, `start`, `stop` or `restart` changes it. `create` and `reset` also lock the managed worktree they copy from, if there is one. Commands on other worktrees run at the same time. A second command on a busy worktree fails at once with "Worktree … is busy".

`wt` also takes a short repository lock while it registers a new worktree, adds a Git worktree, or unregisters one that `wt rm` removes. `wt rm` moves the worktree's directory aside and deletes it after it has released the lock, so removals that run at the same time do not wait for each other's deletes. A command waits up to a minute for the lock and fails with "Worktree operations are locked" when it is not released in time.

Both errors name the lock file and its owner: the PID, the `wt` command, its start time and its host. Usually that command is still running, for example a long `wt create`; retry when it has finished.

### Removing a stale lock

A command that is killed, crashes, or is stopped by a reboot cannot release its lock. The next command that needs the lock takes it over when it can tell that the owner no longer runs: the owner ran on the same host, and its PID no longer runs or now belongs to a process that started at another time. It says so:

```text
Took over the lock of worktree feature/login from PID 24784 (wt create feature/login, started 2026-12-02T13:30:51.123Z on mbp.local), which no longer runs.
```

The killed command may have left the worktree half done. Run `wt info <name>` to see its status, and see [A create or reset failed](#a-create-or-reset-failed).

`wt` keeps a lock whose owner it cannot check: one taken on another host, for example when the Git directory is on a shared drive, one taken by wt 1.4.0 or older, which did not record the host, or a lock file that does not name its owner. The error then suggests `wt unlock`:

```sh
wt unlock feature/login --dry-run   # show the lock, its owner, and whether it still runs
wt unlock feature/login             # ask, then remove the lock
wt unlock --repository              # the repository lock instead
```

`wt unlock` refuses while the owner still runs on this host. Remove a lock only when its command no longer runs: two commands that change the same worktree at once can break it. For a [nested repository](nested-repositories.md), run `wt unlock` in the nested repository: it also removes the lock of the host worktree, and `--repository` also the repository lock of the host repository.

Worktree locks are in `.git/wt/locks/`, the repository lock is `.git/wt/repository.lock`. A file that ends in `.takeover` next to a lock belongs to a command that was killed while it took the lock over; `wt unlock` removes it with the lock. Prefer `wt unlock` to deleting lock files by hand: it checks that the lock did not change in the meantime.

## Containers conflict with the source project

If a worktree's services fail to start because a port or container name is already in use, the Compose file pins them. Use dynamic host ports, for example `"8000"` instead of `"8000:8000"` or a port from an environment variable copied with `copy`, and leave out fixed `container_name` values.

## Source containers stay paused

With [`volumes.pause_source`](configuration.md#volumespause_source), `wt create` and `wt reset` pause the source containers that use the copied volumes, and unpause them when the copy has ended, also after a failure or Ctrl+C. If `wt` is killed before that, for example with `kill -9` or by closing its terminal, the containers stay paused and their services do not respond. Find and unpause them:

```sh
docker ps --filter status=paused
docker unpause <container>...
```

## An interrupted removal

When `wt rm` is interrupted or fails, `wt ls` shows the worktree as `removing`. Run `wt rm <name>` again to finish the removal. It also finishes a worktree whose `.git` file is already gone. A directory named `.<directory>.wt-removed` next to the worktrees is the moved-aside directory of an interrupted removal. `wt rm` deletes it when it runs again.

`wt rm` refuses to delete a directory at the worktree's path that Git does not list as a worktree, and a worktree locked with `git worktree lock`. Move the directory out of the way or run `git worktree unlock <path>`, then retry.

## Reusing the branch of a removed worktree

`wt rm` keeps the branch. Create a new worktree on it with:

```sh
wt create <name> --branch <branch>
```
