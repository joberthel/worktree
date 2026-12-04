# wt for VS Code

Shows the environments of [wt](https://github.com/joberthel/worktree) in the Source Control view: each worktree with the state of its Docker Compose project, its branch, and its URL.

## Features

- A **Worktrees** view in the Source Control side bar. It lists the worktrees that wt manages; worktrees made with plain `git worktree add` do not appear. You can drag the view to another side bar or the panel.
- One entry per environment. Its icon shows the state: running, stopped, finished, being set up, or failed. Next to the name you see the branch when it differs from the worktree name, and the OrbStack URL. The environment of the worktree this window has open is marked "this window".
- Hover over an environment to see its branch, state, path, Compose project, and URL.
- The view refreshes when wt changes an environment, when the window gets the focus, and when you run **wt: Refresh Worktrees**.
- A workspace with several repositories shows the environments grouped by repository.

## Requirements

- wt 1.4.0 or newer. See [Install](https://github.com/joberthel/worktree#install).
- A trusted workspace. wt runs Git, Docker, and the hooks of the repository's `.wt.yml`, so the extension stays off in Restricted Mode.

In a remote window, such as SSH, WSL, or a Dev Container, the extension runs on the remote machine. Install wt there.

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

When the view shows an error or stays empty, open the Output panel and choose **wt**. To also see every command the extension runs, run **Developer: Set Log Level…**, choose **wt**, and pick **Debug**.
