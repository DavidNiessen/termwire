---
title: Prompt, history and context
description: Termwire's prompt with context chips (directory, git branch, virtualenv, Kubernetes context…), command history at the prompt with ↑ and Ctrl+R, fixes for mistyped commands, and the context bar with host vitals.
---

# Prompt, history and context

Termwire helps you at the prompt in a few ways: it can draw a tidy prompt that shows where you are (folder, git branch, Python environment…), it opens the commands you ran before right at the prompt when you press <kbd>↑</kbd>, it offers the right command when you mistype one, and a context bar can show the state of the machine you are on.

All of this needs [shell integration](/guide/shell-integration) (on by default), so that Termwire knows where the prompt is. <kbd>Mod</kbd> is <kbd>⌘</kbd> on macOS and <kbd>Ctrl</kbd> on Windows and Linux.

## Prompt

Termwire can draw the prompt itself: **context chips** on a line of their own, with the line you type on under them, starting at the left edge. Finished blocks show the same values as a line of muted text above their command (`~/src git:(main) ± 0 (0.298s)`, with how long the command ran).

### Choose a prompt

In **Settings → Terminal → Prompt**, pick the **Prompt type**:

- **Termwire prompt** (the default): context chips, which you choose and order yourself.
- **Shell prompt (PS1)**: your shell's own prompt, as configured in its startup files (Starship, Powerlevel10k, oh-my-posh, …).

A change applies to sessions started after it.

### Pick the chips

With the Termwire prompt:

- drag a chip from **Add a chip** into the preview to add it at that place, or click it to add it at the end;
- drag chips to reorder them (or focus one and press <kbd>Alt</kbd>+<kbd>←</kbd>/<kbd>→</kbd>);
- drag a chip back down to **Add a chip**, or click its ×, to remove it;
- on a touch screen, hold a chip for a moment to pick it up (a quick swipe still scrolls); while dragging, <kbd>Esc</kbd> puts it back;
- **Restore default** goes back to the working directory, git branch and git changes.

The chips are:

| Chip                                         | Shows                                                                              |
| -------------------------------------------- | ---------------------------------------------------------------------------------- |
| **Working directory**                        | The current folder, from your home folder as `~`                                   |
| **Git branch**, **Git changes**              | The branch, and the changes as `± 3` (the count of `git status --porcelain` lines) |
| **User**, **Host**, **User and host**        | Who and where you are                                                              |
| **Python virtualenv**, **Conda environment** | The active environment                                                             |
| **Kubernetes context**                       | `current-context` of `$KUBECONFIG` or `~/.kube/config`                             |
| **Shell**                                    | The shell that runs                                                                |
| **Date**, **Time**                           | When the prompt was drawn                                                          |

### How the Termwire prompt works

The Termwire prompt works in bash, zsh, fish and PowerShell; cmd keeps its own prompt. The integration replaces the shell's prompt with two empty lines (the chips go on the first) and reports the chips' values before each prompt; your startup files are not changed. Prompt themes that redraw the prompt by themselves after it appears (Powerlevel10k's asynchronous segments) can show through; choose the shell prompt for those.

## Command history

Press <kbd>↑</kbd> at an empty prompt and your last command is on the prompt at once, as the shell's own <kbd>↑</kbd> puts it there, while the commands you ran open in a list right at the prompt: above it when the prompt is at the bottom of the pane, with the most recent command nearest to it and already chosen. Whichever command you choose in the list is the one on the prompt.

| Keys                               | What they do                                                                        |
| ---------------------------------- | ----------------------------------------------------------------------------------- |
| <kbd>↑</kbd> / <kbd>↓</kbd>        | Older / newer command (<kbd>↓</kbd> past the newest puts the prompt back as it was) |
| Typing                             | Filters the list: words in any order and fuzzy abbreviations                        |
| <kbd>Enter</kbd>                   | Runs the command                                                                    |
| <kbd>Tab</kbd>                     | Keeps the command on the prompt and closes the list, to change it before you run it |
| <kbd>Shift</kbd>+<kbd>Delete</kbd> | Removes the command from the history                                                |
| <kbd>Esc</kbd>                     | Closes the list and puts the prompt back as it was                                  |

- Clicking a command keeps it on the prompt too, as does clicking into the terminal.
- <kbd>Ctrl</kbd>+<kbd>R</kbd> opens the same list, filtered by what you have typed, but leaves the prompt alone until you choose: <kbd>Enter</kbd> or <kbd>Tab</kbd> puts the command on the prompt (press <kbd>Enter</kbd> again to run it), <kbd>Mod</kbd>+<kbd>Enter</kbd> runs it at once and <kbd>Esc</kbd> leaves the prompt as it was.
- The list stays small (eight commands at a time, never more than about two fifths of the pane) and scrolls: keep pressing <kbd>↑</kbd> or scroll with the wheel to go back through all of the history, older commands loading as you get to them.
- Next to a command you see when it last ran, its exit status when it failed (✗) and the folder it ran in when that is not the one you are in.

### Use the shell's own ↑

With a command typed, or in a command of several lines (<kbd>Shift</kbd>+<kbd>Enter</kbd>), <kbd>↑</kbd> moves to the line above, or steps through the history line by line. Where Termwire [edits the line itself](/guide/shell-integration#the-command-line-at-the-prompt) (bash, zsh, fish and PowerShell), that is this session's history; elsewhere it is the shell's own. While a command or a full-screen program runs, <kbd>↑</kbd> and <kbd>Ctrl</kbd>+<kbd>R</kbd> go to it as usual.

If you prefer the shell's <kbd>↑</kbd> everywhere, turn off **↑ opens history** in **Settings → Terminal → Suggestions**. <kbd>Ctrl</kbd>+<kbd>R</kbd> still opens the list.

### The history side panel

The terminal side panel (<kbd>Mod</kbd>+<kbd>.</kbd>) has the same history under **History**: click a command to insert it, double-click to run it.

### What is kept

- Termwire recognizes each command you run through shell integration and keeps a **per-host** history, ranked by how often and how recently you ran each command (frecency), in the encrypted vault.
- The list holds this session's commands and the history Termwire keeps for the host (the commands its sessions ran), each command once.
- To start with the commands you already ran on a server, turn on [Import remote shell history](/guide/hosts-and-groups#shell-integration-os-detection-and-history-import); the shell's own history then joins the list.
- Local terminals share one history. [Autocomplete](/guide/autocomplete) uses the history too, but does not suggest a command from another shell that the shell you are in does not have.

## Mistyped commands

When a command fails because it does not exist, Termwire offers the closest installed command right under the next prompt: `gti status` → **Did you mean** `git status`.

- <kbd>Mod</kbd>+<kbd>Enter</kbd> runs it.
- <kbd>Tab</kbd> puts it on the prompt to edit.
- <kbd>Esc</kbd>, or typing something else, dismisses it.

The rest of the line is kept. Commands that are not installed are already marked while you type them, with a [dashed red underline](/guide/autocomplete#syntax-highlighting).

## Context bar

A slim bar under the terminal shows:

- the **working directory** (click it to copy the path);
- the **git branch** (or commit, when detached);
- the **exit status and duration** of the last command.

It is off by default, since the Termwire prompt shows the directory and branch already. Turn it on with **Context bar** in **Settings → Terminal → Command blocks**.

### Host vitals

On Linux hosts (and local shells on Linux) the context bar also shows **host vitals**: the load average, CPU use, memory in use, how full the disk of the working directory is, and how long the machine has been up. A value turns amber from 80 % and red from 95 %; hover over it for the details.

Termwire reads them every five seconds from `/proc` over the session's own SFTP channel, only while the tab is on screen, so nothing is run on the server. The disk needs an SFTP server with the `statvfs` extension (OpenSSH has it). Turn them off with **Host vitals** in **Settings → Terminal → Command blocks**.

See also: [Autocomplete](/guide/autocomplete) · [Command blocks](/guide/command-blocks) · [Snippets](/guide/snippets)
