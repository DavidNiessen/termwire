---
title: Command blocks
description: 'Every command and its output as a block: see at a glance what failed and how long it took, jump between commands, and copy, search, filter, fold, bookmark or rerun a command from its block menu.'
---

# Command blocks

With [shell integration](/guide/shell-integration), every command you run and its output form a **block**. You can see at a glance where each command starts, whether it failed and how long it took, and you can copy, search, fold, bookmark or rerun a command without scrolling for it.

By default, finished commands move out of the terminal into **cards** above the prompt ([block rendering](#block-rendering)). With block rendering off, the blocks stay in the terminal and are set off by thin dividers ([classic rendering](#classic-rendering)).

<kbd>Mod</kbd> is <kbd>⌘</kbd> on macOS and <kbd>Ctrl</kbd> on Windows and Linux.

## Turn blocks on or off

In **Settings → Terminal → Command blocks**:

| Setting                                | What it does                                                                                           |
| -------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| **Shell integration**                  | Needed for all of this (on by default). See [Shell integration](/guide/shell-integration).             |
| **Command blocks**                     | Dividers, exit status and duration and the sticky command header in classic rendering (on by default). |
| **Block rendering**                    | Finished commands become cards above the prompt (on by default).                                       |
| **Input position**                     | Where the prompt sits with block rendering: **Pinned to bottom**, **Pinned to top** or **Classic**.    |
| **Exit status and duration on blocks** | Shows `✗ 1 · 82ms` at the right of each card (off by default).                                         |

To have no blocks at all, turn off both **Block rendering** and **Command blocks**. Command Prompt (cmd) reports no command lines, so it always keeps classic rendering.

## Work with blocks

- **Jump between commands** with <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>↑</kbd>/<kbd>↓</kbd> (<kbd>⌘</kbd>+<kbd>↑</kbd>/<kbd>↓</kbd> on macOS).
- **Copy the output of the last command** with <kbd>Mod</kbd>+<kbd>Shift</kbd>+<kbd>O</kbd>.
- **Open the block menu**: right-click a card, or click its `⋮` (with block rendering), or click a block's badge (without). See [Block menu](#block-menu).
- **Find the command of long output**: while you scroll through it, the command it belongs to stays visible at the top. Click it to jump there.
- **Get told when a long command finishes**: when a command that ran 10 seconds or longer finishes while you are in another tab or app, Termwire tells you, with a link back to the tab. Change the threshold, or turn it off with `0`, in **Settings → General → Notifications → Notify when long commands finish**.

## Block rendering

With **block rendering** (on by default), finished commands leave the terminal: each becomes a card above the prompt, and the terminal itself only holds the prompt and the command that runs. Output from before the first prompt (the login message) gets a card of its own.

### Cards

- A card shows the prompt and command line as its header (the command coloured as it was while you typed it), separated from the next card by a thin line. While you scroll through long output, its header stays at the top. Failed commands are tinted red with a red bar.
- **Hover** a card for its actions at the top right: **copy** the command and its output, or open the [block menu](#block-menu) (`⋮`). Right-clicking a card opens the menu too.
- **Click a card's command line** to collapse it to that line (it then shows how many lines it holds), and again to expand it.
- To see each card's **exit status and duration** at its right (`✗ 1 · 82ms`), turn on **Exit status and duration on blocks**. Failed commands are tinted red either way.
- **Enter on an empty line** makes a card of its own (just the prompt), to set off what comes next.
- **A running command** whose output pushed its prompt out of view (a dev server that clears the screen, `tail -f`) shows its command line and how long it has run above the output; click it to go back to the command. It sits above the output rather than over it: where the output fills the pane, its oldest lines move up into the scrollback to make room.
- **Long output**: outputs longer than 2,000 lines show their first and last 500 lines, with a button for the rest. The cards keep as many lines as the terminal's scrollback setting; the oldest go first.
- **Inline images** go along into their card.

### Select and copy cards

- **Click a card's output to select it** (highlighted in blue), or press <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>↑</kbd> (<kbd>⌘</kbd>+<kbd>↑</kbd>) to select the last one. Then:

  | Key                                                      | What it does                                         |
  | -------------------------------------------------------- | ---------------------------------------------------- |
  | <kbd>↑</kbd> / <kbd>↓</kbd>                              | Move between cards                                   |
  | <kbd>Ctrl</kbd>+<kbd>C</kbd> (<kbd>⌘</kbd>+<kbd>C</kbd>) | Copy the selected card                               |
  | <kbd>Ctrl</kbd>+<kbd>B</kbd> (<kbd>⌘</kbd>+<kbd>B</kbd>) | Bookmark it (changeable in **Settings → Shortcuts**) |
  | <kbd>Esc</kbd>                                           | Go back to the prompt                                |

- **Select text** in cards with the mouse and copy it with <kbd>Ctrl</kbd>+<kbd>C</kbd> (<kbd>⌘</kbd>+<kbd>C</kbd>) or the right-click menu. <kbd>Ctrl</kbd>/<kbd>⌘</kbd>+click opens a link.
- **Typing anywhere** goes to the prompt.

### Scrolling and the prompt

- At the prompt, the line you type stays at the bottom while you scroll back through the cards, floating over them, and typing does not scroll the cards. Running a command or <kbd>Esc</kbd> takes you back down. A card that grows above the prompt (unfolded or expanded) pushes the older ones up, never under the prompt.
- While a command runs and its output fills the screen, its prompt and command line stay on top with the time it has been running. Click them to scroll back to the command.
- At the prompt, the input area is as tall as what it shows (the chips, the lines of your command, a list of completions the shell prints), up to 12 rows (or 40% of the pane, if less). A longer command scrolls inside it, with a scrollbar only then, and the line you type on stays in view. While a command runs, its output gets the room it needs.
- **Find** (<kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>F</kbd>) goes through the cards and then the output of a command that is still running, [hint mode](/guide/terminal#hint-mode) labels what is visible in cards too, and jumping between commands moves card by card. <kbd>Shift</kbd>+<kbd>PageUp</kbd>/<kbd>PageDown</kbd> scroll through them. [Copy mode](/guide/terminal#copy-mode) shows the whole terminal, as without block rendering, until you leave it.

### Input position

**Input position** (**Settings → Terminal → Command blocks → Input position**) sets where the prompt sits. Full-screen programs get the whole pane in all three.

- **Pinned to bottom** (the default): the prompt always sits at the bottom of the pane, with the cards above it (the newest right above the prompt) and empty room above them while they do not fill the pane.
- **Pinned to top**: the prompt sits at the top of the pane and the cards are listed under it, newest first; scrolling down goes back in time, and the prompt stays on top, floating over the cards. A running command's output shows right under the prompt and grows downward. <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>↓</kbd> (<kbd>⌘</kbd>+<kbd>↓</kbd>) selects the newest card, <kbd>↓</kbd>/<kbd>↑</kbd> move down (back in time) and up, and <kbd>Esc</kbd>, running a command or going past the newest card take you back up to the prompt.
- **Classic**: as in a plain terminal, the cards start at the top and the prompt follows the output down, under the newest card.

### Background output

In bash, zsh, fish and PowerShell 7 on Linux and macOS, output that arrives at the prompt while no command runs never lands in the middle of your prompt. A command you started with `&` runs as a background block in a hidden shell and writes nothing into the terminal: running ones are pinned at the top right of the pane, with what they wrote and a stop button, and once one ended, what it wrote becomes a block above the prompt only if you turn on **Output of ended background blocks**. Other such output, for example from a process started with `nohup`, becomes a block of its own. See [Background blocks](/guide/background-jobs).

### Clearing, themes and full-screen programs

- `clear`, `cls`, `Clear-Host`, `reset` (and anything that clears the scrollback) and **Clear** (<kbd>Mod</kbd>+<kbd>Shift</kbd>+<kbd>K</kbd>) remove the cards.
- Cards keep the colours of the current theme when you switch themes.
- Full-screen programs (`vim`, `htop`, `less`) get the whole terminal while they run, and the cards come back when they exit.
- The terminal itself does not change: rows that became cards are only hidden, so the shell (and Windows' ConPTY, which redraws the screen at fixed positions) sees it exactly as before, and turning block rendering off shows everything in the terminal again.
- **Reopen tabs on start** with **Keep their output** (Settings → General) shows the cards of a terminal's last session after a restart; see [Tabs](/guide/terminal#tabs).

## Classic rendering

With **Block rendering** off (and always in cmd), the blocks stay in the terminal:

- a thin divider separates the blocks. It appears as soon as a new prompt does, so the line you are typing (and the command while it runs) is always set off from the output before it. Pressing <kbd>Enter</kbd> on an empty line adds no divider, and after `clear` the first block starts without one;
- a block whose command **failed** gets a light red background and a red bar on its left;
- the badge at the right shows the **exit status** and **how long it took**: green for success, red for failure. Failures also show in the scrollbar;
- **click the badge** for the [block menu](#block-menu);
- while you scroll through long output, the command it belongs to stays visible at the top; click it to jump there.

**Command blocks** in **Settings → Terminal → Command blocks** turns these dividers, badges and the sticky header on or off.

## Block menu

Right-click a card or click its `⋮` (block rendering), or click a block's badge (classic rendering), for the same menu:

- **Copy** (the selected text, or the whole block when nothing is selected), **Copy command**, **Copy output**, **Copy prompt**, **Copy working directory** (the folder it ran in), **Copy git branch** (the branch it ran on) and **Paste**.
- **Copy as Markdown** puts the block in a `console` code block, ready for an issue or a chat.
- **Save as snippet…** opens the [snippet](/guide/snippets) editor with the command.
- **Open output in editor** opens the selected text, or else the block's output, as a new, unsaved document in the [editor](/guide/editor), where you can search it, edit it or save it as a file.
- **Fix with AI** (with the [local AI](/guide/local-ai) on, for a failed command) suggests a corrected command; **Copy a prompt for your AI agent** (with [AI agents](/guide/ai-agents) on) copies a ready-made prompt about the block for Claude Code, Cursor or another agent connected to Termwire.
- **Find within block** searches only that block (click **In block** in the search bar to search all of them again). **Filter block output** shows only the lines that match a text or a `/regular expression/`; **Stop filtering** or <kbd>Esc</kbd> ends the filter. **Bookmark** marks the block with a yellow bar.
- **Scroll to top of block**, **Scroll to bottom of block**, **Collapse block** / **Expand block**, **Run again** and **Clear blocks**.
- **Split pane right**, **left**, **down** or **up**, **Maximize pane** (in a split) and **Close pane**.

**Find within block**, **Filter block output**, **Bookmark** and **Collapse block** need block rendering.

See also: [Background blocks](/guide/background-jobs) · [Prompt and history](/guide/prompt-and-history) · [Shell integration](/guide/shell-integration)
