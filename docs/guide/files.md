---
title: Project explorer
description: 'A panel beside the terminal and the editor that follows the folder you are in, on this device or over SSH: open files beside the terminal, search the folder, see and commit git changes, the problems of open files and the outline of a file, cd and insert paths.'
---

# Project explorer

The project explorer is a folder tree on the left of your terminal, like the sidebar of a code editor. It shows the folder the terminal is in and follows it as you `cd` around, so the files you are working on are always one click away, on this device for a local shell, and on the server for an SSH session (over the session's own connection, so there is no second login). In a tab without a terminal (an editor on its own) it shows the editor's folder.

Click a file to open it in the [editor](/guide/editor) beside the terminal. Its top bar switches between four views: **Files** (with a search field above the folder), **Source control** (which counts the changed files of the folder's repository), **Problems** (which counts the errors and warnings of the open files) and **Outline**, and **Usages** once you [find usages](/guide/editor#find-usages-and-rename); the **✕** closes it.

On this page <kbd>Mod</kbd> means <kbd>⌘</kbd> on macOS and <kbd>Ctrl</kbd> on Windows and Linux.

## Show and hide it

- The **Project explorer** button at the left end of the tab bar.
- <kbd>⌘</kbd>+<kbd>\\</kbd> on macOS, <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>\\</kbd> on Windows and Linux (plain <kbd>Ctrl</kbd>+<kbd>\\</kbd> stays the terminal's quit signal). The key works from the terminal and from inside the panel; change it in **Settings → Shortcuts**.
- In an editor: <kbd>Mod</kbd>+<kbd>B</kbd> (files), <kbd>Mod</kbd>+<kbd>Shift</kbd>+<kbd>G</kbd> (source control) and <kbd>Mod</kbd>+<kbd>Shift</kbd>+<kbd>M</kbd> (problems) open it on that view, or close it when it shows the view already. <kbd>Mod</kbd>+<kbd>Shift</kbd>+<kbd>F</kbd> opens it on the files with the keyboard in the [search field](#search).
- **Toggle project explorer** in the command palette.
- The **✕** at the top of the panel.

It stays open (with its width and view) across tabs and restarts. Drag its right edge to resize it. <kbd>Esc</kbd> in the panel gives the keyboard back to the terminal (or the editor). On phones it opens as a sheet from the session bar.

## Files

The top node is the terminal's folder; its contents are listed below it.

### Open a file

- **Click** a file to look at it in the [editor](/guide/editor): it opens in an editor pane beside the terminal (a split of the tab), or in the split's editor pane if it has one, as a preview replaced by the next file you click.
- **Double-click** it (or edit it) to keep it open.
- **Click** a folder to expand it. Arrow keys move and expand, <kbd>Enter</kbd> opens.
- The tree follows the disk: files and folders that a terminal, a build, git or any other program creates, deletes, renames or makes executable show at once on this device (the shown folder and its open subfolders are watched, also when a folder is deleted and made again, as a rebuilt `build` folder is). A folder you open again shows what changed while it was closed. Folders on a server are read again every 10 seconds while the tree shows and Termwire has focus, and when either comes back; **Refresh** reads them at once.
- Names are never cut off: when deep folders or long names are wider than the panel, the tree scrolls sideways (with the scroll bar, <kbd>Shift</kbd>+wheel or a sideways swipe), and moving to a file scrolls it into view.

The file the editor shows is selected in the tree. **Reveal in project explorer** in an editor pane's menu opens the panel on a file.

### Choose the folder

- **Up one folder** shows the parent instead; **Follow the terminal's folder** goes back. The terminal's next `cd` also follows it again.
- **Show only this folder** (right-click a folder) makes it the top node.
- `tw files [DIR]` in a terminal with [shell integration](/guide/shell-integration) (see [the `tw` command](/guide/opening-files#the-tw-command)), and **Open folder…** in the command palette, open the panel at a folder.

### Work with files and folders

- **Refresh**, **Collapse all** and **More actions** (new file or folder, show it in a [file explorer tab](/guide/sftp), copy its path, `cd` to it) appear when you point at the top node.
- Drag an entry onto a folder to move it there.
- In a git repository, changed files show their status as in the [editor](/guide/editor#git): **M** modified, **A** added, **U** untracked, **D** deleted, **R** renamed, **C** conflict; folders with changes inside are coloured and get a dot.
- Hidden files (names that start with a dot, and on Windows files with the hidden attribute) are listed, dimmed. To leave them out here and in [file explorer tabs](/guide/sftp), turn off **Settings → Editor → Show hidden files**.

## With the terminal

Right-click an entry for:

- **Change to this folder** (folders): runs `cd` to it in the terminal.
- **Insert path in terminal**: types its path, relative to the terminal's folder, at the prompt.
- **Copy relative path**, and **Copy path** for the full one.
- **Open**, **Open as text**, **Open with system app**, **Show only this folder** (folders), **Select for compare** / **Compare with selected**, **New file**, **New folder**, **Rename**, **Delete**, **Open terminal here**, **Show in file explorer**, and **Download** for files on a host.

**Drag** an entry from the tree onto a terminal to type its path there (quoted when needed), for example into a command or an AI agent's prompt.

## Search

The search field above the folder (**Search in** _folder_) searches the folder as you type. Its results take the tree's place: first the **file names** that match (fuzzy, as **Go to file**: `stcss` finds `style.css`; **more files** lists up to 50), then the **contents** of the files, grouped by file with the matching lines. Click a result, or press <kbd>Enter</kbd> for the first one, to open it beside the terminal like any file (a line opens at that line).

- <kbd>Mod</kbd>+<kbd>Shift</kbd>+<kbd>F</kbd> in an editor or in the panel puts the keyboard in the field (the shortcut shows in the empty field).
- <kbd>↓</kbd> moves from the field into the results, <kbd>↑</kbd> and <kbd>↓</kbd> move through them, <kbd>Enter</kbd> opens.
- <kbd>Esc</kbd> or **✕** clears the field and shows the tree again, with its folders expanded as they were. <kbd>Esc</kbd> in the empty field gives the keyboard back to the terminal (or the editor).
- While it has text, the buttons under the field switch **Match case**, **Match whole word** and **Use regular expression**, and **Files to include or exclude** (patterns such as `*.ts, src/` or `dist/`).

The search, and whether the replace field shows, stay while you switch views. On servers the contents are searched there (`ripgrep`, else `grep`).

### Replace

As in VS Code, the chevron (**›**) at the left of the search field expands a **Replace** field under it; the chevron turns down while it shows, and folds it away again (or <kbd>Esc</kbd> in the replace field). Type the replacement, then:

- **Replace all** (the button at the end of the replace field, or <kbd>Mod</kbd>+<kbd>Alt</kbd>+<kbd>Enter</kbd> in it) asks first, with the number of matches and files, then replaces every match listed.
- Point at a file in the results for its **Replace in** _file_ button, which replaces that file's matches only.

The files change in the editor, unsaved, so you can review the change (the files open as tabs beside the terminal) and undo it before saving. Replaced files leave the results. With **Use regular expression** on, the replacement can use the groups of the match (`$1`). Read-only files are left as they are.

## Source control

The branch of the folder's repository, the commits to pull and to push, and its changed files, staged and not staged: compare, stage, discard and commit them. Click the branch to switch to another one, check out a remote branch or create a branch; when your changes are in the way, Termwire offers to stash them first. See [The editor → Git](/guide/editor#git) and [Switching branches](/guide/editor#switching-branches).

## Problems

The errors and warnings of the open files, grouped by file: click one to go there. With the [local AI](/guide/local-ai), **Fix with AI** proposes a fix.

## Outline

The classes, functions and variables of the file the editor pane shows (or the headings of a Markdown file), with the one at the cursor highlighted and a filter; click one to go there.

## Usages

The usages of a symbol you looked for with **Find Usages** (<kbd>Alt</kbd>+<kbd>F7</kbd>), its declaration apart and the others grouped by file, each line shown with the symbol marked: click one (or press <kbd>Enter</kbd>) to go there, **↻** searches again after edits. A rename with **Preview** shows its changes here before they are made. See [Find usages and rename](/guide/editor#find-usages-and-rename).

## What it can't browse

Telnet and serial sessions have no files to show; nor does an ad-hoc connection whose session has no SFTP channel. For moving files between two places, use a [file explorer tab](/guide/sftp) split into two panes.

---

**Related:** [Opening files](/guide/opening-files) · [The editor](/guide/editor) · [File explorer & SFTP](/guide/sftp)
