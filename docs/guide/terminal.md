---
title: The terminal
description: Termwire's terminal for SSH and local shells — tabs, autocomplete with commands installed on the machine, inline suggestions, syntax highlighting, command blocks, command history at the prompt, the command editor and on-device AI.
---

# The terminal

Termwire is a full terminal app, for SSH, Mosh, Telnet and serial sessions as well as local shells. The features on this page work the same over SSH and on your own computer: what they need from the remote machine is read over the session's own connection, and nothing is ever run on the server for them.

## Tabs

| Action                   | Windows / Linux                                                             | macOS                                                                            |
| ------------------------ | --------------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| New terminal tab         | <kbd>Ctrl</kbd>+<kbd>T</kbd>, <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>T</kbd> | <kbd>⌘</kbd>+<kbd>T</kbd>                                                        |
| Close tab                | <kbd>Ctrl</kbd>+<kbd>W</kbd>, <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>W</kbd> | <kbd>⌘</kbd>+<kbd>W</kbd>                                                        |
| Reopen closed tab        | <kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>Shift</kbd>+<kbd>T</kbd>                | <kbd>⌘</kbd>+<kbd>⇧</kbd>+<kbd>T</kbd>                                           |
| Connect to a host…       | <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>N</kbd>                               | <kbd>⌘</kbd>+<kbd>O</kbd>                                                        |
| Split right              | <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>D</kbd>                               | <kbd>⌘</kbd>+<kbd>D</kbd>                                                        |
| Split down               | <kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>Shift</kbd>+<kbd>D</kbd>                | <kbd>⌘</kbd>+<kbd>⇧</kbd>+<kbd>D</kbd>                                           |
| Go to the pane left…     | <kbd>Alt</kbd>+<kbd>←</kbd> (and the other arrows)                          | <kbd>⌘</kbd>+<kbd>⌥</kbd>+<kbd>←</kbd> (and the other arrows)                    |
| Rename tab               | <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>R</kbd>                               | <kbd>⌘</kbd>+<kbd>⇧</kbd>+<kbd>R</kbd>                                           |
| Next / previous tab      | <kbd>Ctrl</kbd>+<kbd>Tab</kbd>, <kbd>Ctrl</kbd>+<kbd>PgDn/PgUp</kbd>        | <kbd>⌃</kbd>+<kbd>Tab</kbd>, <kbd>⌘</kbd>+<kbd>⇧</kbd>+<kbd>]</kbd>/<kbd>[</kbd> |
| Go to tab 1–8, last tab¹ | <kbd>Ctrl</kbd>+<kbd>1</kbd>…<kbd>8</kbd>, <kbd>9</kbd>                     | <kbd>⌘</kbd>+<kbd>1</kbd>…<kbd>8</kbd>, <kbd>9</kbd>                             |

¹ The pinned Home tab is 1. On Windows and Linux, <kbd>Alt</kbd>+<kbd>1</kbd>…<kbd>9</kbd> works too.

- **New terminal tab** opens a local shell on desktop — the default [terminal profile](#terminal-profiles) — in the directory of the local tab you are in. On phones and tablets, where there is no local shell, it opens the connection picker.
- The **▾** next to the title bar's **+** opens a new tab with any terminal profile (or the connection picker); <kbd>Mod</kbd>+<kbd>Shift</kbd>+<kbd>1</kbd>…<kbd>9</kbd> opens the first nine profiles directly, and the command palette has a **New terminal: …** entry for each.
- **Split** a tab to the right or down (the split button in the title bar, the tab's right-click menu, a pane's header or the shortcuts above): the new pane is another connection to the same host (or a local shell with the same profile, in the same directory). Dragging another tab onto a terminal shows the two side by side. In a split, <kbd>Mod</kbd>+<kbd>W</kbd> closes only the focused pane, and when one pane is left it becomes a normal tab again. Drag dividers to resize panes, drag a pane's header to move it, and maximize a pane while you work in it — see [Split panes](/guide/workspaces).
- **Duplicate** (tab menu or command palette) opens another connection to the same host (or another local shell in the same directory) right next to the tab.
- **Tab title** (Settings → General) chooses what a terminal tab is called:
  - **Host or profile name** (default): the saved host's label (`user@host` for a quick connection), the [terminal profile](#terminal-profiles)'s name for a local shell (_PowerShell_, _bash_, _Ubuntu (WSL)_), or the port for a serial connection.
  - **Working directory**: the last folder of the shell's current directory (`~` at home), reported by [shell integration](#shell-integration).
  - **Shell title**: whatever the shell or program sets as the title (often the directory, or the path of `powershell.exe`).
  - **Running program**: the program of the command running (`vim`, `npm`), else the host or profile name.

  Each falls back to the host or profile name when there is nothing to show. Pointing at a tab shows the full title the shell set or the directory. The headers of [split panes](/guide/workspaces) follow the same setting, and a split tab is called after its focused terminal (or its first one while a file explorer or editor pane has the focus).

- **Double-click** a tab (or press <kbd>F2</kbd> on it) to rename it; a renamed tab keeps its name whatever the shell sets or the Tab title setting says (a renamed split tab no longer follows its terminals). Clear the name to hand the title back.
- Closing a tab or pane in which a command is still running (known with [shell integration](#shell-integration)) asks first, so a stray <kbd>Ctrl</kbd>+<kbd>W</kbd> does not end a long job.
- **Right-click** a tab for duplicate, rename, close, close other tabs, close tabs to the right and reopen closed tab. Up to 20 closed terminal tabs are remembered until you quit.
- **Reopen tabs on start** (Settings → General) reopens your terminal tabs and splits after you unlock. Host references and directories are saved, encrypted in this device's vault, and never synced. With **Keep their output** (on by default) a reopened terminal also shows the blocks of its last session above the new one, under a line that says when that session was; the newest 5,000 lines are kept, in the same vault. Only [block rendering](#block-rendering) keeps output: in classic rendering, and for a command still running when you quit, nothing is saved.

::: tip Ctrl+W and Ctrl+T in the shell
On Windows and Linux, <kbd>Ctrl</kbd>+<kbd>W</kbd> closes the tab in every terminal, also at a bash, zsh or fish prompt (over SSH too); <kbd>Ctrl</kbd>+<kbd>Backspace</kbd> deletes the word before the cursor there. Full-screen programs (vim, nano, tmux…) still get <kbd>Ctrl</kbd>+<kbd>W</kbd>. bash, zsh and fish keep <kbd>Ctrl</kbd>+<kbd>T</kbd> (swap characters) while their terminal has the focus; there <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>T</kbd> opens a tab. See [Keys that stay with the shell](/guide/keyboard-shortcuts#keys-that-stay-with-the-shell). Every shortcut can be changed in **Settings → Shortcuts**.
:::

## Terminal profiles

On desktop, a local terminal tab starts one of your **terminal profiles** — a program with its arguments, an optional start directory and environment variables. The first time you unlock on a computer, Termwire looks for the installed shells and adds a profile for each:

- **Windows:** Windows PowerShell, PowerShell 7 (`pwsh` on `PATH` or in its usual install folders), Command Prompt, Git Bash (Git for Windows' `bin\bash.exe`, as a login shell), every installed WSL distribution (started with `wsl.exe -d <name>` in its Linux home directory) and, when Visual Studio or its Build Tools are installed, the Developer Command Prompt and Developer PowerShell.
- **macOS and Linux:** your login shell (`$SHELL`) and the other shells listed in `/etc/shells` (zsh, bash, fish, …), each as a login shell.

Only Windows PowerShell and Command Prompt (on macOS and Linux, your login shell) are shown in the new-tab menus at first; the other shells found are added hidden, so turn on the ones you want in Settings.

Manage them in **Settings → Terminal → Terminal profiles**: add your own (any program, e.g. `nu` or `ssh.exe jumphost`), edit, reorder or hide profiles, choose the **default profile**, and run **Detect shells** again after installing a new one (it only adds profiles; your changes to existing ones stay). **New tab opens** chooses what <kbd>Mod</kbd>+<kbd>T</kbd> starts: the **default profile** (the default) or the **last used profile** (remembered across restarts). Profiles name programs on this computer, so they are stored in this device's vault only and never synced. Each profile can have its own **terminal theme** (in the profile editor, or from the **Themes** tab of the terminal side panel while one of its tabs is open); without one it uses the colour scheme from **Settings → Appearance → Terminal** (by default, the active [theme](/guide/appearance)'s own).

[Shell integration](#shell-integration) works per profile, recognised from the program: PowerShell (5.1 and 7), cmd, bash (Git Bash included), zsh and fish load it at start. A profile whose arguments already run a script or command (e.g. `bash -c …` or `pwsh -File …`) starts without it; a PowerShell `-Command` (like Developer PowerShell's) is kept and the integration runs after it. WSL shells run inside Linux, so Termwire types the loader at the first prompt instead, as it does over SSH, and completes paths in the distribution (`/mnt/c/…` and `\\wsl.localhost\<name>\…`). The [local AI](/guide/local-ai) is told which shell the tab's profile runs.

## Autocomplete

Suggestions appear at the cursor while you type at the prompt. They come from Termwire's deterministic completion engine (no AI):

- **Commands installed on the machine.** Termwire lists the directories on `PATH` — plus the usual places such as `/usr/local/bin`, Homebrew, `~/.local/bin`, `~/.cargo/bin` — and knows the shell builtins. On a server it does this over an SFTP channel of your SSH connection, in the background, once every few minutes.
- **Subcommands, options and values** of about 600 tools: `git`, `docker` and `docker compose`, `kubectl`, `systemctl`, `npm`/`pnpm`/`yarn`/`bun`, `cargo`, `go`, `gh`, `aws`, `terraform`, `brew`, macOS tools such as `defaults`, `launchctl` and `diskutil`, front-end and mobile tools such as `eslint`, `prettier`, `vite`, `ng`, `nx`, `flutter` and `react-native`, version managers such as `nvm`, `pyenv` and `rbenv`, and many more. About 280 of them come from the open-source [Fig autocomplete specs](https://github.com/withfig/autocomplete) (MIT). Typos are forgiven: `git chkout` finds `checkout`, `--fwl` finds `--force-with-lease`.
- **Files and folders** in the shell's working directory, on your computer or on the server (over SFTP; where the server has none, such as behind some SSH gateways, the shell integration reports the working directory's names at each prompt, up to 500).
- **Values from the machine**: git branches, tags and remotes of the repository you are in; `npm run` scripts, `make` and `just` targets; users and groups; SSH hosts from `~/.ssh/config`, `known_hosts`, `/etc/hosts` and your saved hosts; systemd units, init scripts and launchd jobs; network interfaces; signals; installed versions of `pyenv`, `rbenv`, `nvm`, `fnm`, `n`, `tfenv` and `fvm`; tmuxinator projects and the projects of an Angular or Nx workspace; environment variables after `$`. Values that only a tool itself can list, such as `flutter` devices or remote versions to install, are not offered.
- Your **snippets**, and your **command history** for the host. History comes last: it fills the list when nothing else fits and otherwise follows everything else (the inline suggestion still uses it).

Suggestions follow the shell you are in. Command Prompt is offered cmd's own commands and builtins and what is installed on `PATH` — not `pwd`, `ls` or `grep` unless they really are installed — and PowerShell its aliases and cmdlets. Local terminals share one history, so a command typed in another shell (`pwd` from PowerShell or WSL, `Get-ChildItem` from PowerShell) is not suggested in a shell that does not have it; your own aliases and functions always are. Tools of another operating system (`pbcopy` on Linux, `winget` on macOS) are left out where they are not installed. In Git Bash and WSL, whose `PATH` differs from Windows', Termwire does not guess which commands exist.

| Key                                        | Action                            |
| ------------------------------------------ | --------------------------------- |
| <kbd>↑</kbd> / <kbd>↓</kbd>                | Choose a suggestion               |
| <kbd>Tab</kbd>                             | Insert it                         |
| <kbd>→</kbd> or <kbd>End</kbd>             | Accept the grey inline suggestion |
| <kbd>Ctrl</kbd>+<kbd>→</kbd> (⌥→ on macOS) | Accept its next word              |
| <kbd>Ctrl</kbd>+<kbd>Space</kbd>           | Show suggestions now              |
| <kbd>Esc</kbd>                             | Hide the list                     |

**Inline suggestions** show the rest of the line with the first suggestion in grey after the cursor (a subcommand, a file, a command from your history, …), like fish. In PowerShell, the shell integration turns PSReadLine's own predictions off for the session, so only one suggestion shows. In **Settings → Terminal → Suggestions** you can choose to see the list only when you press <kbd>Tab</kbd> (then <kbd>Tab</kbd> goes to the shell when there is nothing to suggest), and turn inline suggestions off.

## Syntax highlighting

The command line is coloured while you type: only the parts that give a command its meaning are coloured, everything else keeps the normal text colour.

| Part                                         | Colour (from your terminal theme)   |
| -------------------------------------------- | ----------------------------------- |
| Command (and shell keywords such as `if`)    | green                               |
| Subcommand, e.g. `commit` in `git commit`    | blue                                |
| Option, e.g. `-m` or `--amend`               | magenta                             |
| Variable or assignment, e.g. `$HOME`, `FOO=` | cyan                                |
| Comment                                      | dim                                 |
| Arguments, strings, paths and operators      | normal text colour                  |
| `#` that starts a question for the AI        | magenta (the question stays normal) |

A command that is not installed on the machine, and that you have not run there before, gets a **dashed red underline** once you finish typing it (when you type a space, move the cursor away or pause), so typos such as `gti status` stand out before you press <kbd>Enter</kbd>. The colours stay on the lines that ran. Highlighting needs shell integration, so the terminal can tell the command line apart from program output.

Output is highlighted too (prompts and command lines are left alone): errors, warnings, IP and MAC addresses, dates, UUIDs, commit hashes and HTTP status codes. Add your own patterns with colours under **Settings → Terminal → Custom output highlighting**, for example `prod-\w+` in red.

## Command blocks

With [shell integration](#shell-integration), every command and its output form a **block**:

- a thin divider separates the blocks. It appears as soon as a new prompt does, so the line you are typing (and the command while it runs) is always set off from the output before it. Pressing <kbd>Enter</kbd> on an empty line adds no divider, and after `clear` the first block starts without one;
- a block whose command **failed** gets a light red background and a red bar on its left; the badge at the right shows the **exit status** and **how long it took** — green for success, red for failure (failures also show in the scrollbar);
- **click the badge** for the [block menu](#block-menu);
- <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>↑</kbd>/<kbd>↓</kbd> (<kbd>⌘</kbd>+<kbd>↑</kbd>/<kbd>↓</kbd> on macOS) jumps between commands, and <kbd>Mod</kbd>+<kbd>Shift</kbd>+<kbd>O</kbd> copies the output of the last one;
- while you scroll through long output, the command it belongs to stays visible at the top — click it to jump there;
- when a command that ran 10 seconds or longer finishes while you are in another tab or app, Termwire tells you, with a link back to the tab. Change the threshold (or turn it off with `0`) in **Settings → General → Notifications**.

### Block rendering

With **block rendering** (on by default, **Settings → Terminal → Command blocks → Block rendering**), finished commands leave the terminal: each becomes a card above the prompt, and the terminal itself only holds the prompt and the command that runs. Output from before the first prompt (the login message) gets a card of its own.

- A card shows the prompt and command line as its header (the command coloured as it was while you typed it), separated from the next by a thin line. While you scroll through long output, its header stays at the top. Failed commands are tinted red with a red bar.
- Hover a card for its actions at the top right: **copy** the command and its output, or open the [block menu](#block-menu) (`⋮`); right-clicking a card opens it too. **Click a card's command line** to collapse it to that line (it then shows how many lines it holds) and again to expand it.
- To see each block's **exit status and duration** at its right (`✗ 1 · 82ms`), turn on **Settings → Terminal → Command blocks → Exit status and duration on blocks**. Failed commands are tinted red either way.
- **Click a card's output to select it** (highlighted in blue), or press <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>↑</kbd> (<kbd>⌘</kbd>+<kbd>↑</kbd>) to select the last one. Then <kbd>↑</kbd>/<kbd>↓</kbd> move between cards, <kbd>Ctrl</kbd>+<kbd>C</kbd> (<kbd>⌘</kbd>+<kbd>C</kbd>) copies the selected one, <kbd>Ctrl</kbd>+<kbd>B</kbd> (<kbd>⌘</kbd>+<kbd>B</kbd>) bookmarks it (changeable in **Settings → Shortcuts**), and <kbd>Esc</kbd> goes back to the prompt.
- Select text in cards with the mouse and copy it with <kbd>Ctrl</kbd>+<kbd>C</kbd> (<kbd>⌘</kbd>+<kbd>C</kbd>) or the right-click menu. <kbd>Ctrl</kbd>/<kbd>⌘</kbd>+click opens a link. Typing anywhere goes to the prompt. At the prompt, the line you type stays at the bottom while you scroll back through the cards, floating over them, and typing does not scroll the cards; running a command or <kbd>Esc</kbd> takes you back down. A card that grows above the prompt (unfolded or expanded) pushes the older ones up, never under the prompt.
- While a command runs and its output fills the screen, its prompt and command line stay on top with the time it has been running; click them to scroll back to the command.
- **Find** (<kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>F</kbd>) goes through the cards and then the output of a command that is still running, **hint mode** labels what is visible in cards too, and jumping between commands moves card by card. <kbd>Shift</kbd>+<kbd>PageUp</kbd>/<kbd>PageDown</kbd> scroll through them. [Copy mode](#copy-mode) shows the whole terminal, as without block rendering, until you leave it.
- **Input position** (**Settings → Terminal → Command blocks → Input position**) sets where the prompt sits (full-screen programs get the whole pane in all three):
  - **Classic**: as in a plain terminal, the cards start at the top and the prompt follows the output down, under the newest card.
  - **Pinned to bottom** (the default): the prompt always sits at the bottom of the pane, with the cards above it (the newest right above the prompt) and empty room above them while they do not fill the pane.
  - **Pinned to top**: the prompt sits at the top of the pane and the cards are listed under it, newest first; scrolling down goes back in time, and the prompt stays on top, floating over the cards. A running command's output shows right under the prompt and grows downward. <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>↓</kbd> (<kbd>⌘</kbd>+<kbd>↓</kbd>) selects the newest card, <kbd>↓</kbd>/<kbd>↑</kbd> move down (back in time) and up, and <kbd>Esc</kbd>, running a command or going past the newest card take you back up to the prompt.
- At the prompt, the input area is as tall as what it shows (the chips, the lines of your command, a list of completions the shell prints), up to 12 rows (or 40% of the pane, if less); a longer command scrolls inside it, with a scrollbar only then, and the line you type on stays in view. While a command runs, its output gets the room it needs, as before.
- Enter on an empty line makes a block of its own (just the prompt), to set off what comes next.
- Outputs longer than 2,000 lines show their first and last 500 lines, with a button for the rest. The cards keep as many lines as the terminal's scrollback setting; the oldest go first.
- Inline images go along into their card.
- **Background blocks**: output that arrives at the prompt while no command runs and you are not typing (most likely from a process you left running in the background, like `make &` or a job that finished) becomes a block of its own, without a command, between the others. Output that keeps coming goes into the same block until you run a command. Your prompt and whatever you had typed move under it: Termwire asks the shell to draw its line again with a key the integration script binds (bash 5.1 and later, zsh, fish 3 and PowerShell with PSReadLine; zsh and fish do it by themselves when a job finishes). Other shells, and output that answers a key you pressed (a list of completions), stay as before.
- **Running background jobs** are pinned at the top right of the pane, with the command that started them and how long they have run. Output they print at the prompt goes into their row: click the chevron to open it. The stop button interrupts the job (as <kbd>Ctrl</kbd>+<kbd>C</kbd> would); if it keeps running, the button turns into **Force quit**, which kills it. A job can be stopped while the prompt is shown, not while another command runs. Once it ends, its output moves into a block of its own among the others, headed with its command. The shell reports its jobs: bash, zsh and fish their processes started with `&`, PowerShell its jobs (`Start-Job`, or `… &`, which Windows PowerShell 5.1 does not know and Termwire runs there as `Start-Job` in the current folder); bash notices that a job ended at its next prompt.
- `clear`, `cls`, `Clear-Host`, `reset` (and anything that clears the scrollback) and **Clear** remove the cards. Cards keep the colours of the current theme when you switch themes. Full-screen programs (`vim`, `htop`, `less`) get the whole terminal while they run, and the cards come back when they exit.
- The terminal itself does not change: rows that became cards are only hidden, so the shell (and Windows' ConPTY, which redraws the screen at fixed positions) sees it exactly as before, and turning the setting off shows everything in the terminal again. cmd reports no command lines, so it keeps classic rendering.

### Prompt

Termwire can draw the prompt itself: **context chips** on a line of their own, with the line you type on under them, starting at the left edge. Finished blocks show the same values as a line of muted text above their command (`~/src git:(main) ± 0 (0.298s)`, with how long the command ran). Choose in **Settings → Terminal → Prompt**:

- **Termwire prompt** (the default): pick the chips and their order. Click a chip under **Add a chip** to add it, drag chips to reorder them (or focus one and press <kbd>Alt</kbd>+<kbd>←</kbd>/<kbd>→</kbd>), and click a chip's × to remove it. **Restore default** goes back to the working directory, git branch and git changes. The chips are:
  - working directory, from your home folder as `~`;
  - git branch, and git changes as `± 3` (the count of `git status --porcelain` lines);
  - user, host, and user with host;
  - Python virtualenv and conda environment;
  - Kubernetes context (`current-context` of `$KUBECONFIG` or `~/.kube/config`);
  - shell;
  - date and time.
- **Shell prompt (PS1)**: your shell's own prompt, as configured in its startup files (Starship, Powerlevel10k, oh-my-posh, …).

The Termwire prompt needs [shell integration](#shell-integration) (bash, zsh, fish and PowerShell; cmd keeps its own prompt). With it, the integration replaces the shell's prompt with two empty lines (the chips go on the first) and reports the chips' values before each prompt; your startup files are not changed. A change applies to sessions started after it. Prompt themes that redraw the prompt by themselves after it appears (Powerlevel10k's asynchronous segments) can show through; choose the shell prompt for those.

### Block menu

Right-click a block (with block rendering), click its `⋮`, or click its badge (without) for the same menu:

- **Copy** the selected text, or the whole block when nothing is selected; **copy the command**, its **output**, its **prompt**, the **working directory** it ran in or the **git branch** it ran on; **Paste**.
- **Copy as Markdown** (a `console` code block, ready for an issue or a chat) and **Save as snippet…**, which opens the [snippet](/guide/snippets) editor with the command.
- With the [local AI](/guide/local-ai) on, let it **suggest a fix** for a failed command; with [AI agents](/guide/ai-agents) on, copy a ready-made prompt about the block for your agent.
- **Find within block** searches only that block (click **In block** in the search bar to search all of them again). **Filter block output** shows only the lines that match a text or a `/regular expression/`; <kbd>Esc</kbd> ends the filter. **Bookmark** marks the block with a yellow bar.
- **Scroll to the top or bottom of the block**, **collapse or expand** it, **run it again**, **clear the blocks**.
- **Split the pane** right, left, down or up, **maximize** the pane in a split, or **close** it.

## Mistyped commands

When a command fails because it does not exist, Termwire offers the closest installed command — `gti status` → `git status` — right under the next prompt. <kbd>Mod</kbd>+<kbd>Enter</kbd> runs it, <kbd>Tab</kbd> puts it on the prompt to edit, and <kbd>Esc</kbd> or typing something else dismisses it. The rest of the line is kept.

## Context bar

A slim bar under the terminal shows the working directory (click it to copy the path), the **git branch** (or commit, when detached) and the exit status and duration of the last command. It is off by default (Termwire's prompt shows the directory and branch already): turn it on in **Settings → Terminal → Command blocks**.

On Linux hosts (and local shells on Linux) it also shows **host vitals**: the load average, CPU use, memory in use, how full the disk of the working directory is and how long the machine has been up. A value turns amber from 80 % and red from 95 %; hover over it for the details. Termwire reads them every five seconds from `/proc` over the session's own SFTP channel, only while the tab is on screen, so nothing is run on the server. The disk needs an SFTP server with the `statvfs` extension (OpenSSH has it). Turn them off with **Host vitals** in the same settings.

## Command history

Press <kbd>↑</kbd> at an empty prompt and the commands you ran open in a list right at the prompt — above it when the prompt is at the bottom of the pane, with the most recent command nearest to it and already chosen. The list stays small (eight commands at a time, never more than about two fifths of the pane) and scrolls: keep pressing <kbd>↑</kbd> or scroll with the wheel to go back through all of the history, older commands loading as you get to them. The list holds this session's commands and the history Termwire keeps for the host (the commands its sessions ran, and the shell's own history when you [import it](/guide/hosts-and-groups#shell-integration-os-detection-and-history-import)), each command once. Next to a command you see when it last ran, its exit status when it failed (✗) and the folder it ran in when that is not the one you are in.

| Keys                               | What they do                                                         |
| ---------------------------------- | -------------------------------------------------------------------- |
| <kbd>↑</kbd> / <kbd>↓</kbd>        | Older / newer command (<kbd>↓</kbd> past the newest closes the list) |
| Typing                             | Filters the list: words in any order and fuzzy abbreviations         |
| <kbd>Enter</kbd> or <kbd>Tab</kbd> | Puts the command on the prompt; press <kbd>Enter</kbd> again to run  |
| <kbd>Mod</kbd>+<kbd>Enter</kbd>    | Runs the command at once                                             |
| <kbd>Shift</kbd>+<kbd>Delete</kbd> | Removes the command from the history                                 |
| <kbd>Esc</kbd>                     | Closes the list and leaves the prompt as it was                      |

Clicking a command puts it on the prompt too. <kbd>Ctrl</kbd>+<kbd>R</kbd> opens the same list, filtered by what you have typed. With a command typed, or in a command of several lines (<kbd>Shift</kbd>+<kbd>Enter</kbd>), <kbd>↑</kbd> is the shell's (moving to the line above, or through the shell's own history), and while a command or a full-screen program runs, <kbd>↑</kbd> and <kbd>Ctrl</kbd>+<kbd>R</kbd> go to it as usual. The list needs [shell integration](#shell-integration) to know where the prompt is. If you prefer the shell's <kbd>↑</kbd> everywhere, turn off **↑ opens history** in **Settings → Terminal → Suggestions**.

## Hint mode

<kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>Space</kbd> (<kbd>⌘</kbd>+<kbd>⇧</kbd>+<kbd>Space</kbd> on macOS) labels everything worth grabbing on screen — links, IP addresses (with ports), file paths (with `:line:column`), UUIDs, git commits and other hex ids — with a letter or two, home row first. Type a label to **copy** that text; hold <kbd>Shift</kbd> on the last letter to **type it at the prompt** instead, or, for a link, to open it. The same text gets the same label everywhere on screen. <kbd>Backspace</kbd> takes back a letter and <kbd>Esc</kbd> leaves; clicking a label works too.

## Copy mode

<kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>X</kbd> (<kbd>⌘</kbd>+<kbd>⇧</kbd>+<kbd>X</kbd> on macOS) selects text in the output and scrollback with the keyboard, the way vi does. A cursor appears where the terminal's cursor is (or at the bottom of the screen when you have scrolled back), and the view follows it.

| Keys                                                                                                                        | What they do                                                |
| --------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------- |
| <kbd>h</kbd> <kbd>j</kbd> <kbd>k</kbd> <kbd>l</kbd>, arrows                                                                 | Move by a character or a line                               |
| <kbd>w</kbd> <kbd>b</kbd> <kbd>e</kbd>                                                                                      | Next word, start of the word, end of the word               |
| <kbd>0</kbd> <kbd>^</kbd> <kbd>$</kbd>                                                                                      | Start of the line, first character, end of the text         |
| <kbd>g</kbd> <kbd>G</kbd>                                                                                                   | Top and bottom of the scrollback                            |
| <kbd>H</kbd> <kbd>M</kbd> <kbd>L</kbd>                                                                                      | Top, middle and bottom of the screen                        |
| <kbd>Ctrl</kbd>+<kbd>U</kbd> / <kbd>D</kbd>, <kbd>Ctrl</kbd>+<kbd>B</kbd> / <kbd>F</kbd>, <kbd>PgUp</kbd> / <kbd>PgDn</kbd> | Half a page, a page                                         |
| <kbd>v</kbd> / <kbd>V</kbd>                                                                                                 | Select characters / whole lines (press again to stop)       |
| <kbd>o</kbd>                                                                                                                | Jump to the other end of the selection                      |
| <kbd>y</kbd>, <kbd>Enter</kbd>                                                                                              | Copy the selection (or the line under the cursor) and leave |
| <kbd>Esc</kbd>, <kbd>q</kbd>                                                                                                | Drop the selection, or leave                                |

Nothing you press in copy mode reaches the shell.

## Editing the command like text

With the **text-editor shortcuts** (always on macOS; elsewhere **Settings → Terminal → Text-editor shortcuts**, on by default) and [shell integration](#shell-integration), the command at the prompt also edits like a text editor:

- <kbd>Shift</kbd>+<kbd>Enter</kbd> starts a new line in the command instead of running it; <kbd>Enter</kbd> runs all of its lines. The command's card shows every line. How the shell takes the new line:
  - **bash**: a key the integration binds puts a line feed into the line (readline's quoted insert). bash runs the lines one after the other, as if typed one by one, and keeps each in its history; Termwire keeps them in one block.
  - **zsh**: a key the integration binds (a zle widget) adds the line; the lines run and are kept in the history as one command.
  - **fish**: <kbd>Alt</kbd>+<kbd>Enter</kbd>, fish's own key for a new line.
  - **PowerShell**: <kbd>Alt</kbd>+<kbd>Enter</kbd>, which the integration binds to PSReadLine's `AddLine` unless you bound it to something else.
  - **cmd** and shells without integration: <kbd>Shift</kbd>+<kbd>Enter</kbd> runs the command, as <kbd>Enter</kbd> does.
- **A click** in the command moves the cursor there (Termwire presses the arrow keys for you, also across lines). A click past the end of a line goes to its end, a click under the command to the end of the command; clicks on the prompt or its chips do nothing. Dragging still selects, and a double click still selects a word.
- With Termwire's prompt, the lines after the first start at the left edge (the integration hides bash's and zsh's `PS2` and PowerShell's `>>`), as in a text editor.

Neither applies in full-screen programs (vim, tmux, less, …), while a command runs, or to a program that asked for the mouse: there <kbd>Shift</kbd>+<kbd>Enter</kbd> and clicks reach the program as before. A command of more than 12 lines (wrapped lines count too) scrolls inside the input area with block rendering, which keeps the line you type on in view (see [block rendering](#block-rendering)).

## Command editor

<kbd>Mod</kbd>+<kbd>Shift</kbd>+<kbd>E</kbd> opens a text editor for long or multi-line commands, starting with what you typed. <kbd>Mod</kbd>+<kbd>Enter</kbd> runs it; <kbd>Mod</kbd>+<kbd>Shift</kbd>+<kbd>Enter</kbd> puts it on the prompt. Multi-line text is sent as one bracketed paste, so the shell does not run the lines one by one.

## AI in the terminal

With [Local AI](/guide/local-ai) turned on:

- type `# what you want` at the prompt and press <kbd>Enter</kbd> (with [shell integration](#shell-integration), so that `#` lines elsewhere — in a heredoc or a REPL — are left alone). <kbd>Ctrl</kbd>+<kbd>&#96;</kbd> puts the `# ` in front of the line for you, and selected terminal text goes to the model as context;
- after a command fails, **Fix with AI** in its block menu suggests a corrected command from the command and its output.

Everything happens right in the terminal:

- while the model works, a line under your question says so; <kbd>Esc</kbd> cancels (the model stops) and leaves the question to edit, and typing does the same;
- the answer is **pasted onto the prompt** in place of the question, with a line under it giving its risk rating and what it does. Press <kbd>Enter</kbd> to run it, edit it first, or press <kbd>Esc</kbd> to get your question back;
- a **high** or **critical** risk command holds back the first <kbd>Enter</kbd> and asks you to check it and press <kbd>Enter</kbd> again;
- if generating fails, <kbd>Enter</kbd> tries again.

The model gets the terminal's operating system, working directory and recent commands as context. Nothing runs until you press <kbd>Enter</kbd> on the pasted command. AI agents connected over MCP can also [read your open terminals and type into them](/guide/ai-agents#terminals) with your approval.

## Password prompts

When a command on a saved host asks for a password — `[sudo] password for me:`, `Password:`, `doas (me@host) password:` — and the host has a saved password (its own or its identity's), Termwire offers it right under the prompt. <kbd>Mod</kbd>+<kbd>Enter</kbd> (or **Fill**) types it, followed by Enter; <kbd>Esc</kbd> dismisses the offer, and typing answers the prompt yourself as usual.

The password goes from the vault straight to the session: it never reaches the app's interface. Before typing it, the core checks again that the terminal's last line is a password prompt and, with [shell integration](#shell-integration), that a command is running, so it never lands on your command line or in your history. Termwire then asks in a system dialog, naming the host, the prompt and the command running: the prompt is only text that the server can print, and the password goes to whatever reads the terminal (another server after `ssh`, for example). Prompts for a new password, a key passphrase or a PIN are not offered. Turn the offer off with **Offer saved passwords at password prompts** in Settings → Terminal.

## Triggers

A trigger watches the output of your terminals for a regular expression and acts on a matching line. Add them under **Settings → Terminal → Triggers**:

- **Notify** shows the line, with a link back to the tab;
- **Ring the bell** rings the tab's bell (a flash or a tone, as set under **Bell**);
- **Offer a snippet** shows the line with a button that puts the snippet on the prompt — for example, offer a restart snippet when `Connection refused` appears. It is never run on its own.

**Hosts** limits a trigger to hosts whose name or a tag contains the text (`prod`), and leaving it empty applies it everywhere, local shells included. Only complete lines of output are checked — with [shell integration](#shell-integration), never the prompt or the command you typed — and not inside full-screen programs. A trigger fires at most once every five seconds per terminal, so a log scrolling past cannot flood the screen. A tab you are not looking at gets a bell when one fires.

## tmux

Run `tmux -CC` (or `tmux -CC attach` to get back to a running session) and Termwire draws tmux natively: its **windows become tabs** in a strip above the terminal and the **panes of a window become terminals of their own**, laid out exactly as tmux lays them out, each with its own scrollback and selection. Everything you type goes to the pane you are in.

- Click a tab to switch windows, **+** for a new window, × to close one; the buttons on the right split the current pane to the right or downwards. tmux's own key bindings and commands work too — Termwire follows what tmux reports.
- The panes' size follows the terminal's: resize the window or the split and tmux re-lays them out.
- **Detach** leaves tmux running on the server; so does a dropped connection. `tmux -CC attach` brings everything back, with each pane's recent history.

This needs tmux 3.2 or newer on the server. Turn it off with **tmux integration** in Settings → Terminal; `tmux -CC` then prints tmux's raw protocol instead.

## Shell integration

Command blocks, exit codes, the working directory for new tabs and the best suggestions need **shell integration**: a few lines of shell script that mark where prompts, commands and output start (OSC 133 / 633) and report the working directory (OSC 7). It is on by default (**Settings → Terminal → Command blocks**).

- **Local shells** (bash, zsh, fish, PowerShell and cmd, whichever [terminal profile](#terminal-profiles) starts them) load it automatically, without changing your dotfiles; WSL shells get it typed in at the first prompt. cmd has no script: Termwire adds the marks to its `PROMPT`, which gives the working directory and prompt marks, but cmd reports neither command lines nor exit codes, so it has no command blocks.
- **SSH sessions** follow the host's **Shell integration** setting (in the host's SSH settings, also on a group): **Ask** (the default), **On** or **Off**. With **Ask**, Termwire asks once the shell's first prompt shows: **Enable** keeps **On** for the host and loads it right away, **Not for this host** keeps **Off**, and closing the question keeps asking on the next connection. A quick connection (`ssh user@host` without a saved host) asks every time, for that session. Nothing is asked when the shell has integration already, from your own dotfiles.
- Loading it works like this: at the shell's prompt Termwire types a one-line loader that turns echo off, asks the shell which one it is (bash, zsh, fish or PowerShell), reads the script for that shell and runs it in the shell you are in — the shell is not restarted, the login message stays, and nothing on the server is installed or changed. Its echo is hidden, what you type meanwhile waits until the integration's prompt appears, and it is never typed into a line you have started. At a PowerShell prompt (`PS …>`, Windows PowerShell or `pwsh` on any system) it types a PowerShell loader instead, and at a cmd prompt (`C:\…>`) it adds the marks to the prompt with `prompt`. PowerShell is recognised by that default prompt; with a prompt of your own, load the script from your profile (below). PowerShell keeps the loader line in its history. Whatever the setting, the command palette loads it into a session (**Enable command blocks in this session**). To have it permanently, source (in PowerShell, dot-source from `$PROFILE`) the [script for your shell](https://github.com/DavidNiessen/termwire/tree/main/crates/term-intel/scripts) from your remote dotfile; it only activates when `TERMWIRE_SHELL_INTEGRATION` is set, which Termwire sends with every SSH session.

## Default terminal

On desktop, other programs can open Termwire like any terminal: `termwire -e htop`, `termwire --working-directory ~/src`, `termwire ssh://me@server`, a second launch that opens a tab in the running app, "Open in Termwire" for folders on Windows, `xdg-terminal-exec` on Linux and shell scripts on macOS. Turn these on in **Settings → Terminal → Default terminal**; [Default terminal](/guide/default-terminal) describes each OS, including why Windows' own "Default terminal application" list cannot show Termwire.

## Opening files

File names in the output — `ls` listings, `src/main.rs:12:5` in a compiler error, a Python traceback — open in Termwire's [editor](/guide/editor) with <kbd>Ctrl</kbd>+click (<kbd>⌘</kbd>+click on macOS), at the line they name. With [shell integration](#shell-integration), `tw open FILE[:LINE]`, `tw folder`, `tw files` and `tw diff A B` do the same from the prompt, also over SSH: the files are opened on the server. See [Opening files from the terminal](/guide/editor#opening-files-from-the-terminal).

## More

- **Paste guard**: pasting a command Termwire rates as high or critical risk at a shell prompt — `curl … | sh`, `rm -rf /`, `mkfs`, a force push — first shows what it does and asks. Several lines pasted into a program without bracketed paste are shown before they run, too. Turn the risk check off with **Check risky pastes** in Settings → Terminal.
- **Search** the output with <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>F</kbd> (<kbd>⌘</kbd>+<kbd>F</kbd> on macOS): results update as you type, show the match count, and can match case, whole words or a regular expression.
- **Tab activity**: a tab shows a spinner while a command runs in it, and a check, a cross or a bell when a command finished, failed or the bell rang while you were elsewhere. **Bell** in Settings → General chooses between a flash, a short tone or nothing.
- **Notifications from programs**: a program can raise a notification with `OSC 9` or `OSC 777`, for example `make && printf '\e]9;Build done\a'` or `printf '\e]777;notify;deploy;finished\a'`. It appears with a link back to the tab, and a tab you are not looking at gets a bell. The text is shown as plain text, and a program printing many of them in a row is limited to a few. Turn them off with **Notifications from programs** in Settings → General.
- **Drop files to upload**: drag files or folders from your file manager onto an SSH terminal to upload them into the shell's working directory (known with [shell integration](#shell-integration); otherwise the home directory). They go over the session's own connection — no second login — through the same transfers as [file explorer tabs](/guide/sftp), and a file with the same name is kept next to it, not overwritten.
- **Inline images**: programs can draw images with Sixel or the iTerm2 image protocol — `imgcat`, `chafa`, `timg`, `img2sixel`, plots from Python and Jupyter console. Images use up to 64 MB per terminal; when that is used up the oldest are dropped. Turn them off with **Inline images** in Settings → Terminal.
- **Screen readers**: turn on **Screen reader support** in Settings → Terminal so NVDA, JAWS, VoiceOver and Orca can read the output and announce new lines. It is off by default because it keeps an extra copy of the screen.
- **Zoom**: <kbd>Mod</kbd>+<kbd>=</kbd> / <kbd>Mod</kbd>+<kbd>-</kbd> / <kbd>Mod</kbd>+<kbd>0</kbd>; **clear** with <kbd>Mod</kbd>+<kbd>Shift</kbd>+<kbd>K</kbd>.
- **macOS line editing**: <kbd>⌘</kbd>+<kbd>←</kbd>/<kbd>→</kbd> jump to the start or end of the line, <kbd>⌥</kbd>+<kbd>←</kbd>/<kbd>→</kbd> move by word, <kbd>⌘</kbd>+<kbd>⌫</kbd> deletes to the start of the line and <kbd>⌥</kbd>+<kbd>⌫</kbd> deletes a word.
- **Themes, fonts, truecolor, OSC 52 clipboard** and more are described under [Hosts & groups](/guide/hosts-and-groups#terminal-features); the full list of shortcuts is under [Keyboard shortcuts](/guide/keyboard-shortcuts).
