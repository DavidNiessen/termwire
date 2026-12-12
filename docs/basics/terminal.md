---
title: Working in the terminal
description: 'The terminal features that help most and are easy to miss: command blocks, your command history, editing files with tw, running things in the background with &, split screens, getting closed tabs back, a terminal on a shortcut and saved commands.'
---

# Working in the terminal

The terminal is where you type commands. Termwire adds a few things on top of a plain terminal that make it much easier to use, but you only find them if you know they are there. This page walks through the ones that help most.

::: info Shell integration
Most of what's on this page needs **shell integration**: a small script Termwire loads into your terminal session. It is always on for terminals on your own computer. For a server, Termwire asks once after you connect: choose **Enable**. [More about it](/guide/shell-integration).
:::

## Commands become blocks

Each command you run, together with what it printed, becomes a **block**. Long sessions stay easy to read:

- A command that **failed** is tinted red.
- **Click a block's command line** to fold it away; click again to unfold it.
- **Hover** over a block to copy it, or **right-click** it for more: copy only the output, save the command as a snippet, search inside the block, run it again…

[Everything about command blocks](/guide/command-blocks)

## Your command history

Press <kbd>↑</kbd> at an empty prompt: a list of the commands you ran before opens right at the prompt. Keep pressing <kbd>↑</kbd> to go further back, and <kbd>Enter</kbd> to pick one. It includes commands from earlier sessions on the same host.

While you type, Termwire also **suggests** how to finish the command: from your history and from the programs installed on the machine. Press <kbd>→</kbd> to accept a suggestion, or pick one from the list.

[Prompt & history](/guide/prompt-and-history) · [Autocomplete](/guide/autocomplete)

## Edit files with tw

Want to change a file? Type `tw` and the file name:

```bash
tw notes.txt
```

The file opens in an **editor beside the terminal**. Edit it, save with <kbd>Mod</kbd>+<kbd>S</kbd>, close it, and you are done.

- It works **on servers too**: the file is opened and saved right on the server. No downloading and uploading.
- `tw app.py:42` jumps straight to line 42.
- `tw folder` shows the folder you're in, in the project explorer next to the terminal.
- `tw diff old.txt new.txt` shows two files side by side.
- File names in the terminal's output are links: <kbd>Ctrl</kbd>+click (<kbd>⌘</kbd>+click on a Mac) one to open it.

[Opening files & the tw command](/guide/opening-files)

## Run things in the background

Some commands take a while: a backup, a build, a download. Put `&` at the end, and the command keeps running **in the background** while you carry on typing:

```bash
./backup.sh &
```

- Each one runs in a **hidden shell** of its own, with your folder, variables, functions and aliases.
- Running ones are **pinned at the top right** of the terminal, with how long they've been running, and the tab shows how many run. Click one to see its output, live: it stays there, out of your blocks and out of what you're typing.
- The **stop** button interrupts it (Ctrl+C), at any time, even while another command runs. If it doesn't stop, the button turns into **Force quit**.
- To keep what it printed once it finishes, turn on **Output of ended background blocks** (Settings → Terminal): it then becomes a block above the prompt.

[Background blocks](/guide/background-jobs)

## Several things at once

- **Tabs**: <kbd>Mod</kbd>+<kbd>T</kbd> opens a new one. A spinner, check or cross on a tab tells you a command is running, finished or failed while you were elsewhere.
- **Split panes**: <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>D</kbd> (<kbd>⌘</kbd>+<kbd>D</kbd> on a Mac), or right-click a block and choose a **Split** entry, to see two or more terminals side by side. **Broadcast** types into all of them at once. [Split panes](/guide/workspaces)
- **Long commands**: when a command that took 10 seconds or more finishes while you're in another tab or app, Termwire lets you know.
- **Coding agents and builds** can show on their tab whether they're working, waiting for you or done, and the title bar lists the tabs that need you. [Program status](/guide/program-status)

## Pick up where you left off

- **Closed a tab by mistake?** Click **Undo** in the message that appears, or press <kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>Shift</kbd>+<kbd>T</kbd> (<kbd>⌘</kbd>+<kbd>⇧</kbd>+<kbd>T</kbd> on a Mac). It comes back where it was, even inside a split. [Close and reopen tabs](/guide/terminal#close-and-reopen-tabs)
- **Quit Termwire with a build still running?** On a computer, terminals keep running while Termwire is closed, and come back as they are when you start it again. [Background terminals](/guide/background-terminals)
- **Your editor or coding agent comes back too**: programs that support it start again in a reopened terminal. [Resume programs](/guide/resume-programs)

## A terminal from anywhere

On a computer, the **quick terminal** appears over whatever app you are in when you press a shortcut, and hides when you press it again, with its shell still running. Press <kbd>Ctrl</kbd>+<kbd>Space</kbd> on Windows, <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>Space</kbd> on Linux or <kbd>⌃</kbd>+<kbd>⇧</kbd>+<kbd>Space</kbd> on a Mac to try it; change the keys in **Settings → Shortcuts**. [Quick terminal](/guide/quick-terminal)

## Save commands you use often

Commands you type again and again can be saved as **snippets**, with blanks to fill in (such as a server name). Right-click a block → **Save as snippet…**, then run it from the snippets panel or the command palette. [Snippets](/guide/snippets)

## When something goes wrong

- **Typo?** If you type a command that doesn't exist, such as `gti status`, Termwire suggests the right one (`git status`) under the next prompt.
- **Risky paste?** Pasting something dangerous, like a command that deletes everything, shows what it does and asks first.
- **A program hangs?** <kbd>Ctrl</kbd>+<kbd>C</kbd> stops what's running in the terminal (on a Mac too: it's <kbd>Ctrl</kbd>, not <kbd>⌘</kbd>).

## Learn more

- [The terminal](/guide/terminal): tabs, profiles, search, zoom and more
- [Keyboard shortcuts](/guide/keyboard-shortcuts)
