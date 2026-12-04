# wt for VS Code

Shows the environments of [wt](https://github.com/joberthel/worktree) in the Source Control view: each worktree with the state of its Docker Compose project, its branch, and its URL, and below it the services, URLs, and volumes of the environment. Start, stop, and restart environments, and open their worktrees, from the view, the status bar, and the Command Palette.

## Features

- A **Worktrees** view in the Source Control side bar. It lists the worktrees that wt manages; worktrees made with plain `git worktree add` do not appear. You can drag the view to another side bar or the panel.
- One entry per environment. Its icon shows the state: running, stopped, finished, being set up, or failed. Next to the name you see the branch when it differs from the worktree name, and the OrbStack URL. The environment of the worktree this window has open is marked "this window".
- Expand an environment to see its Docker Compose services. The environment of this window starts expanded. A service's icon shows its state and health check, and next to its name you see its published ports, such as `localhost:55001`. When a service has several containers, each one is listed, such as `worker-1` and `worker-2`. An environment that is being created, reset, or removed has nothing to expand until wt has finished.
- Below a service are its OrbStack URLs. Click one, or use **Open in Browser**, to open it in the browser, and use **Copy URL** to copy it. **Open URL**, the globe next to a service, opens its first URL.
- **Volumes** lists the volumes wt cloned for the environment, by their name in the Compose file, with the Docker volume next to it. **Copy Volume Name** copies the name of the Docker volume.
- A failed environment shows why its last create or reset failed.
- Hover over an environment to see its branch, state, path, Compose project, URL, and volumes, and the status and ports of each service. Hover over a service to see its container, status, ports, OrbStack hostname, and URLs. Paths and URLs are links, and values have a copy button.
- **Collapse All** in the title bar of the view collapses every entry.
- An environment has buttons for what you do most. A running one has **Open URL** when it has a URL, **Open in New Window**, and **Stop**. A stopped or finished one, or one without containers, has **Open in New Window** and **Start**. For the environment of this window, **Open Terminal in Worktree** takes the place of **Open in New Window**. A failed environment and one that is being set up have none.
- The context menu of an environment opens its worktree in a new window or in this one, in an integrated terminal, or in Finder (File Explorer on Windows, the file manager on Linux), and copies its path. **Open URL** opens the URL of a running environment. **Start**, or **Stop** and **Restart**, follow in the next group.
- **Start**, **Stop**, and **Restart** run `wt start`, `wt stop`, and `wt restart`. A notification shows what wt is doing, and **Cancel** ends wt. Meanwhile, the icon of the environment spins, and its actions wait until wt has finished. When wt fails, a notification shows its message, and **Show Output** opens the **wt** output with everything wt printed.
- The status bar shows the environment of this window: the icon of its state, its name, and the host of its URL when both together are at most 50 characters long. Its tooltip has the branch, state, path, Compose project, and URL, with links and copy buttons, and for a failed environment also why its setup failed. Click it to reveal the environment in the Worktrees view. Without an environment, the status bar shows nothing.
- The view refreshes when wt changes an environment, when the window gets the focus, and when you run **wt: Refresh Worktrees**. While the view is visible, it also refreshes an environment when one of its containers starts, stops, or changes its health.
- A workspace with several repositories shows the environments grouped by repository.

## Requirements

- wt 1.4.0 or newer. See [Install](https://github.com/joberthel/worktree#install).
- A trusted workspace. wt runs Git, Docker, and the hooks of the repository's `.wt.yml`, so the extension stays off in Restricted Mode.
- The `docker` command on the `PATH`, as wt needs it too. The extension runs `docker events` to notice container changes.

In a remote window, such as SSH, WSL, or a Dev Container, the extension runs on the remote machine. Install wt there.

## Commands

The Command Palette offers these commands for the environment of this window, and only when they can act on it, for example **wt: Start** only while it is stopped.

| Command | Description |
| --- | --- |
| **wt: Refresh Worktrees** | Runs `wt ls` again. Always available. |
| **wt: Start** | Runs `wt start`. |
| **wt: Stop** | Runs `wt stop`. |
| **wt: Restart** | Runs `wt restart`. |
| **wt: Open URL** | Opens the URL of the running environment in the browser. |
| **wt: Open Terminal in Worktree** | Opens an integrated terminal in the worktree. |
| **wt: Reveal in Finder** | Shows the worktree in Finder. It is **Reveal in File Explorer** on Windows and **Open Containing Folder** on Linux, and remote windows do not have it. |
| **wt: Copy Path** | Copies the path of the worktree. |

The commands of the rows, such as **Open in New Window**, **Open in Current Window**, and **Copy URL**, are in the Worktrees view.

## Settings

| Setting | Default | Description |
| --- | --- | --- |
| `wt.path` | `wt` | Path of the `wt` executable. Leave it as `wt` to find it on the `PATH`. Only your user settings can change it, not a workspace. |

## Install

The extension is not on the Marketplace yet. Download the `.vsix` file of the latest `vscode-v…` release from [GitHub](https://github.com/joberthel/worktree/releases) and install it:

```sh
code --install-extension wt-0.1.0.vsix
```

## Troubleshooting

When the view shows an error or stays empty, open the Output panel and choose **wt**. To also see every command the extension runs, run **Developer: Set Log Level…**, choose **wt**, and pick **Debug**. The **wt** output always shows the commands that change an environment, such as `wt stop`, with every line of their progress.

When `docker events` cannot run, for example because the Docker daemon is not running, the **wt** output says so once, and the extension keeps trying in the background. Until it runs again, changes made to containers outside wt, such as with `docker compose stop`, show up only when the view refreshes for another reason: when wt changes an environment, when the window gets the focus, or when you run **wt: Refresh Worktrees**. While the Docker daemon is down, `wt ls` fails too, and the view shows its error. Once `docker events` runs again, the view refreshes by itself.
