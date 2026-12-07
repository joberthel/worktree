# Commands

Run `wt --help` or `wt <command> --help` for a short overview. This page explains the behavior behind the commands.

## Names and directories

By default, the worktree name is also the name of the new Git branch. A slash-separated name such as `feature/login` keeps that exact branch name. Its directory is flat, `feature--login`, under the configured [worktree directory](configuration.md#worktreesdirectory).

Commands with an optional `[name]` (`info`, `path`, `cd`, `start`, `stop`, `restart`, `docker`, `reset`) default to the managed worktree that contains the current directory. `wt info --main` shows the [main checkout](#the-main-checkout) instead. `wt rm` always needs a name, and `wt unlock` a name or `--repository`.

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

## Changing to a worktree

`wt path [name]` prints the absolute path of a worktree, whatever its status, and nothing else. It reads only `wt`'s state files and asks Git where the repository is. It never asks Docker, so it stays fast. With `--format json` it prints `{ "name": "feature/login", "path": "/code/worktrees/feature--login" }`.

```sh
cd "$(wt path feature/login)"
```

`wt cd [name]` changes to that directory. A program cannot change the directory of the shell that started it, so `wt cd` is a shell function, printed by `wt shell-init`. Load it from your shell's startup file:

```sh
# ~/.zshrc
eval "$(wt shell-init zsh)"

# ~/.bashrc
eval "$(wt shell-init bash)"
```

The function defines `wt` in your shell:

- `wt cd [name]` runs `wt path [name]` and changes to the printed directory. When `wt path` fails, for example for an unknown name, the error is shown, the directory stays the same, and the exit status is that of `wt path`. `-w <dir>` works before or after `cd`, and `wt cd --help` shows its help.
- Every other command goes to the `wt` program unchanged, with its exit status.

`wt shell-init` is separate from `wt completion` because completion scripts are often installed as files, which the shell only loads when it completes a command. Load both if you want both; completion works through the function. Without the function, `wt cd` fails with a usage error that explains how to load it.

`wt create` does not change the directory. Run `wt create feature/login && wt cd feature/login`.

## Running Compose commands

`wt docker` passes everything after `--` to `docker compose` for the worktree's project, with the worktree's Compose files and cloned volumes:

```sh
wt docker feature/login -- ps
wt docker feature/login -- logs -f app

# from inside the feature/login worktree
wt docker -- exec app sh
```

## The main checkout

`wt` does not manage the main checkout. `wt create` copies the volumes of the Compose project of the checkout it runs in, so when it runs in the main checkout, it copies those of the project that runs there. `wt info --main` shows that checkout, its branch, and the services, OrbStack domains and published ports of its project, from any worktree of the repository:

```sh
wt info --main
wt info --main --format json
```

The project is found like `wt create` finds its source: by the containers, running or stopped, whose Compose project directory is the main checkout. Without such containers there is no project yet. For a [nested repository](nested-repositories.md), the project is the one of the host checkout that `host.path` names, so it runs in that directory instead. If containers of several projects have the directory as their project directory, `wt info --main` reports no project and names them in [`error`](json-output.md#wt-info---main), while `wt create` fails with `no_compose_project`.

`wt` has no command to start, stop or restart this project. Use `docker compose` in `projectDirectory`, the directory that `wt info --main --format json` reports:

- Start an existing project with the project name and the Compose files it was created with, `projectName` and `configFiles`, so that Compose starts the same project and not a second one: `docker compose -p <projectName> -f <file> -f <file> up -d`.
- Without a project yet (`projectName` is `null`), start it with `docker compose up -d`.
- Stop or restart it with `docker compose -p <projectName> stop` or `restart`.

## Confirmations

`wt reset` and `wt rm` ask before destructive changes. The prompt lists the directory, Compose project, paths, and volumes that are affected. For a [nested repository](nested-repositories.md) it also shows how many files in the nested worktree have uncommitted changes. `wt unlock` asks before it removes a lock and shows the lock file and its owner.

Cancel is preselected. Use the arrow keys or `y` to select an action, then press Enter. Esc or `n` cancels. When stdout is redirected, type `yes` at the prompt on stderr to proceed.

Pass `--force` to skip the confirmation:

```sh
wt reset feature/login --force
wt rm feature/login --force
```

Without a terminal, `reset`, `rm` and `unlock` need `--force`.

To see what a command would change without changing anything, pass `--dry-run`. It prints the confirmation, without the question, and also works without a terminal, so a script or coding agent can show it to you before it runs the command with `--force`:

```sh
wt rm feature/login --dry-run
```

`--dry-run` and `--force` cannot be used together.

## Locks

A command that changes a worktree locks it, so a second command on the same worktree fails with "Worktree … is busy" instead of getting in the way. When a killed command left its lock behind, the next command takes the lock over if it can tell that the killed command no longer runs, and says so. `wt unlock <name>` removes a lock that `wt` cannot check, such as one taken by an older `wt` version, and `wt unlock --repository` the repository lock. It refuses while the command that holds the lock still runs. See [Troubleshooting](troubleshooting.md#removing-a-stale-lock).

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

Worktree names, for example after `wt info`, `wt path` or `wt cd`, are read from `wt`'s state files. Only `wt start`, `wt stop` and `wt restart` also ask Docker, to offer just the worktrees that are stopped or running. If Docker does not answer within 1.5 seconds, they offer every worktree.
