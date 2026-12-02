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

## Commands fail with "Worktree operations are locked"

`wt` locks the repository's state while it changes an environment. If the process is killed before it can release the lock, the next command that changes an environment fails with this error. It names the lock file and the PID of its owner. Check that this process has exited, then delete the lock file.

## Containers conflict with the source project

If a worktree's services fail to start because a port or container name is already in use, the Compose file pins them. Use dynamic host ports, for example `"8000"` instead of `"8000:8000"` or a port from an environment variable copied with `copy`, and leave out fixed `container_name` values.

## Reusing the branch of a removed worktree

`wt rm` keeps the branch. Create a new worktree on it with:

```sh
wt create <name> --branch <branch>
```
