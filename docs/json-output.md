# JSON output

Every command except `wt docker`, `wt cd`, `wt completion` and `wt shell-init` accepts `--format json` (or `--format=json`) and then prints its result as JSON on stdout. Use it from scripts and coding agents instead of parsing the tables.

```sh
wt ls --format json
wt info feature/login --format json | jq -r '.containers[].ports[].address'
```

To get JSON without passing `--format` each time, set the environment variable `WT_FORMAT=json`. A `--format` option takes precedence over it.

- Progress still goes to stderr.
- A failure prints an [error object](#errors) on stdout, its message as text on stderr, and exits with a status other than zero.
- Values that are absent, such as the branch of a detached checkout, are `null`.

The fields on this page are part of the public interface and only change in a new major version. New fields can be added in any release, so ignore fields you do not know.

## `wt ls`

An array with one object per environment, sorted by name. With [`--filter`](commands.md#filtering-the-list), only the matching environments:

```json
[
  {
    "name": "feature/login",
    "branch": "feature/login",
    "path": "/code/worktrees/feature--login",
    "status": "ready",
    "step": null,
    "startedAt": null,
    "dockerStatus": "running",
    "projectName": "wt-1a2b3c-feature--login",
    "url": "https://feature--login.orb.local",
    "host": null,
    "nested": null
  }
]
```

| Field | Value |
| --- | --- |
| `name` | The worktree name given to `wt create`. |
| `branch` | The checked-out branch, or `null` for a detached checkout. |
| `path` | Absolute path to the worktree. |
| `status` | The setup state of the environment; see [Status](#status). |
| `step` | While a create, reset or remove runs, its current step, the same text as its progress line, such as `Cloning named Docker volumes (source containers paused)`. Otherwise `null`. See [Running operations](#running-operations). |
| `startedAt` | While a create, reset or remove runs, when it started, as an ISO 8601 time in UTC such as `2026-12-04T10:15:30.123Z`. Otherwise `null`. |
| `dockerStatus` | A summary of its containers; see [Docker status](#docker-status). |
| `projectName` | The Compose project name. |
| `url` | The main [OrbStack URL](#orbstack-domains) of the environment, or `null`. |
| `host` | For a worktree of a [nested repository](nested-repositories.md), its host environment; see [Linked worktrees](#linked-worktrees). Otherwise `null`. |
| `nested` | For an environment of a host repository that runs a worktree of a [nested repository](nested-repositories.md), that worktree; see [Linked worktrees](#linked-worktrees). Otherwise `null`. |

## `wt info`

One object for the environment:

```json
{
  "name": "feature/login",
  "branch": "feature/login",
  "path": "/code/worktrees/feature--login",
  "status": "ready",
  "step": null,
  "startedAt": null,
  "projectName": "wt-1a2b3c-feature--login",
  "error": null,
  "host": null,
  "nested": null,
  "containers": [
    {
      "name": "wt-1a2b3c-feature--login-app-1",
      "service": "app",
      "number": 1,
      "oneOff": false,
      "state": "running",
      "status": "Up 2 hours (healthy)",
      "hostname": "app.wt-1a2b3c-feature--login.orb.local",
      "urls": ["https://feature--login.orb.local"],
      "ports": [
        { "hostIp": "0.0.0.0", "hostPort": 55001, "containerPort": 80, "protocol": "tcp", "address": "localhost:55001" }
      ]
    }
  ],
  "volumes": {
    "db-data": "wt-1a2b3c-feature--login-0f8e2c1a-5b7d-4c3e-9a61-2d4f8b6e1c90"
  }
}
```

| Field | Value |
| --- | --- |
| `name`, `branch`, `path`, `status`, `step`, `startedAt`, `projectName`, `host`, `nested` | As for `wt ls`. |
| `error` | The error of the last failed create or reset, or `null`. |
| `containers` | The project's containers in [Compose file order](#container-order): the container `name`, the Compose `service`, the container `number` within its service, which `docker compose exec --index` and `docker compose logs --index` take (`null` for a one-off container and for a container without the Compose label), whether `docker compose run` created it as a one-off container (`oneOff`), the Docker `state` (such as `running` or `exited`), the human-readable Docker `status` (such as `Up 2 hours (healthy)`), the [OrbStack](#orbstack-domains) `hostname` (`null` without OrbStack) and `urls` (empty without OrbStack), and the [published `ports`](#published-ports). |
| `volumes` | The cloned volumes, from the volume name in the Compose file to the Docker volume of this environment. |

## `wt info --main`

The repository's main checkout and the Compose project that runs in it, which [`wt create`](commands.md#the-main-checkout) copies its volumes from when it runs in the main checkout:

```json
{
  "path": "/code/shop",
  "branch": "main",
  "projectDirectory": "/code/shop",
  "projectName": "shop",
  "configFiles": ["/code/shop/compose.yml", "/code/shop/compose.override.yml"],
  "dockerStatus": "running",
  "error": null,
  "containers": [
    {
      "name": "shop-app-1",
      "service": "app",
      "number": 1,
      "oneOff": false,
      "state": "running",
      "status": "Up 3 days",
      "hostname": "app.shop.orb.local",
      "urls": ["https://shop.orb.local"],
      "ports": [
        { "hostIp": "0.0.0.0", "hostPort": 8000, "containerPort": 80, "protocol": "tcp", "address": "localhost:8000" }
      ]
    }
  ]
}
```

Before the project has any containers, `projectName` is `null`:

```json
{ "path": "/code/shop", "branch": "main", "projectDirectory": "/code/shop", "projectName": null, "configFiles": [], "dockerStatus": "missing", "error": null, "containers": [] }
```

When containers of several projects have `projectDirectory` as their project directory, `wt` cannot tell which one is the main project. The command still succeeds, with `projectName` `null`, `dockerStatus` `unknown`, no `containers`, and the reason in `error`:

```json
{ "path": "/code/shop", "branch": "main", "projectDirectory": "/code/shop", "projectName": null, "configFiles": [], "dockerStatus": "unknown", "error": "Multiple Compose projects have containers in /code/shop: shop, shop-old. Remove the ones you no longer need with docker compose -p <project> down.", "containers": [] }
```

| Field | Value |
| --- | --- |
| `path` | Absolute path to the main checkout. |
| `branch` | Its checked-out branch, or `null` for a detached checkout. |
| `projectDirectory` | The directory the project runs in: the main checkout, or for a [nested repository](nested-repositories.md) the host checkout. |
| `projectName` | The Compose project, or `null` when no container has `projectDirectory` as its project directory, or when containers of several projects do. |
| `configFiles` | The Compose files the project's containers were created from, as Compose recorded them. Empty when `projectName` is `null`. See [starting the main project](commands.md#the-main-checkout). |
| `dockerStatus` | A summary of its containers, as in [`wt ls`](#docker-status). `missing` without a project, `unknown` with several. |
| `error` | Why no project could be picked, or `null`. |
| `containers` | The project's containers, as in [`wt info`](#wt-info). |

## Linked worktrees

A worktree of a [nested repository](nested-repositories.md) runs inside an environment of its host repository. Each side links to the other: the nested repository lists its worktree with `host`, and the host repository lists the host environment with `nested`. In the host repository, that environment is named `<directory>/<name>`, where `<directory>` is the name of the nested checkout's directory in lowercase, with each run of characters other than letters, digits, `_` and `-` replaced by `-` (such as `swagexample` for `SwagExample`), and `<name>` is the worktree name in the nested repository.

From `wt ls --format json` in the nested repository:

```json
{
  "name": "feat/x",
  "host": {
    "name": "demo/feat/x",
    "path": "/code/worktrees/demo--feat--x",
    "repository": "/code/shop",
    "gitCommonDir": "/code/shop/.git"
  },
  "nested": null
}
```

From `wt ls --format json` in the host repository:

```json
{
  "name": "demo/feat/x",
  "host": null,
  "nested": {
    "repository": "/code/shop/custom/plugins/demo",
    "gitCommonDir": "/code/shop/custom/plugins/demo/.git",
    "name": "feat/x",
    "path": "/code/worktrees/demo--feat--x/custom/plugins/demo"
  }
}
```

| Field | Value |
| --- | --- |
| `name` | The worktree name in the other repository. |
| `path` | Absolute path to the other worktree: in `host` the host worktree, `null` when the host environment is missing; in `nested` the nested checkout inside the host worktree. |
| `repository` | Where to run `wt` for the other worktree. In `host`, the host repository's main checkout. In `nested`, a checkout of the nested repository, the one `wt create` ran in. `wt rm <name>` and `wt reset <name>` there change both worktrees; the host repository refuses them. |
| `gitCommonDir` | The other repository's Git directory that all its worktrees share, as an absolute path with symbolic links resolved. |

`nested` stays set while a removal from the nested repository is incomplete. Its `path` may then no longer exist; retry `wt rm <name>` in `repository`. It is `null` when the nested repository no longer has state for the worktree, for example because its Git directory was deleted.

## Container order

`containers` lists the containers in the order their services appear in the Compose files the project runs with:

- The files count in the order they were passed to Compose, so a service that only an override file defines comes after the services of the base file.
- The services of a file that a Compose file pulls in with `include` count where the `include` stands. `wt` does not follow an `include` whose path uses a variable, such as `${DIR}/compose.yml`, or points to a remote file, such as an OCI artifact or a Git repository. The services of those files come last, with the services the files do not name.
- The containers of one service come in the order of their `number`, then the one-off containers of `docker compose run`.
- Services the files do not name come last, in alphabetical order. When `wt` cannot read the Compose files, for example because they were removed or are larger than 1 MiB, all services are in alphabetical order.

`wt` reads the files that Compose recorded on the containers when it created them. The text output of `wt info` lists the services, domains, and ports in the same order.

## Published ports

`ports` lists the container ports that are published on the host, sorted by container port. Ports that are only exposed are left out, and a port published on both IPv4 and IPv6 is listed once.

| Field | Value |
| --- | --- |
| `hostIp` | The host address the port is bound to, such as `0.0.0.0`, `::` or `127.0.0.1`. |
| `hostPort` | The port on the host. With dynamic host ports it changes when the container is recreated. |
| `containerPort` | The port inside the container. |
| `protocol` | `tcp`, `udp` or `sctp`. |
| `address` | Where to reach the port from the host: `localhost:<hostPort>` for a port bound to all addresses, otherwise `<hostIp>:<hostPort>`. |

The text output of `wt info` shows them in a `Ports` section.

## OrbStack domains

When Docker runs on [OrbStack](https://orbstack.dev), `wt` reports the domains OrbStack gives the containers:

- `hostname` is OrbStack's automatic domain, `<service>.<project>.orb.local`. For a service with several containers it is `<container>.orb.local`.
- `urls` are the custom domains from the container's `dev.orbstack.domains` label, with `https://` or `http://` as set by `orbctl config get network.https`. Wildcard domains are left out.
- `url` in `wt ls` is the custom domain closest to the root, such as `shop.orb.local` before `admin.shop.orb.local`. Among domains of equal depth, the one of the service that comes first in the [Compose files](#container-order) wins. Between domains of the same service, or of services the files do not name, the one listed first in its label wins.

The text output shows the same as a `Domains` section in `wt info` and a `URL` column in `wt ls`.

## Status

| `status` | Meaning |
| --- | --- |
| `creating` | `wt create` is running or was interrupted. |
| `ready` | The environment is set up. |
| `resetting` | `wt reset` is running or was interrupted. |
| `removing` | `wt rm` is running or was interrupted. |
| `failed` | The last create or reset failed. `error` in `wt info` has the reason. |

Any status other than `ready` can be fixed with `wt reset` or `wt rm`; see [Troubleshooting](troubleshooting.md).

## Running operations

While `wt create`, `wt reset` or `wt rm` runs, the environment has the status `creating`, `resetting` or `removing`, and `step` and `startedAt` describe the operation:

- `step` is the step that started last, the same text as the progress line of the command. It is `null` until the first step after the status was set has started. The text of a step is meant to be shown, not matched: it can change in any release.
- `startedAt` is when `wt` set the status. A new operation on the same environment, such as a reset after a failed create, gets a new `startedAt`, so you can tell two runs apart.
- Both are `null` again once the status is `ready` or `failed`. A removed environment disappears from the list.
- If `wt` is killed during an operation, the status, `step` and `startedAt` of that moment stay until the next `wt reset` or `wt rm`.

For a [nested repository](nested-repositories.md), the fields come from the attached worktree while its own status is not `ready`, and from its host environment otherwise.

## Docker status

| `dockerStatus` | Meaning |
| --- | --- |
| `running` | At least one container runs, and none has exited successfully. |
| `running (N exited)` | At least one container runs, and `N` containers have exited with status 0, such as one-off setup services. |
| `finished` | Every container has exited with status 0. |
| `stopped` | No container runs, and not every container has exited with status 0. |
| `missing` | The project has no containers. |

To test for running services, check whether `dockerStatus` starts with `running`.

## `wt path`

The worktree's `name` and its absolute `path`, as in [`wt info`](#wt-info). `wt path` reads only the state files and never asks Docker, so use it when you only need the directory:

```json
{ "name": "feature/login", "path": "/code/worktrees/feature--login" }
```

## Commands that change an environment

`wt create`, `start`, `stop`, `restart`, `reset`, and `rm` print one object with the environment's `name`, the `action` (the command name), and whether it `completed`. `wt rm` prints only these three fields:

```json
{ "name": "feature/login", "action": "rm", "completed": true }
```

The other commands add the fields of [`wt info`](#wt-info) as they are after the change, so you can read the new ports and URLs without another command:

```json
{ "name": "feature/login", "action": "create", "completed": true, "branch": "feature/login", "path": "/code/worktrees/feature--login", "status": "ready", "projectName": "wt-1a2b3c-feature--login", "error": null, "host": null, "nested": null, "containers": [], "volumes": {} }
```

If the environment cannot be inspected after the change, for example because Docker stopped answering, only `name`, `action` and `completed` are printed, and for `create` also `path` and `projectName`.

A declined `reset` or `rm` prints `"completed": false` and exits with status 0. Without a terminal, `reset` and `rm` need `--force`.

### Dry run

`wt rm --dry-run` and `wt reset --dry-run` change nothing and print what the confirmation would show. They work without a terminal:

```json
{
  "name": "feature/login",
  "action": "rm",
  "completed": false,
  "dryRun": true,
  "plan": {
    "title": "Remove worktree feature/login?",
    "details": [
      { "label": "Directory", "value": "/code/worktrees/feature--login" },
      { "label": "Compose project", "value": "wt-1a2b3c-feature--login" },
      { "label": "Volumes", "value": "wt-1a2b3c-feature--login-0f8e2c1a-5b7d-4c3e-9a61-2d4f8b6e1c90" }
    ],
    "note": "Uncommitted changes in the worktree and all data in its volumes will be lost. The branch feature/login is kept."
  }
}
```

The `details` labels are meant to be read, not matched: they can change in any release.

### Progress as JSON

Without a terminal, a command writes the label of each step on stderr as it starts, followed by what hooks and Docker Compose print during that step. To tell the steps from that output, set `WT_PROGRESS=json`. stderr then gets one JSON object per line for each event:

```text
{"label":"Running worktree.after_create hook (inline script)","status":"started"}
{"label":"Running worktree.after_create hook (inline script)","status":"log","text":"Installing dependencies\n","stream":"stdout"}
{"label":"Running worktree.after_create hook (inline script)","status":"completed"}
```

- `status` is `started`, `completed`, `failed`, or `log`.
- A `log` event carries a chunk of output in `text`, which need not end at a line break, and the `stream` it was printed on: `stdout` or `stderr`.
- Like the labels of `details`, a `label` is meant to be shown, not matched.
- An error message, and any other text, stays plain text on its own line.

## `wt unlock`

`wt unlock` prints the worktree `name`, the `action`, and whether it `completed`. With `--repository`, `name` is `null`:

```json
{ "name": "feature/login", "action": "unlock", "completed": true }
```

A declined `unlock` prints `"completed": false` and exits with status 0. Like `rm` and `reset`, it needs `--force` without a terminal, and `--dry-run` prints its [plan](#dry-run) with the lock files, their owners, and whether those still run. It fails with `not_locked` when there is no lock to remove, and with `locked` while the command that holds a lock still runs.

## Errors

With JSON output, a failure prints one object on stdout. The message is also printed as text on stderr:

```json
{ "error": { "code": "not_found", "message": "No managed worktree named feature/logn. Run wt ls to see the available worktrees." } }
```

React to the `code`. Messages are for people and can change in any release. A usage error exits with status 2, an interrupted command with 130 (SIGINT) or 143 (SIGTERM), and every other failure with 1.

| `code` | Meaning |
| --- | --- |
| `usage` | The command line is invalid. Run `wt <command> --help`. |
| `invalid_name` | The name given to `wt create` is not allowed. |
| `not_found` | No managed worktree has that name. Run `wt ls`. |
| `not_in_worktree` | No name was given and the current directory is not inside a managed worktree. |
| `already_exists` | The worktree, its directory, or its Compose project exists already. |
| `branch_exists` | `wt create <name>` would create a branch that exists already. Pass `--branch <name>` to check it out. |
| `branch_not_found` | The branch given to `--branch` exists neither locally nor on a remote. |
| `branch_ambiguous` | The branch given to `--branch` exists on several remotes. Pass `<remote>/<branch>`. |
| `not_ready` | The environment is not `ready`. Run `wt reset` or `wt rm`. |
| `setup_failed` | `wt create` made the worktree, but its setup failed. Run `wt reset` to retry or `wt rm` to discard it. |
| `confirmation_required` | `wt rm`, `wt reset` or `wt unlock` ran without a terminal and without `--force`. |
| `inside_worktree` | The current directory is inside the worktree that would be removed. |
| `locked` | Another `wt` command is changing the same worktree or its source, or holds the repository lock for longer than a minute. Retry when it has finished. When `wt` cannot check whether that command still runs, the message suggests [`wt unlock`](troubleshooting.md#removing-a-stale-lock). |
| `not_locked` | `wt unlock` found no lock to remove. |
| `changed` | The environment or its lock changed while the command waited. Retry it. |
| `no_compose_project` | No single Compose project belongs to the source checkout. Start it with `docker compose up -d` from the checkout root. `wt info --main` does not fail for this: it reports a missing project as `"projectName": null`, and several projects in [`error`](#wt-info---main). |
| `invalid_config` | `.wt.yml` is missing, is not valid YAML, or has invalid settings. |
| `not_a_repository` | The directory is not inside a Git checkout. |
| `command_failed` | Git or Docker exited with an error. The message has its output. |
| `interrupted` | The command was interrupted. |
| `error` | Any other failure. |

New codes can be added in any release, so treat a code you do not know like `error`.

## Help

`wt --help --format json` describes every command, and `wt <command> --help --format json` or `wt help <command> --format json` describes one:

```json
{
  "name": "rm",
  "usage": "wt rm <name> [--force | --dry-run]",
  "summary": "Remove an environment and keep its branch",
  "options": [
    { "name": "--force", "alias": null, "value": null, "description": "Skip the confirmation", "repeatable": false },
    { "name": "--dry-run", "alias": null, "value": null, "description": "Show what would change, without changing anything", "repeatable": false },
    { "name": "--working-dir", "alias": "-w", "value": "<dir>", "description": "Run as if wt was started in <dir>", "repeatable": false },
    { "name": "--format", "alias": null, "value": "<text|json>", "description": "Output format (default: text, or WT_FORMAT)", "repeatable": false }
  ],
  "formats": ["text", "json"]
}
```

`options` includes the shared `--working-dir` and `--format` options of the command. `formats` lists the output formats the command supports. `wt --version --format json` prints `{ "version": "1.2.3" }`.
