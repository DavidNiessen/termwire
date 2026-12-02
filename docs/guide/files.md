---
title: Project explorer
description: A file tree beside the terminal that follows the folder you are in, on this device or over SSH — open files in the editor, search the folder, cd, insert paths and drag them into the terminal.
---

# Project explorer

The project explorer is a panel on the left of your terminal tabs, like Warp's project explorer. It shows the folder the terminal is in and follows it as you `cd` around: on this device for a local shell, and on the server for an SSH session (over the session's own connection, so there is no second login).

## Show and hide it

- The **Project explorer** button at the left end of the tab bar.
- <kbd>⌘</kbd>+<kbd>\\</kbd> on macOS, <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>\\</kbd> on Windows and Linux (plain <kbd>Ctrl</kbd>+<kbd>\\</kbd> stays the terminal's quit signal). The key works from the terminal and from inside the panel; change it in **Settings → Keyboard shortcuts**.
- **Toggle project explorer** in the command palette.
- The **✕** at the top of the panel.

It stays open (with its width) across tabs and restarts. Drag its right edge to resize it. <kbd>Esc</kbd> in the panel gives the keyboard back to the terminal. On phones it opens as a sheet from the session bar.

## Files

The top node is the terminal's folder; its contents are listed below it.

- **Click** a file to open it in the [editor](./editor.md) (in a preview tab, replaced by the next file you click; double-click or edit it to keep it). **Click** a folder to expand it. Arrow keys move and expand, <kbd>Enter</kbd> opens.
- **Up one folder** shows the parent instead; **Follow the terminal's folder** goes back. The terminal's next `cd` also follows it again. `tw files [DIR]` in a terminal with [shell integration](./terminal.md#shell-integration) opens the panel at that folder.
- In a git repository, changed files show their status as in the [editor](./editor.md#git): **M** modified, **A** added, **U** untracked, **D** deleted; folders with changes are coloured.
- **Show hidden files**, **Refresh**, **Collapse all** and **More actions** (new file or folder, open the folder in the editor, show it in a [file explorer tab](./sftp.md), copy its path, `cd` to it) appear when you point at the top node.
- Drag an entry onto a folder to move it there.

## With the terminal

Right-click an entry for:

- **Change to this folder** (folders): runs `cd` to it in the terminal.
- **Insert path in terminal**: types its path, relative to the terminal's folder, at the prompt.
- **Copy relative path**, and **Copy path** for the full one.
- **Open**, **Open as text**, **Open with system app**, **Open folder in editor**, **Select for compare** / **Compare with selected**, **New file**, **New folder**, **Rename**, **Delete**, **Open terminal here**, **Show in file explorer**, and **Download** for files on a host.

**Drag** an entry from the tree onto a terminal to type its path there (quoted when needed), for example into a command or an AI agent's prompt.

## Search

The second view of the panel searches the files of the folder, with regular expressions, case and whole-word options, include and exclude patterns, and replace — the same as **Find in files** in the [editor](./editor.md#editing) in the editor. On servers it runs there (`ripgrep`, else `grep`).

## What it can't browse

Telnet and serial sessions have no files to show; nor does an ad-hoc connection whose session has no SFTP channel. For moving files between two places, use a [file explorer tab](./sftp.md) split into two panes.
