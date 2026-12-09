# <img src="images/icon.png" alt="" width="40" height="40" align="top"> wt for VS Code

Shows the environments of [wt](https://github.com/joberthel/worktree) in the Source Control view: each worktree with the state of its Docker Compose project and its branch, and below it the services, URLs, and volumes of the environment. Create environments, start, stop, and restart them, and open their worktrees, from the view, the status bar and its quick pick, and the Command Palette. Follow their logs, open shells in their services, run Docker Compose commands, show their details, and reset or remove them.

![The Worktrees view in the Source Control side bar. The environment of this window is expanded with its services, the URL of the web service, and its volumes. Below it are a stopped environment, a running one on another branch, and a failed one with the reason and Retry with wt reset.](images/overview.png)

## Highlights

### Every environment at a glance

The **Worktrees** view lists each environment that wt manages, with an icon for its state. Below an environment you see its Docker Compose services with their health and ports, their OrbStack URLs, and the volumes that wt cloned. A failed environment shows why its setup failed and offers a reset. Hover over an environment for its details, with links and copy buttons. See [The Worktrees view](#the-worktrees-view).

<img src="images/hover.png" alt="The hover of an environment with its branch, state, path, Compose project, URL, and volumes, each with a copy button, and the status and ports of each service." width="530">

### Everything you do with an environment

Each row has buttons for what you do most, and its context menu has the rest: open the worktree in a new window, a terminal, or Finder; start, stop, or restart it; follow logs, open a shell in a service, or run a Docker Compose command; show its details; reset or remove it. See [Buttons and context menu](#buttons-and-context-menu).

<img src="images/context-menu.png" alt="The context menu of a running environment with the open actions, Stop and Restart, Show Logs, Open Shell in Service, Run Compose Command, Show Details, Reset, and Remove." width="504">

### Create an environment without a terminal

**Create Environment...** asks for a name and where to start: a new branch from HEAD or from another ref, or an existing branch. See [Create](#create).

<img src="images/create.png" alt="The second step of Create Environment with the choices New branch from HEAD, New branch from another ref, and Check out an existing branch, each with the wt command it runs." width="626">

While wt sets up the environment, a notification shows each step and the output of the hooks of `.wt.yml`, and the row of the new environment spins. Environments created from a terminal or another window get the same notifications. See [Operations started outside this window](#operations-started-outside-this-window).

![The notification "Creating feature/newsletter: Running migrations" with a Cancel button, and the spinning row of the new environment in the Worktrees view.](images/create-progress.png)

### Switch from the status bar

The status bar shows the environment of this window. Click it for its actions and for the other environments to switch to. See [Status bar and quick pick](#status-bar-and-quick-pick).

<img src="images/quick-pick.png" alt="The quick pick of the status bar with the actions of this window's environment, the other environments with their state, and Create Environment." width="626">

### Reset and remove with a preview

**Reset** and **Remove** first show what wt will do, from `wt reset --dry-run` and `wt rm --dry-run`, and ask before they change anything. See [Reset, remove, and unlock](#reset-remove-and-unlock).

![The dialog of Remove with the directory, Compose project, and volumes that are removed, and the warning that uncommitted changes and the data in the volumes are lost while the branch is kept.](images/remove.png)

## Install

The extension is not on the Marketplace yet. Download the `.vsix` file of the latest `vscode-v…` release from [GitHub](https://github.com/joberthel/worktree/releases) and install it:

```sh
code --install-extension wt-<version>.vsix
```

## Requirements

- wt 1.6.0 or newer. See [Install](https://github.com/joberthel/worktree#install).
- A trusted workspace. wt runs Git, Docker, and the hooks of the repository's `.wt.yml`, so the extension stays off in Restricted Mode.
- The `docker` command on the `PATH`, as wt needs it too. The extension runs `docker events` to notice container changes.

In a remote window, such as SSH, WSL, or a Dev Container, the extension runs on the remote machine. Install wt there.

## Features

### The Worktrees view

- A **Worktrees** view in the Source Control side bar. It lists the worktrees that wt manages; worktrees made with plain `git worktree add` do not appear. You can drag the view to another side bar or the panel.
- The first entry of a repository is its main checkout, which wt does not manage, labeled with its branch, and its tooltip calls it "main checkout". The one this window has open is marked "this window". Its icon shows the state of the Docker Compose project that runs there, whose volumes new environments copy, and expanding it shows the services of that project. It starts collapsed, also in the window that has it open. Without a project yet, it shows a warning icon, and **Start** creates the project. When containers of several projects run there, it shows why below it and offers no **Start**. A [nested repository](https://github.com/joberthel/worktree/blob/main/docs/nested-repositories.md) has no such entry, because its project runs in the host checkout, which the host repository shows.
- One entry per environment. Its icon shows the state: running, stopped, finished, being set up, or failed. Next to the name you see the branch when it differs from the worktree name. The environment of the worktree this window has open is marked "this window".
- Expand an environment to see its Docker Compose services. Environments start collapsed, also the one this window has open. A service's icon shows its state and health check, and next to its name you see its published ports, such as `localhost:55001`. When a service has several containers, each one is listed, such as `worker-1` and `worker-2`. An environment that is being created, reset, or removed has nothing to expand until wt has finished, except the link entry of a linked worktree.
- Expand a service to see its OrbStack URLs. Click one, or use **Open in Browser** (the globe next to it), to open it in the browser, and use **Copy URL** to copy it. **Open URL**, the globe next to a service, opens its first URL.
- **Volumes** lists the volumes wt cloned for the environment, by their name in the Compose file, with the Docker volume next to it. **Copy Volume Name** copies the name of the Docker volume.
- A failed environment shows why its last create or reset failed, and below it **Retry with wt reset**, which resets the environment.
- A worktree of a [nested repository](https://github.com/joberthel/worktree/blob/main/docs/nested-repositories.md), such as a plugin, runs inside an environment of its host repository, and both are linked. The host environment says "hosts" and the nested repository's name, such as "hosts SwagExample", and the worktree of the nested repository says "in" and the host repository's name, such as "in shop". The first entry below each one has a blue link icon and the name of the other repository. Click it to select the other worktree in the view, which expands its repository and scrolls to it. When the view does not show the other worktree, because the workspace does not have its repository, a notification says so and offers **Open in New Window** when the worktree's folder exists. The link entry is there while an environment is being set up too.
- **Collapse All** in the title bar of the view collapses every entry.
- The view refreshes when wt changes an environment, when the window gets the focus, and when you run **wt: Refresh Worktrees**. While the view is visible, it also refreshes an environment or a main checkout when one of its containers starts, stops, or changes its health.
- A workspace with several repositories shows the environments grouped by repository. The repositories start collapsed. When the extension reveals an environment, such as a new one or one from a notification, it expands its repository. A workspace with one repository lists its main checkout and environments at the top, without a repository row.

### Hovers

- Hover over an environment to see its branch, state, path, Compose project, URL, and volumes, and the status and ports of each service. For a worktree of a linked pair, **Hosts** or **Hosted by** follows the path, with the other worktree's name, which is a link that selects it in the view, and its repository, and **Linked path** has the path of the other worktree. Hover over the main checkout to see its state, path, and Compose project, or that it has none yet, and the status and ports of each service. Hover over a service to see its container, status, ports, OrbStack hostname, and URLs. Paths and URLs are links, and values have a copy button.

### Buttons and context menu

- An environment has buttons for what you do most. A running one has **Open URL** when it has a URL, **Open in New Window**, **Open in Integrated Terminal**, and **Stop**. A stopped or finished one, or one without containers, has **Open in New Window**, **Open in Integrated Terminal**, **Start**, and **Remove**. The environment of this window has no **Open in New Window**. **Open in Integrated Terminal** opens a terminal of this window in the worktree. A failed environment has **Reset** and **Remove**. One that is being set up has none.
- The main checkout has the buttons and the context menu of an environment, without **Open URL**, **Show Details**, **Reset**, **Remove**, and **Unlock**. Its **Start**, **Stop**, and **Restart** run `docker compose up -d`, `stop`, and `restart` for its project in the directory the project runs in, and its logs, shells, and Compose commands run `docker compose` there too. **Start** and **Run Compose Command...** pass the project directory, the project name, and the Compose files the project was created with, so that Docker Compose uses that project and not a new one. While one of these runs, the main checkout spins.
- The context menu of an environment opens its worktree in a new window or in this one, in an integrated terminal, or in Finder (File Explorer on Windows, the file manager on Linux), and copies its path. **Open URL** opens the URL of a running environment. **Start**, or **Stop** and **Restart**, follow in the next group, and then **Show Logs...**, **Open Shell in Service...**, **Run Compose Command...**, and **Show Details**. The last group has **Reset** and **Remove**, and **Unlock** for an environment that wt shows as being set up.

### Start, stop, and restart

- **Start**, **Stop**, and **Restart** run `wt start`, `wt stop`, and `wt restart`. A notification shows what wt is doing, that is the last line it printed, and **Cancel** ends wt. When the line draws a progress bar, such as one of `docker pull`, the notification leaves the drawing out, because VS Code shows its own bar, and keeps the text with its numbers, such as the percentage, sizes, and speeds. Meanwhile, the icon of the environment spins, and its actions wait until wt has finished. wt changes both worktrees of a linked pair, so both spin and wait while a command of this window runs on one of them, and both refresh afterwards. When wt fails, a notification shows its message with the next step that fits:

  | Error | Buttons |
  | --- | --- |
  | Another wt command holds a lock | **Unlock**, **Show Output** |
  | No single running Compose project belongs to the checkout that wt ran in | **Run docker compose up -d**, which starts the project as **Start** of the main checkout does when wt ran in the main checkout, or else runs `docker compose up -d` in a terminal at the top level of that checkout, and **Show Output** |
  | The environment is not ready | **Reset**, **Remove** |
  | The setup of the environment failed | **Reset**, **Remove**, **Show Details** |
  | The environment or its lock changed while wt waited | **Retry** |
  | Any other error | **Show Output** |

  **Show Output** opens the **wt** output with everything wt printed. The other commands that run wt, such as **Show Logs...** and **Show Details**, offer the same buttons.

### Create

- **Create Environment...**, the plus in the title bar of the view, creates an environment with `wt create`. It asks for the worktree name, which is also the name of the new branch, and checks it against wt's rules and the existing environments. Then it asks where to start:
  - **New branch from HEAD** branches off the commit that the workspace folder has checked out.
  - **New branch from another ref...** asks for a branch, remote branch, or tag, or takes a ref that you type, and runs `wt create <name> --from <ref>`.
  - **Check out an existing branch...** asks for a local or remote branch, or takes a name that you type, and runs `wt create <name> --branch <branch>`. wt looks a typed name up on the remotes and fetches it when needed.

  **Back** returns to the previous step and keeps what you entered. In a workspace with several repositories, it first asks for the repository, starting with the one of the active editor. **Create Environment...** on a repository in the view creates the environment there without asking.

  `wt create` copies the volumes of the Compose project of the checkout it runs in. When that is the main checkout and its project is not running, or has not been created yet, a dialog offers **Start and Create**: it runs `docker compose up -d` for the project first, and creates the environment once the project has started. While **Start** of the main checkout still runs, Create Environment waits for it before it looks at the project.

  A notification shows each step of wt, as for **Start**, and **Cancel** ends wt. While a hook of `.wt.yml` runs, it shows the hook, such as `Running worktree.after_create hook (inline script)`, and leaves out what the hook prints. wt then stops at the next step. When it has made the worktree already, the environment stays as a failed one, and the notification offers **Reset** to set it up again, **Remove** to discard it, and **Show Details**, whose error has what the failed hook printed on stderr. Every line wt prints, including the output of the hooks of `.wt.yml`, goes to the **wt** output in the **Output** panel, with the time of each line. Once the environment is ready, its entry is selected in the view, and a notification offers **Open in New Window** and **Open URL**. When wt fails, the notification offers the next step that fits, as for **Start**, and **Show Output** in any case, because the output has what the hooks printed.

### Operations started outside this window

- An environment that is created, reset, or removed outside this window, such as with `wt create` in a terminal or from another window, gets notifications too, as if this window had started it:
  - The focused window shows a notification such as "Creating feature/checkout, started outside this window." with the current step of wt and a **Show in Sidebar** link that selects the environment in the view. When no window has the focus, the first window that gets it shows the notification.
  - Once the environment is ready, the window that has the focus then, or else the first one that gets it, says so with **Open in New Window** and **Open URL**. When the setup failed, it shows why, with **Reset** and **Remove**. A removal ends with a short notice.
  - Only one window shows each notification. The windows agree on it through small marker files in the extension's global storage, which are deleted after a day. Only windows that have the repository open take part. An operation that a window runs itself, such as **Create Environment...**, is never announced by the others.
  - wt creates, resets, and removes a worktree of a nested repository together with its host environment, and only one window announces the pair. The windows claim the notifications of the host environment under the name of the nested worktree: a window that has only the host repository open runs `wt ls` in the nested repository once to find it. A window that has the nested repository open announces the nested worktree, and one that has only the host repository open announces the host environment, unless another window announces the pair already or runs the operation itself.
  - When wt runs in a terminal of this window, the terminal shows the progress, so this window only shows the result. It recognizes the command through shell integration. Without shell integration, the command counts as one started outside this window.
  - The window that has the worktree of a reset or removal open shows its own notice of it, focused or not. For the worktree of a nested repository, that includes a window that has its host worktree open, and the notice names the host worktree. Once the worktree is removed, the notice offers **Close Window**.
  - A notification that no window has shown yet is dropped 30 minutes after the window last saw progress, that is the start or a new step, or the result. So an environment that a killed wt command left marked as busy is not announced long afterwards.

### Logs, shells, and Compose commands

- **Show Logs...** in the context menu of an environment asks for one of its services, or all of them, and follows their logs in a terminal, starting with the last 200 lines of each container. **Show Logs**, next to a service, follows the logs of that container without asking.
- **Open Shell in Service...** in the context menu of a running environment asks for one of its running services and opens a shell in it: bash when the container has it, otherwise sh. **Open Shell**, next to a running service, opens one in that container. Each shell gets a new terminal, which closes when the shell exits with 0, such as after `exit`.
- Containers that `docker compose run` started, such as `app-run-3f2a1c9d8e7b`, have neither, because Docker Compose cannot reach their logs or open a shell in them.
- **Run Compose Command...** asks for the arguments of a Docker Compose command, such as `ps`, `logs -f app`, or `exec app bin/console cache:clear`, and runs `wt docker <name> -- <arguments>` in a terminal. Quote an argument that contains spaces with single or double quotes, or put a backslash before a space or another character to take it as it is. Nothing else is interpreted, so `$`, `*`, `|`, and `>` go to Docker Compose as they are. A leading `docker compose` is left out, because wt adds it. The next time, the box offers the same arguments again.
- Logs, shells, and Compose commands run wt in a terminal of their own, without a shell in between. When wt has ended, the terminal says how and stays open until you press a key, so that you can read what wt printed. Only a shell that exits with 0 closes its terminal at once. While wt still runs logs or a Compose command, running the same command again shows its terminal. Once wt has ended, the command runs again in a new terminal that takes the place of the old one.

### Reset, remove, and unlock

- **Reset** shows what `wt reset --dry-run` prints in a dialog: the paths that are copied again and the volumes that are recreated. **Reset** in the dialog runs `wt reset --force`.
- **Remove** shows what `wt rm --dry-run` prints in a dialog: the directory, the Compose project, and the volumes that are removed. Uncommitted changes in the worktree and all data in its volumes are lost, and the branch is kept. **Remove** in the dialog runs `wt rm --force`. When this window has the worktree open, the dialog says so. Once the worktree is gone, the window closes its folders when it has others, or else opens the main worktree of the repository. Removing the worktree of a nested repository also removes its host worktree, so the window also leaves the host worktree.
- wt resets and removes a host environment only together with the worktree of the nested repository that it runs, and only from the nested repository. So **Reset** and **Remove** of a host environment run `wt reset` and `wt rm` with the name of the nested worktree in the checkout of the nested repository that created it, or when that is gone, in the main checkout of the nested repository. This works when the workspace does not have the nested repository. The dialog of **Remove** asks "Remove swagexample/feature/x and the SwagExample worktree feature/x?" with what `wt rm --dry-run` prints there: the uncommitted changes, both worktrees, the Compose project, and the volumes. **Remove Both** in the dialog removes both.
- **Unlock** removes a lock that a killed wt command left behind and that wt cannot check itself. It shows what `wt unlock --dry-run` prints in a dialog: the lock file, its owner, and whether that still runs. When the environment has no lock, it offers the repository lock instead. When the lock that an error named belongs to another worktree, such as the source of a reset, **Unlock** shows that error again: it names the `wt unlock` command that removes the lock. **Unlock** in the dialog runs `wt unlock --force`. wt refuses while the command that holds the lock still runs.

### Details

- **Show Details** shows what `wt info` prints about the environment in a read-only editor named after the command, such as `wt info feature/login`. Run it again to update the editor.

### Status bar and quick pick

- The status bar shows the environment of this window: the icon of its state, its name, and the host of its URL when both together are at most 50 characters long. Its tooltip has the branch, state, path, Compose project, and URL, with links and copy buttons, for a worktree of a linked pair also the other worktree, and for a failed environment also why its setup failed. Without an environment, the status bar shows nothing.
- Click the status bar item, or run **wt: Pick Action or Environment...**, for a quick pick:
  - the actions of this window's environment that fit its state: **Open** its URL, **Show Logs...** with its services, **Open Shell in Service...**, **Restart**, **Stop** or **Start**, **Reset**, and **Reveal in Worktrees View**;
  - the other environments to switch to, with their state and their branch when it differs from the name. Choosing one opens it in this window, as **Open Recent** does, and its button opens it in a new window;
  - **Create Environment...**.

### Filter

- **Filter by State...** in the title bar of the view shows only the environments and main checkouts in the states you pick: running, stopped, finished, busy, failed, or missing. The view's title says which, such as `Filter: running, failed`, and **Clear Filter** takes the filter's place in the title bar. To change the filter, choose **Filter by State...** from the view's **...** menu. Each workspace keeps its own filter. Repositories stay in the view even when the filter hides their main checkout and all their environments, so you can still create environments in them. To hide them instead, unpick **Show repositories without matching environments** in the same picker. When the filter hides every row, the view says so and offers **Clear Filter**. When the extension reveals an environment that the filter hides, such as a new one or one from a notification, it clears the filter first.

## Commands

The Command Palette offers the commands of an environment only while they can act on at least one environment of the workspace, for example **wt: Start** only while one is stopped. They ask for the environment and offer those they fit, with the one of this window first, so that Enter picks it. When only one fits, they act on it without asking.

| Command | Description |
| --- | --- |
| **wt: Refresh Worktrees** | Runs `wt ls` again. Always available. |
| **wt: Pick Action or Environment...** | Opens the quick pick of the status bar item. Available whenever the workspace has a repository. |
| **wt: Filter by State...** | Asks for the states whose environments and main checkouts the view shows. |
| **wt: Clear Filter** | Shows all environments and main checkouts again. Only while a filter is set. |
| **wt: Create Environment...** | Asks for the name and the start point of a new environment, and for the repository when the workspace has several, then runs `wt create`. Available whenever the workspace has a repository. |
| **wt: Start** | Runs `wt start`. |
| **wt: Stop** | Runs `wt stop`. |
| **wt: Restart** | Runs `wt restart`. |
| **wt: Open URL** | Opens the URL of a running environment in the browser. |
| **wt: Open in New Window** | Opens the worktree of another environment in a new window. |
| **wt: Open in Current Window** | Opens the worktree of another environment in this window. |
| **wt: Open Terminal in Worktree** | Opens an integrated terminal in the worktree. |
| **wt: Reveal in Finder** | Shows the worktree in Finder. It is **Reveal in File Explorer** on Windows and **Open Containing Folder** on Linux, and remote windows do not have it. |
| **wt: Copy Path** | Copies the path of the worktree. |
| **wt: Reveal in Worktrees View** | Shows the environment in the Worktrees view. |
| **wt: Show Logs...** | Asks for a service and follows its logs, or those of all services, in a terminal. Not for an environment without containers or one that is being set up. |
| **wt: Open Shell in Service...** | Asks for a running service and opens a shell in it. Only for a running environment. |
| **wt: Run Compose Command...** | Asks for the arguments of a Docker Compose command and runs it with `wt docker`. Not for an environment that is being set up. |
| **wt: Show Details** | Shows what `wt info` prints in a read-only editor. |
| **wt: Reset** | Asks with the plan of `wt reset --dry-run`, then runs `wt reset`, for a host environment in the nested repository. Not while this window runs a command on it or on the worktree linked to it. |
| **wt: Remove** | Asks with the plan of `wt rm --dry-run`, then runs `wt rm`, for a host environment in the nested repository, and takes the worktree out of the window. Not while this window runs a command on it or on the worktree linked to it. |
| **wt: Unlock** | Asks with the lock that `wt unlock --dry-run` shows, then removes it. Only for an environment that wt shows as being set up. |

The commands of the other rows, such as **Copy URL** and the **Show Logs** and **Open Shell** of a service, are in the Worktrees view.

## Settings

| Setting | Default | Description |
| --- | --- | --- |
| `wt.path` | `wt` | Path of the `wt` executable. Leave it as `wt` to find it on the `PATH`. Only your user settings can change it, not a workspace. |

## Troubleshooting

When the view shows an error or stays empty, open the Output panel and choose **wt**. To also see every command the extension runs, run **Developer: Set Log Level…**, choose **wt**, and pick **Debug**. The **wt** output always shows the commands that change an environment, such as `wt stop`, with every line of their progress.

When `docker events` cannot run, for example because the Docker daemon is not running, the **wt** output says so once, and the extension keeps trying in the background. Until it runs again, changes made to containers outside wt, such as with `docker compose stop`, show up only when the view refreshes for another reason: when wt changes an environment, when the window gets the focus, or when you run **wt: Refresh Worktrees**. While the Docker daemon is down, `wt ls` fails too, and the view shows its error. Once `docker events` runs again, the view refreshes by itself.
