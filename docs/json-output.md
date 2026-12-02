# JSON output

Every command except `wt docker` and `wt completion` accepts `--format json` (or `--format=json`) and then prints its result as JSON on stdout. Use it from scripts and coding agents instead of parsing the tables.

```sh
wt ls --format json
wt info feature/login --format json | jq -r .path
```

- Progress still goes to stderr.
- Errors are printed to stderr as text, and the exit status is not zero.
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
    "dockerStatus": "running",
    "projectName": "wt-1a2b3c-feature--login",
    "url": "https://feature--login.orb.local"
  }
]
```

| Field | Value |
| --- | --- |
| `name` | The worktree name given to `wt create`. |
| `branch` | The checked-out branch, or `null` for a detached checkout. |
| `path` | Absolute path to the worktree. |
| `status` | The setup state of the environment; see [Status](#status). |
| `dockerStatus` | A summary of its containers; see [Docker status](#docker-status). |
| `projectName` | The Compose project name. |
| `url` | The main [OrbStack URL](#orbstack-domains) of the environment, or `null`. |

## `wt info`

One object for the environment:

```json
{
  "name": "feature/login",
  "branch": "feature/login",
  "path": "/code/worktrees/feature--login",
  "status": "ready",
  "projectName": "wt-1a2b3c-feature--login",
  "error": null,
  "host": null,
  "containers": [
    {
      "name": "wt-1a2b3c-feature--login-app-1",
      "service": "app",
      "state": "running",
      "status": "Up 2 hours (healthy)",
      "hostname": "app.wt-1a2b3c-feature--login.orb.local",
      "urls": ["https://feature--login.orb.local"]
    }
  ],
  "volumes": {
    "db-data": "wt-1a2b3c-feature--login-0f8e2c1a-5b7d-4c3e-9a61-2d4f8b6e1c90"
  }
}
```

| Field | Value |
| --- | --- |
| `name`, `branch`, `path`, `status`, `projectName` | As for `wt ls`. |
| `error` | The error of the last failed create or reset, or `null`. |
| `host` | For a [nested repository](nested-repositories.md), the host worktree as `{ "name", "path" }`. Otherwise `null`. |
| `containers` | The project's containers: the container `name`, the Compose `service`, the Docker `state` (such as `running` or `exited`), the human-readable Docker `status` (such as `Up 2 hours (healthy)`), and the [OrbStack](#orbstack-domains) `hostname` (`null` without OrbStack) and `urls` (empty without OrbStack). |
| `volumes` | The cloned volumes, from the volume name in the Compose file to the Docker volume of this environment. |

## OrbStack domains

When Docker runs on [OrbStack](https://orbstack.dev), `wt` reports the domains OrbStack gives the containers:

- `hostname` is OrbStack's automatic domain, `<service>.<project>.orb.local`. For a service with several containers it is `<container>.orb.local`.
- `urls` are the custom domains from the container's `dev.orbstack.domains` label, with `https://` or `http://` as set by `orbctl config get network.https`. Wildcard domains are left out.
- `url` in `wt ls` is the custom domain closest to the root, such as `shop.orb.local` before `admin.shop.orb.local`. Among domains of equal depth, the one listed first in its label wins.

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

## Docker status

| `dockerStatus` | Meaning |
| --- | --- |
| `running` | At least one container runs, and none has exited successfully. |
| `running (N exited)` | At least one container runs, and `N` containers have exited with status 0, such as one-off setup services. |
| `finished` | Every container has exited with status 0. |
| `stopped` | No container runs, and not every container has exited with status 0. |
| `missing` | The project has no containers. |

To test for running services, check whether `dockerStatus` starts with `running`.

## Commands that change an environment

`wt create`, `start`, `stop`, `restart`, `reset`, and `rm` print one object:

```json
{ "name": "feature/login", "action": "create", "completed": true, "path": "/code/worktrees/feature--login", "projectName": "wt-1a2b3c-feature--login" }
```

- `action` is the command name.
- Only `create` includes `path` and `projectName`.
- A declined `reset` or `rm` prints `"completed": false` and exits with status 0. Without a terminal, `reset` and `rm` need `--force`.
