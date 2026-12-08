---
name: wt
description: Use the wt CLI to give a task its own Git worktree with an isolated Docker Compose environment and its own copy of the database volumes. Use it when a repository is set up for wt (it has a .wt.yml, or `wt ls` lists worktrees), when the user mentions wt or worktree environments, or when work on another branch needs its own containers and data, for example to run migrations or tests without touching the main checkout. Covers creating, inspecting, reaching (ports and URLs), running Compose commands in, resetting, and removing these environments, nested repositories that run inside a host checkout (such as Shopware plugins), and writing or changing a repository's .wt.yml.
---

# wt: isolated worktree environments

`wt` pairs a Git worktree with its own Docker Compose project and clones the named volumes of the running source project. Changes to code, containers and data in one worktree leave the others alone.

## Ground rules

- Always pass `--format json` (or set `WT_FORMAT=json`) and read stdout. Progress and messages go to stderr.
- `wt rm` and `wt reset` destroy data. Never pass `--force` until the user has agreed. First run the command with `--dry-run`, show the user its `plan`, and ask.
- Only remove or reset worktrees you created in this task, unless the user names one.
- Manage environments only with `wt`. Do not run `git worktree remove`, `docker compose down -v`, or `docker volume rm` on them, and do not edit the state in `.git/wt`.
- `wt create` and `wt reset` copy volumes and run setup hooks, which can take minutes. Give them a long timeout and do not run two `wt` commands on the same repository at once. If `.wt.yml` sets `volumes.pause_source`, the source services do not respond while the volumes are copied.

## Workflow

1. See what exists:

   ```sh
   wt ls --format json
   ```

   Each entry has `name`, `branch`, `path`, `status` (`ready` when usable), `dockerStatus` (starts with `running` when services run) and `url` (OrbStack only, else `null`).

2. Create an environment for the task. The name becomes the branch name; `feature/login` lives in the directory `feature--login`:

   ```sh
   wt create feature/login --format json                       # new branch from HEAD
   wt create feature/login --from main --format json           # new branch from another ref
   wt create login-review --branch origin/feature/login --format json   # existing branch
   ```

   `wt create` copies the volumes of the Compose project of the checkout it runs in (the main checkout when you run it there), so that project must run from the checkout root. `wt info --main --format json` shows the main checkout's project: `projectName` is `null` when it has none yet, and `dockerStatus` tells whether it runs. If `wt create` fails with `no_compose_project`, tell the user that the project must be started in `projectDirectory` first, and ask before you start it: with `docker compose -p <projectName> -f <file>... up -d` using `configFiles` when `projectName` is set, otherwise with `docker compose up -d`.

3. Work in the returned `path`. Edit files there, and run `wt` commands for it by name or from inside it. Use `-w <dir>` to run `wt` as if from another directory.

   To find the directory of an existing worktree, run `wt path <name>`. It prints only the absolute path (`{ "name", "path" }` with `--format json`) and does not ask Docker, so prefer it over reading `path` from `wt info`. Do not use `wt cd`: it needs a shell function that agent shells usually do not load.

4. Reach the services. `wt create`, `start`, `restart` and `info` return `containers`, each with:
   - `ports`: `[{ hostPort, containerPort, protocol, address }]`. Use `address` (such as `localhost:55001`) to connect from the host.
   - `urls` and `hostname`: OrbStack domains, when Docker runs on OrbStack.

   Host ports are dynamic and change when containers are recreated, so read them again after `start`, `restart` or `reset`:

   ```sh
   wt info feature/login --format json
   ```

5. Run Compose commands in the environment. Everything after `--` goes to `docker compose` with the right project and files. Pass `-T` to `exec` because there is no terminal:

   ```sh
   wt docker feature/login -- exec -T app bin/console cache:clear
   wt docker feature/login -- logs --tail 100 app
   wt docker feature/login -- ps
   ```

   `wt docker` prints the Compose output as it is and exits with its status. It has no JSON output.

6. Start, stop or restart services: `wt start|stop|restart [name] --format json`.

7. Refresh files and volumes from the source checkout, after the user agreed. Reset replaces the worktree's volumes and the paths listed under `copy` in `.wt.yml` (such as `.env`), so local edits to them are lost, and it runs the setup hooks again:

   ```sh
   wt reset feature/login --dry-run --format json   # show the plan to the user
   wt reset feature/login --force --format json     # only after the user agreed
   ```

8. Remove the environment when the user is done with it. The branch is kept. Run it from outside the worktree, for example from the main checkout:

   ```sh
   wt rm feature/login --dry-run --format json   # show the plan to the user
   wt rm feature/login --force --format json     # only after the user agreed
   ```

## Nested repositories

Some repositories only run inside another checkout, such as a Shopware plugin under `custom/plugins/`. Their `.wt.yml` sets `host`, and they have no Docker environment of their own. `wt create` in such a repository creates a detached worktree of the host repository with the host's environment, and adds the nested worktree on the new branch at the same relative path inside it. For the agent this means:

- Run every `wt` command from the nested repository, never from the host checkout. The host lists the host worktree as detached and refuses `wt rm` and `wt reset` for it. In the host repository, `wt ls` and `wt info` with `--format json` give such a worktree as `nested: { repository, gitCommonDir, name, path }`; run `wt` in `repository` with `name`.
- The returned `path` is the nested worktree inside the host worktree, such as `…/worktrees/swagexample--feature--checkout/custom/plugins/SwagExample`. Work there. `wt ls` and `wt info` return the host environment as `host: { name, path, repository, gitCommonDir }`; for other repositories `host` is `null`.
- `ls`, `info`, `start`, `stop`, `restart` and `docker` act on the host environment, so `wt docker <name> -- exec -T <service> …` reaches the host's containers.
- `no_compose_project` refers to the host: its Compose project must run from the host checkout root, so `docker compose up -d` belongs there.
- `wt rm` removes the nested worktree, then the host worktree with its containers and volumes. The nested branch is kept. Run it from outside the host worktree, for example from the nested repository's main checkout. The plan lists uncommitted changes in the nested worktree; point them out to the user.
- `wt reset` refreshes the host environment and the nested `copy` paths, and runs the worktree hooks of both repositories again, but not their source hooks.

## Configuring a repository

`wt` works without a `.wt.yml`. Write or change one only when the user asks, for example to copy `.env` files into new worktrees or to run setup commands after the containers start. Read [references/configuration.md](references/configuration.md) first; it covers the keys, hooks, nested repositories and what the Compose file needs.

## Errors

A failure prints `{ "error": { "code", "message" } }` on stdout and exits with a status other than zero (2 for usage errors). React to `code`:

| `code` | What to do |
| --- | --- |
| `usage` | Fix the command line; see `wt <command> --help --format json`. |
| `not_found` | Check the name with `wt ls --format json`. |
| `not_in_worktree` | Pass the worktree name, or run from inside the worktree. |
| `already_exists` | Use the existing worktree, or pick another name. |
| `branch_exists` | Check out the branch with `--branch <name>` and a different worktree name, or pick another name. |
| `branch_not_found`, `branch_ambiguous` | Check the branch name; for several remotes pass `<remote>/<branch>`. |
| `not_ready`, `setup_failed` | Read `error` in `wt info`. Ask the user whether to `wt reset` (retry setup) or `wt rm` (discard). |
| `confirmation_required` | Run with `--dry-run`, show the plan, and add `--force` only after the user agreed. |
| `inside_worktree` | Run the command from another directory, such as the main checkout. |
| `locked` | Another `wt` command is changing this worktree or its source. Wait and retry. `wt` takes over a lock whose command has exited on this machine by itself. If the message suggests `wt unlock`, `wt` cannot check whether that command still runs: ask the user, run `wt unlock <name> --dry-run --format json` (`--repository` for the repository lock; from the nested repository for nested worktrees), show the plan, and add `--force` only after the user agreed. Never delete lock files yourself. |
| `not_locked` | Nothing to unlock; retry the original command. |
| `changed` | Retry the command. |
| `no_compose_project` | The source Compose project is not running from the checkout root; see step 2. |
| `invalid_config` | Show the user the message about `.wt.yml`. Fix the file only if the user asks; see [references/configuration.md](references/configuration.md). |
| `command_failed` | Git or Docker failed; the message has their output. |

Treat any other code like a generic failure and show the user the message.

## Reference

- `wt --help --format json` lists every command and option.
- JSON fields and error codes: https://github.com/joberthel/worktree/blob/main/docs/json-output.md
- Configuration (`.wt.yml`, copied files, hooks, nested repositories): [references/configuration.md](references/configuration.md)
