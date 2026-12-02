# Commands

Run `wt --help` or `wt <command> --help` for a short overview. This page explains the behavior behind the commands.

## Names and directories

By default, the worktree name is also the name of the new Git branch. A slash-separated name such as `feature/login` keeps that exact branch name. Its directory is flat, `feature--login`, under the configured [worktree directory](configuration.md#worktreesdirectory).

Commands with an optional `[name]` (`info`, `start`, `stop`, `restart`, `docker`, `reset`) default to the managed worktree that contains the current directory. `wt rm` always needs a name.

## Choosing the branch

`wt create <name>` creates a new branch from `HEAD`. To branch off another ref, pass `--from`:

```sh
wt create feature/login --from main
```

To check out an existing branch, give the worktree its own name and pass `--branch`:

```sh
wt create login-review --branch feature/login
```

`--branch` and `--from` cannot be used together.

`--branch` accepts a local branch or a remote one:

- A remote branch such as `origin/feature/login` is checked out as a new local branch `feature/login` that tracks it. If that local branch already exists, it is used as it is.
- A bare name that is not a local branch is looked up on your remotes and used when exactly one remote has it.
- A remote branch that has not been fetched yet is fetched automatically. This also works in clones that only track some branches, for example after `git clone --single-branch`: the branch is added to the remote's fetch configuration.
- A shallow clone keeps its existing shallow boundaries when `wt` fetches another branch. Fetching a new branch can bring in more history for that branch.

To reuse the branch of a removed worktree, run `wt create <name> --branch <branch>`.

## Filtering the list

`wt ls --filter <key>=<value>` shows only the matching worktrees, in text and JSON output:

```sh
wt ls --filter state=running
wt ls --filter name=login --filter state=stopped
wt ls --filter state=stopped --filter state=missing
```

| Key | Matches |
| --- | --- |
| `name` | Worktrees whose name contains the value. |
| `branch` | Worktrees whose branch contains the value. A detached checkout never matches. |
| `state` | Worktrees whose `STATE` column shows the value: `running`, `stopped`, `finished` or `missing`, or a setup state such as `creating` or `failed`. `running` also matches `running (N exited)`. |

As with `docker ps --filter`, a worktree must match every key, and any of the values given for the same key. Matching is case-sensitive.

## Working directory

`-w <dir>` or `--working-dir <dir>` runs a command as if `wt` was started in `<dir>`. Use it for a repository in a subdirectory or from scripts. It can go before or after the command, but not after `--`:

```sh
wt -w apps/shop create feature/login
wt ls --working-dir apps/shop
wt docker -w apps/shop feature/login -- logs -f app
```

## Running Compose commands

`wt docker` passes everything after `--` to `docker compose` for the worktree's project, with the worktree's Compose files and cloned volumes:

```sh
wt docker feature/login -- ps
wt docker feature/login -- logs -f app

# from inside the feature/login worktree
wt docker -- exec app sh
```

## Confirmations

`wt reset` and `wt rm` ask before destructive changes. The prompt lists the directory, Compose project, paths, and volumes that are affected. For a [nested repository](nested-repositories.md) it also shows how many files in the nested worktree have uncommitted changes.

Cancel is preselected. Use the arrow keys or `y` to select an action, then press Enter. Esc or `n` cancels. When stdout is redirected, type `yes` at the prompt on stderr to proceed.

Pass `--force` to skip the confirmation:

```sh
wt reset feature/login --force
wt rm feature/login --force
```

Without a terminal, `reset` and `rm` need `--force`.

To see what a command would change without changing anything, pass `--dry-run`. It prints the confirmation, without the question, and also works without a terminal, so a script or coding agent can show it to you before it runs the command with `--force`:

```sh
wt rm feature/login --dry-run
```

`--dry-run` and `--force` cannot be used together.

## Progress

Long-running commands show the current step and the completed steps, including when each configured hook starts and finishes. The progress view identifies hooks such as `worktree.before_create` and `source.after_create` by their executable path or as an inline script. Progress goes to stderr, so stdout stays free for the result.

Set `NO_COLOR` to turn off colored output.

## Shell completion

Tab completes commands, options, worktree names (shown with their branch in zsh), branches after `--branch` and `--from`, and directories after `-w`. Load it from your shell's startup file:

```sh
# ~/.zshrc, after compinit
source <(wt completion zsh)

# ~/.bashrc
eval "$(wt completion bash)"
```

In zsh you can instead save the script as `_wt` in a directory on your `fpath`. In bash, use `eval` as shown: the bash 3.2 that ships with macOS cannot `source` a process substitution.

Worktree names are read from `wt`'s state files. Only `wt start`, `wt stop` and `wt restart` also ask Docker, to offer just the worktrees that are stopped or running. If Docker does not answer within 1.5 seconds, they offer every worktree.
