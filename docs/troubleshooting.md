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

`wt` also takes a short repository lock while it registers a new worktree or adds or removes a Git worktree. A command waits up to a minute for it and fails with "Worktree operations are locked" when it is not released in time.

Both errors name the lock file and its owner: the PID, its start time and the `wt` command. Usually that command is still running, for example a long `wt create`; retry when it has finished. If the process was killed before it could release the lock, the lock stays. Check that the PID no longer runs, then delete the lock file. Worktree locks are in `.git/wt/locks/`.

## Containers conflict with the source project

If a worktree's services fail to start because a port or container name is already in use, the Compose file pins them. Use dynamic host ports, for example `"8000"` instead of `"8000:8000"` or a port from an environment variable copied with `copy`, and leave out fixed `container_name` values.

## Source containers stay paused

With [`volumes.pause_source`](configuration.md#volumespause_source), `wt create` and `wt reset` pause the source containers that use the copied volumes, and unpause them when the copy has ended, also after a failure or Ctrl+C. If `wt` is killed before that, for example with `kill -9` or by closing its terminal, the containers stay paused and their services do not respond. Find and unpause them:

```sh
docker ps --filter status=paused
docker unpause <container>...
```

## Reusing the branch of a removed worktree

`wt rm` keeps the branch. Create a new worktree on it with:

```sh
wt create <name> --branch <branch>
```
