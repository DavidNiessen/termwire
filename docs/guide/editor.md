---
title: The editor
description: Termwire's built-in editor — code with syntax highlighting and language servers, Markdown with live preview, images, video, audio, PDF, tables and hex, for files on this device and on your servers.
---

# The editor

Termwire has a full code editor built in, based on [Monaco](https://microsoft.github.io/monaco-editor/), the editor of VS Code. It opens files on this device and on any host you can reach over SSH, so you can fix a config file on a server without leaving the terminal or setting up a remote workspace.

## Opening files

- **From the terminal**: <kbd>Ctrl</kbd>+click (<kbd>⌘</kbd>+click on macOS) a file name in the output of `ls`, a compiler error such as `src/main.rs:12:5`, a stack trace or `git status`. See [Opening files from the terminal](#opening-files-from-the-terminal).
- **With `tw`**: run `tw open notes.md` in a terminal with shell integration.
- **From the [Files tab](./files.md) and [SFTP](./sftp.md)**: double-click a file (or choose **Open with system app** to use another program; **Settings → Editor → Open files with** sets the default).
- **By drag and drop**: drop files from Explorer, Finder or your file manager onto an editor tab; a dropped folder becomes the tab's folder if it has none.
- **From the command palette** (<kbd>Mod</kbd>+<kbd>K</kbd>): **Open file…**, **Open folder…**, **New file**, and your recent files (kept across restarts with **Reopen files after unlocking**).

An editor tab is rooted at a folder, shown in its **Explorer**. A file you open from a terminal goes to the editor tab whose folder holds it, or to a new one rooted at the terminal's working directory. Files from different hosts never share a tab.

## Opening files from the terminal

With shell integration, Termwire knows each terminal's working directory and resolves file names in its output on the machine the terminal runs on: this device for a local shell, or the server over the session's own SFTP channel for an SSH session (no second login). Only names of files that exist become links, so ordinary words are left alone.

Recognised forms include `path/to/file`, `~/file`, `./file`, `file:12`, `file:12:5`, `file(12,5)` (MSBuild, C#), `File "x.py", line 12` (Python) and bare names from the latest `ls` in that directory. A link opens the file at its line and column; a folder opens in an editor tab with that folder in the Explorer. In [command blocks](./terminal.md), names are resolved from the directory the command ran in.

**Settings → Editor → File names in terminals** chooses **Ctrl/⌘ + click** (the default), a plain **Click**, or **Off**.

### The `tw` command

Shell integration (bash, zsh, fish and PowerShell, locally and over SSH) adds a small command, `termwire-open`, and `tw` as a short name for it unless a `tw` command already exists:

| Command                      | What it does                                                           |
| ---------------------------- | ---------------------------------------------------------------------- |
| `tw FILE…` / `tw open FILE…` | Opens files in the editor; `FILE:LINE` and `FILE:LINE:COL` jump        |
| `tw --wait FILE…`            | Opens files and returns once you close them (see below)                |
| `tw folder [DIR]`            | Opens a folder (default: the current one) in an editor tab             |
| `tw files [DIR]`             | Shows a folder in the [Files tab](./files.md)                          |
| `tw diff A B`                | Compares two files side by side                                        |
| `tw log FILE…`               | Opens files in the [log viewer](#viewers), following them as they grow |

`tw` only prints a terminal escape sequence carrying the session's secret shell-integration token, so other programs' output cannot open files in Termwire, and it works the same over SSH: the files are opened on the server.

### From any shell or program

On this device, the `termwire` command opens files too, from any terminal, script or launcher:

```bash
termwire notes.md
```

```bash
termwire open src/main.rs:12:5 README.md
```

A file named on the command line always opens in the editor and is never run. A folder opens a terminal tab there (`termwire open DIR` opens it in an editor tab instead). If Termwire is not running, it starts; requests made while the vault is locked wait until you unlock it.

### Waiting for the file: Termwire as your `$EDITOR`

`termwire --wait FILE…` (or `-w`) opens the files and returns only once you have closed all of them, so programs that start an editor and wait for it can use Termwire:

```bash
git config --global core.editor "termwire --wait"
```

```bash
export EDITOR="termwire --wait" VISUAL="termwire --wait"
```

Files a program is waiting for show **A program is waiting for this file to be closed** with a **Done** button, which saves the file and closes it. Closing the tab, or locking the vault, lets the program go as well; <kbd>Ctrl</kbd>+<kbd>C</kbd> in the waiting terminal stops waiting.

In a terminal with shell integration, `tw --wait FILE…` does the same, also over SSH: run `tw --wait ~/.ssh/config` on a server to edit the file in Termwire and continue when you close it. Since `tw` is a shell function, programs that start an editor themselves (such as `git` on the server) cannot use it; they need a real command on that machine.

How it works: the waiting command creates an empty `termwire-wait-…` file in its machine's temp folder and returns when it is gone; Termwire deletes it (on that machine, over the session's SFTP channel for SSH) when the files are closed. Termwire only ever deletes files with that name.

## Editing

The editor has what you would expect from a modern IDE:

- **Syntax highlighting** for about 100 languages, detected from the file name, its first line (`#!/usr/bin/env python3`) or an Emacs/Vim modeline; pick another in the status bar.
- Multiple cursors, column selection, find and replace with regular expressions, folding, the minimap, bracket pair colours, sticky scroll and the **command palette of the editor** (<kbd>F1</kbd>).
- **Completion, hover, go to definition, rename and diagnostics** for TypeScript, JavaScript, JSON, CSS, SCSS, Less and HTML out of the box, and for many more languages with a [language server](#language-servers).
- **Document tabs** with an unsaved-changes dot, the folder next to the name when two open files share a name, preview tabs (a file opened with one click is replaced by the next until you edit it or double-click), drag to reorder or to another group, and **Split right** (<kbd>Mod</kbd>+<kbd>\\</kbd>) for up to four groups side by side.
- **Breadcrumbs** with the path and the symbols around the cursor (click one to go to it), and a **status bar** with the line and column, selection, indentation, encoding (UTF-8, UTF-8 with BOM, UTF-16 LE/BE, Windows 1252), line endings (LF/CRLF) and language. Click any of them to change it.
- **Quick open** (<kbd>Mod</kbd>+<kbd>P</kbd>): fuzzy search for files in the folder and recent files; add `:LINE` to jump to a line.
- **Find in files** (<kbd>Mod</kbd>+<kbd>Shift</kbd>+<kbd>F</kbd>): search the folder with case, whole word, regular expressions and include/exclude globs, and replace in the results. On this device, `.gitignore` is respected.
- **Snippets**: your [snippets](./snippets.md) are in the command palette under **Insert snippet** while a file is open; their `{{variables}}` become tab stops (<kbd>Tab</kbd> moves to the next one, the same variable fills in everywhere).
- **Outline** (in the sidebar): the classes, functions and variables of the file (from its language server, or the built-in TypeScript and JavaScript support) or the headings of a Markdown file, with the one at the cursor highlighted and a filter; click to go there. <kbd>Mod</kbd>+<kbd>Shift</kbd>+<kbd>O</kbd> in the editor jumps to a symbol too.
- **Problems** (<kbd>Mod</kbd>+<kbd>Shift</kbd>+<kbd>M</kbd>): the errors and warnings of every open file.
- **Terminal panel** (<kbd>Ctrl</kbd>+<kbd>&#96;</kbd>, also in the status bar): a terminal under the editors in the tab's folder — a local shell, or a new connection to the host for a folder on a server. Hide it and show it again without losing it, drag its top edge to resize, maximize it, or close its terminal. It belongs to the editor tab and closes with it.
- **Run in the terminal**: <kbd>F5</kbd> (or **Run File in Terminal** in the editor's right-click menu) saves the file and runs it in the terminal panel with its interpreter: `bash`, `python3`, `node`, `ruby`, `perl`, `php`, `lua`, `Rscript`, `go run`, `pwsh` and more. <kbd>Shift</kbd>+<kbd>F5</kbd> (**Run Selection in Terminal**) types the selected lines, or the cursor's line, into it. Files on a server run on that server.
- **Compare**: **Compare with saved file**, or **Select for compare** and **Compare with selected** in the Explorer. The comparison counts the changes, jumps between them, shows them side by side or inline, and can ignore changes in whitespace.

The Explorer creates, renames, moves (drag and drop) and deletes files and folders, copies paths, and opens a terminal in a folder.

### Saving

<kbd>Mod</kbd>+<kbd>S</kbd> saves, <kbd>Mod</kbd>+<kbd>Shift</kbd>+<kbd>S</kbd> saves as and <kbd>Mod</kbd>+<kbd>Alt</kbd>+<kbd>S</kbd> saves all. Files are written safely: to a temporary file next to the original that then replaces it, keeping its permissions, so an interrupted save never leaves a half-written file. This works the same on servers.

If another program changed the file since you opened it, Termwire notices (when the window gets focus and every few seconds while the file is visible): a file without unsaved changes reloads, and one with changes shows a warning where you can **Compare**, **Reload** or **Overwrite**. Saving over a file that changed is never silent.

**Settings → Editor** has **Auto save** (after a pause or when leaving the file), **Format on save**, **Trim trailing whitespace** and **End files with a newline**. Closing a tab or the window, switching vaults or locking the vault by hand with unsaved files asks first. An automatic lock (after inactivity or when the computer sleeps) does not wait: save before you step away.

**EditorConfig**: `.editorconfig` files in a file's folder and the folders above it (up to one with `root = true`) set its `indent_style`, `indent_size`, `tab_width`, `trim_trailing_whitespace` and `insert_final_newline`, and `end_of_line` for new, empty files; they win over the settings. They are read on the file's machine, so projects on servers follow theirs too.

Files larger than **Read-only above (MB)** (8 MB by default) open read-only to stay fast, text files over 64 MB open in the [log viewer](#viewers), and binary files in the hex viewer.

## Markdown

Markdown files open with a **live preview**: side by side with the source, the preview alone, or the source alone (<kbd>Mod</kbd>+<kbd>Shift</kbd>+<kbd>V</kbd> switches; **Settings → Editor → Markdown opens as** chooses the start). The preview follows GitHub-flavoured Markdown — tables, task lists, strikethrough — highlights code blocks, shows images next to the file, and scrolls with the source. Links open in your browser after asking.

The toolbar formats the selection: headings, bold, italic, strikethrough, inline code, lists, task lists, quotes, links, images, code blocks, tables and rules.

**Export as HTML** saves the document as a standalone web page (next to the file by default, on its machine), styled for light and dark mode, with relative images left pointing where they were.

## Viewers

Files that are not text open in a viewer; **Open as text** or **Show as hex** is always one click away.

| Files                                             | Viewer                                                                                                                                                                                                                                                                                                |
| ------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Images: PNG, JPEG, GIF, WebP, AVIF, BMP, ICO, SVG | Zoom, fit to window or width, actual size, rotate, background for transparency                                                                                                                                                                                                                        |
| Video: MP4, WebM, MOV, M4V, OGV, MKV              | The system's player (with full screen), speed and loop                                                                                                                                                                                                                                                |
| Audio: MP3, M4A, AAC, WAV, OGG, Opus, FLAC        | Player with speed and loop                                                                                                                                                                                                                                                                            |
| PDF                                               | Pages with zoom, page navigation, selectable text and search (highlighted hits, <kbd>Enter</kbd> for the next page with a hit)                                                                                                                                                                        |
| Tables: CSV, TSV                                  | Table with a header row, sorting by column and a row filter; double-click a cell to edit it (<kbd>Enter</kbd> and <kbd>Tab</kbd> move on), add rows, or insert and delete them from a row number's menu                                                                                               |
| Logs and other large text files                   | Opens at the end, loads earlier parts while you scroll up, **follows** the file as it grows (like `tail -f`, also on servers), filters lines and colours errors and warnings. Files too large for the editor open here read-only; **Follow as log** (in a file's ⋯ menu) opens any text file this way |
| Anything else that is not text                    | Hex view with offset navigation                                                                                                                                                                                                                                                                       |

Media from servers streams over the session's SFTP channel, with seeking. Which video and audio formats play depends on the system's web view: on Linux, the GStreamer plugins (for example `gst-libav`) add formats. SVG files are shown as images, so scripts in them never run.

### Editing images

**Edit image** (the pencil in the image viewer) opens PNG, JPEG, WebP, GIF, BMP, AVIF and ICO files for simple edits: **Rotate left/right**, **Flip horizontally/vertically**, **Crop** (drag a frame, move it or pull its corners; free or at 1:1, 4:3, 3:2, 16:9 or 9:16; <kbd>Enter</kbd> crops, <kbd>Esc</kbd> cancels) and **Resize** (with or without keeping the aspect ratio). <kbd>Mod</kbd>+<kbd>Z</kbd> and <kbd>Mod</kbd>+<kbd>Shift</kbd>+<kbd>Z</kbd> undo and redo the last twelve steps.

Save with **Save** or <kbd>Mod</kbd>+<kbd>S</kbd>, like any file: the edited image is written safely to the same file, on this device or on a server, and unsaved edits are asked about when you close the file. PNG, JPEG (with a white background for transparent areas) and WebP are written in their own format; for other formats use **Save as** with a `.png`, `.jpg` or `.webp` name. **Discard edits** goes back to the file as it is. Switching to another file keeps your edits until you come back. Images up to 64 MB and 64 megapixels can be edited.

## Language servers

On desktop, a **language server** installed on your computer adds completion, hover, signature help, go to definition, declaration, type definition and implementation, references, highlights, outline, rename, formatting, quick fixes, inlay hints and diagnostics for its language. Termwire knows these, and finds them on your `PATH`:

| Language                                                | Server (command)                                                                                                                             |
| ------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| Rust                                                    | `rust-analyzer`                                                                                                                              |
| TypeScript, JavaScript                                  | `typescript-language-server --stdio`                                                                                                         |
| Python                                                  | `pyright-langserver --stdio`, or `pylsp`                                                                                                     |
| Go                                                      | `gopls`                                                                                                                                      |
| C, C++                                                  | `clangd`                                                                                                                                     |
| Shell                                                   | `bash-language-server start`                                                                                                                 |
| YAML                                                    | `yaml-language-server --stdio`                                                                                                               |
| Lua                                                     | `lua-language-server`                                                                                                                        |
| Markdown                                                | `marksman server`                                                                                                                            |
| TOML                                                    | `taplo lsp stdio`                                                                                                                            |
| Java, C#, PHP, Ruby, Kotlin, Terraform, Zig, Dockerfile | `jdtls`, `csharp-ls`, `intelephense --stdio`, `ruby-lsp`, `kotlin-language-server`, `terraform-ls serve`, `zls`, `docker-langserver --stdio` |

A server starts for the project around a file: the closest folder with a marker such as `Cargo.toml`, `package.json`, `go.mod` or `pyproject.toml`. Language servers can run code from the project (build scripts, plugins), so the first time one could start in a folder, Termwire asks; after you **Trust and start**, it starts by itself in that folder and its subfolders. A server without open files stops after a minute.

The status bar shows the server of the current file and what it is doing; click it to **Restart**, **Stop** or **Show log**. **Settings → Editor → Language servers** turns servers on and off, changes their commands, adds servers of your own (any program that speaks LSP over standard input and output) and lists the trusted folders. These settings stay on the device and are never synced, because they name programs on this computer. Termwire only starts commands from this list, never one sent by the UI.

Language servers work on files on this device. Files on servers get the editor's built-in language features.

## Git

When the folder of an editor tab, or an open file, is in a git repository, the editor shows what changed, as in VS Code. It only reads: committing, staging and switching branches stay in the terminal.

- **Status bar**: the branch of the current file's repository (or the commit, when `HEAD` is detached), with the commits to pull (↓) and to push (↑) when the branch has an upstream. Click it to show the changes.
- **Explorer and document tabs**: changed files show a letter in their colour: **M** modified, **A** added, **U** untracked, **D** deleted, **R** renamed, **C** conflict. Folders with changes inside get a dot.
- **Gutter**: bars next to lines added (green) or changed (blue), and a triangle where lines were deleted, compared with the file's **staged version** (the index, which is the last commit unless you staged changes): what `git diff` shows. The marks follow your typing and update after saving.
- **Changes** view (<kbd>Mod</kbd>+<kbd>Shift</kbd>+<kbd>G</kbd>, or the branch icon in the sidebar): the changed files, as **Staged Changes** and **Changes**. Click a file to compare: a change that is not staged compares the staged version (left) with the file (right, which you can edit); a staged change compares the last commit with the staged version. Untracked files open as they are, and deleted files show their last version, read-only. The refresh button reads the status again.

The status is read when the tab shows, when the window gets focus, after a save, and every few seconds while the tab is visible (every ten seconds on servers). Files on a server use git on that server, over the connection that is already open (for a terminal session, the same one its files come from); git must be installed there.

Git runs read-only and without anything the repository could run on its own: no hooks, file system monitors, clean and smudge filters (such as Git LFS), diff drivers or text conversions, no network access (not even the on-demand downloads of a partial clone), no prompts and no pager, and it never takes the repository's lock. In repositories that rely on a clean filter, files may therefore show as modified. On this device, Termwire looks for `git` on your `PATH` (and in the usual install locations); on macOS it does not use the `/usr/bin/git` stub until the developer tools are installed.

## Settings

**Settings → Editor** also sets the font (by default the terminal's), size, line height and ligatures, the **syntax colours** (from the terminal theme or the app's palette), line numbers, word wrap, whitespace, the minimap, indentation guides, cursor animation, tab width and spaces, and **Reopen files after unlocking**, which remembers which files were open on this device (never their content). Editor tabs come back with their folders when you unlock.

## Keyboard shortcuts

See [Keyboard shortcuts → Editor](./keyboard-shortcuts.md#editor). All of them can be changed in **Settings → Shortcuts**; inside a file, the editor's own keys (such as <kbd>Mod</kbd>+<kbd>D</kbd> and <kbd>Mod</kbd>+<kbd>F</kbd>) come first.
