---
title: The editor
description: Termwire's built-in editor — code with syntax highlighting and language servers, Markdown with live preview, JSON and YAML as a tree, Jupyter notebooks, images, video, audio, PDF, tables, archives and hex, for files on this device and on your servers.
---

# The editor

Termwire has a code editor built in, based on [Monaco](https://microsoft.github.io/monaco-editor/), the editor of VS Code. It opens files on this device and on any host you can reach over SSH, so you can fix a config file on a server without leaving the terminal or setting up a remote workspace.

The editor is a pane next to your terminal rather than an IDE of its own: a file you open from a terminal opens as a [split](./workspaces.md) on the terminal's right, in the same tab. The folders (with a search field over them), source control, problems and the outline are views of the [project explorer](./files.md) on the left.

## Opening files

- **From the terminal**: <kbd>Ctrl</kbd>+click (<kbd>⌘</kbd>+click on macOS) a file name in the output of `ls`, a compiler error such as `src/main.rs:12:5`, a stack trace or `git status`. See [Opening files from the terminal](#opening-files-from-the-terminal).
- **With `tw`**: run `tw open notes.md` in a terminal with shell integration.
- **From the [project explorer](./files.md)**: click a file to look at it (a preview, replaced by the next file you click), double-click it to keep it open. **From a [file explorer](./sftp.md)**: double-click a file (or choose **Open with system app** to use another program; **Settings → Editor → Open files with** sets the default).
- **By drag and drop**: drop files from Explorer, Finder or your file manager onto an editor pane; a dropped folder becomes the pane's folder if it has none.
- **From your file manager**: once Termwire is the [default app](#termwire-as-the-default-app-for-files) for a type, double-click a file in Explorer, Finder or your Linux file manager.
- **From the command palette** (<kbd>Mod</kbd>+<kbd>K</kbd>): **Open file…**, **New file**, and your recent files (kept across restarts with **Reopen files after unlocking**). **Open folder…** shows a folder in the project explorer.

### Where a file opens

A file opens where you are:

1. In the **editor pane you are in**, or the editor pane of the split you are in (the one you used last).
2. Otherwise **beside the terminal or file explorer you are in**: the pane is split and an editor pane opens on its right, in the same tab. Its folder is the terminal's working directory (or the folder the file explorer shows) when the file is inside it, else the file's folder.
3. Otherwise (the Home tab, settings, logs, `termwire FILE` from another program, or a split that is full) in an **editor tab of its own**: the one whose folder holds the file, or a new one.

A file that is open already in that pane is shown again (at the line asked for). Files from different hosts can share a pane: each file remembers where it lives.

## Editor panes

An editor pane shows one file at a time. With one file its header shows the file's name in the middle, as other panes do; with several, the header shows their tabs, left-aligned: click to switch, middle-click or **×** to close, double-click a preview (its name in italics) to keep it, and drag to reorder. An unsaved file shows a dot. When the last file of a pane closes, the pane closes; an editor tab on its own closes with its last file.

At the right of the header, the pane's menu (**⋮**) has:

- **Close saved** and **Close all**.
- **Split right** / **Split down** (the same file in a second editor pane, <kbd>Mod</kbd>+<kbd>\\</kbd>), and **Split right with terminal** / **Split down with terminal**.
- **Maximize pane** / **Restore panes** and **Move to new tab**, in a split.
- **Copy path**, **Copy relative path** (to the pane's folder), **Reveal in project explorer** (opens the explorer on the file), and **Show in file explorer**.
- **Compare with saved file**, **Compare with clipboard**, **Compare with file…**, **File History**, and the other ways to show the file (**Open as text**, **Follow as log**, the fitting viewer).

and then **×**, which closes the pane, asking about unsaved files first. As with every pane, the split, maximize and menu buttons show when you hover the header; drag the header to move the pane elsewhere in the tab or onto the tab bar, and double-click it to maximize the pane.

**Dragging a file's tab** moves the file:

- onto the **tab bar**: it becomes an **editor tab of its own**, where you drop it;
- onto **another editor pane** (its header or its middle): it moves there;
- onto the **edge of any pane**: a new editor pane opens on that side with the file.

A slim **status line** at the foot of each editor pane shows the language (click to change it), the line and column, the selection, indentation, encoding (UTF-8, UTF-8 with BOM, UTF-16 LE/BE, Windows 1252) and line endings (LF/CRLF); click any of them to change it. It also shows the file's [language server](#language-servers), or — when a server for the language is known but not installed — **Enable** _Language_ **support**, which [installs it](#enabling-language-support) with one click.

## Opening files from the terminal

With shell integration, Termwire knows each terminal's working directory and resolves file names in its output on the machine the terminal runs on: this device for a local shell, or the server over the session's own SFTP channel for an SSH session (no second login). Only names of files that exist become links, so ordinary words are left alone.

Recognised forms include `path/to/file`, `~/file`, `./file`, `file:12`, `file:12:5`, `file(12,5)` (MSBuild, C#), `File "x.py", line 12` (Python) and bare names from the latest `ls` in that directory. A link opens the file at its line and column, beside the terminal (see [Where a file opens](#where-a-file-opens)); a folder opens in the project explorer. In [command blocks](./terminal.md), names are resolved from the directory the command ran in.

**Settings → Editor → File names in terminals** chooses **Ctrl/⌘ + click** (the default), a plain **Click**, or **Off**.

### The `tw` command

Shell integration (bash, zsh, fish and PowerShell, locally and over SSH) adds a small command, `termwire-open`, and `tw` as a short name for it unless another `tw` command already exists. The `tw` that the Linux packages install for `termwire` does not count, so `tw` works the same on every system:

| Command                      | What it does                                                           |
| ---------------------------- | ---------------------------------------------------------------------- |
| `tw FILE…` / `tw open FILE…` | Opens files in the editor; `FILE:LINE` and `FILE:LINE:COL` jump        |
| `tw --wait FILE…`            | Opens files and returns once you close them (see below)                |
| `tw folder [DIR]`            | Shows a folder (default: the current one) in the project explorer      |
| `tw files [DIR]`             | Shows a folder in the [project explorer](./files.md)                   |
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

A file named on the command line always opens in the editor, in an editor tab of its own, and is never run. A folder opens a terminal tab there (`termwire open DIR` shows it in the project explorer, or in a file explorer tab). If Termwire is not running, it starts; requests made while the vault is locked wait until you unlock it.

### Waiting for the file: Termwire as your `$EDITOR`

`termwire --wait FILE…` (or `-w`) opens the files and returns only once you have closed all of them, so programs that start an editor and wait for it can use Termwire:

```bash
git config --global core.editor "termwire --wait"
```

```bash
export EDITOR="termwire --wait" VISUAL="termwire --wait"
```

Files a program is waiting for show **A program is waiting for this file to be closed** with a **Done** button, which saves the file and closes it. Closing the file's editor pane, or locking the vault, lets the program go as well; <kbd>Ctrl</kbd>+<kbd>C</kbd> in the waiting terminal stops waiting.

In a terminal with shell integration, `tw --wait FILE…` does the same, also over SSH: run `tw --wait ~/.ssh/config` on a server to edit the file in Termwire and continue when you close it. Since `tw` is a shell function, programs that start an editor themselves (such as `git` on the server) cannot use it; they need a real command on that machine.

How it works: the waiting command creates an empty `termwire-wait-…` file in its machine's temp folder and returns when it is gone; Termwire deletes it (on that machine, over the session's SFTP channel for SSH) when the files are closed. Termwire only ever deletes files with that name.

## Editing

The editor has what you would expect from a modern IDE:

- **Syntax highlighting** for about 100 languages, detected from the file name, its first line (`#!/usr/bin/env python3`) or an Emacs/Vim modeline; pick another in the status line.
- Multiple cursors, column selection, find and replace with regular expressions, folding, the minimap, bracket pair colours, sticky scroll and the **command palette of the editor** (<kbd>F1</kbd>). The app's shortcuts work in the editor too (<kbd>Mod</kbd>+<kbd>K</kbd> is the app's command palette, so the editor has no <kbd>Mod</kbd>+<kbd>K</kbd> chords); see [Keyboard shortcuts](./keyboard-shortcuts.md#editor) for the keys the editor keeps.
- **Completion, hover, go to definition, rename and diagnostics** for TypeScript, JavaScript, JSON, CSS, SCSS, Less and HTML out of the box, and for many more languages with a [language server](#language-servers).
- **File tabs** in the pane's header, with an unsaved-changes dot, the folder next to the name when two open files share a name, and preview tabs (see [Editor panes](#editor-panes)). The same file can show in several panes (**Split right**, <kbd>Mod</kbd>+<kbd>\\</kbd>): an edit in one shows in the others.
- **Quick open** (<kbd>Mod</kbd>+<kbd>P</kbd>): fuzzy search for files in the pane's folder and recent files; add `:LINE` to jump to a line.
- **Find in files** (<kbd>Mod</kbd>+<kbd>Shift</kbd>+<kbd>F</kbd>) puts the keyboard in the [search field](./files.md#search) above the project explorer's files: it finds file names, and searches the contents of the folder with case, whole word, regular expressions and include/exclude globs, and replace in the results. On this device, `.gitignore` is respected.
- **Snippets**: your [snippets](./snippets.md) are in the command palette under **Insert snippet** while a file is open; their `{{variables}}` become tab stops (<kbd>Tab</kbd> moves to the next one, the same variable fills in everywhere).
- **Outline** (a view of the project explorer): the classes, functions and variables of the file (from its language server, or the built-in TypeScript and JavaScript support) or the headings of a Markdown file, with the one at the cursor highlighted and a filter; click to go there. <kbd>Mod</kbd>+<kbd>Shift</kbd>+<kbd>O</kbd> in the editor jumps to a symbol too.
- **Problems** (<kbd>Mod</kbd>+<kbd>Shift</kbd>+<kbd>M</kbd>): a view of the project explorer with the errors and warnings of every open file; its icon counts them.
- **A terminal beside the editor** (<kbd>Ctrl</kbd>+<kbd>&#96;</kbd>): moves to the terminal of the editor's split, or, if it has none, splits the editor pane and opens a terminal below it in the editor's folder — a local shell, or a new connection to the host for a folder on a server. It is a pane like any other: resize, maximize, move or close it.
- **Run in the terminal**: <kbd>F5</kbd> (or **Run File in Terminal** in the editor's right-click menu) saves the file and runs it in that terminal with its interpreter: `bash`, `python3`, `node`, `ruby`, `perl`, `php`, `lua`, `Rscript`, `go run`, `pwsh` and more. <kbd>Shift</kbd>+<kbd>F5</kbd> (**Run Selection in Terminal**) types the selected lines, or the cursor's line, into it. Files on a server run on that server.
- **Run task** (<kbd>Mod</kbd>+<kbd>Shift</kbd>+<kbd>F5</kbd>, or in the command palette) lists the tasks of the pane's folder and runs the one you pick in the terminal beside the editor: `package.json` scripts (with `npm`, `pnpm`, `yarn` or `bun`, from the lock file), `deno.json` tasks, `composer.json` scripts, `Makefile` targets, `justfile` recipes, and the usual commands of Cargo, Go, Gradle, Maven, CMake and Docker Compose projects. The task run last comes first. Folders on a server get their tasks run on that server.
- **Local AI** (optional, off by default): **Ask AI** (<kbd>Mod</kbd>+<kbd>I</kbd>, or in the right-click menu and the command palette) rewrites the selection or writes code at the cursor from an instruction, **Explain with AI** explains the selection, and **Fix with AI** (a quick fix of an error, and in **Problems**) proposes a fix. The model runs on your device; every proposal is shown as a change to **Accept** (one undo step) or **Discard**, and nothing is applied on its own. See [Local AI → In the editor](./local-ai.md#in-the-editor).
- **Compare**: **Compare with saved file**, **Compare with clipboard** (the copied text on the left), **Compare with file…**, or **Select for compare** and **Compare with selected** in the project explorer. The comparison counts the changes, jumps between them, shows them side by side or inline, and can ignore changes in whitespace.

The [project explorer](./files.md) creates, renames, moves (drag and drop) and deletes files and folders, copies paths, and opens a terminal in a folder.

### Emmet

In HTML (also PHP, Vue, Svelte, XML…) and CSS, SCSS and Less files, Emmet abbreviations show up as completions: type `ul.hosts>li*3` or `div#main>p.lead` (or `m10`, `df` in CSS) and press <kbd>Enter</kbd> or <kbd>Tab</kbd> to expand them. Turn it off with **Settings → Editor → Emmet**.

### Vim key bindings

Set **Settings → Editor → Key bindings** to **Vim** to edit with Vim's keys: normal, insert, visual (also line and block) and replace modes, motions, operators and text objects, counts, registers, macros, marks, `.` to repeat, and `/` and `?` search. A status line under the editor shows the mode, the keys typed so far and the `:` command line. These commands act on the editor's files:

| Command                 | Does                                                                   |
| ----------------------- | ---------------------------------------------------------------------- |
| `:w`                    | Save the file                                                          |
| `:wa`                   | Save all open files                                                    |
| `:q`                    | Close the file (asks about unsaved changes)                            |
| `:wq`, `:x`             | Save and close                                                         |
| `:e <file>`             | Open a file, relative to the pane's folder (or the current file's one) |
| `:s`, `:%s/a/b/g`, `:g` | Substitute and global commands, as in Vim                              |

App shortcuts such as <kbd>Mod</kbd>+<kbd>K</kbd> (command palette) and <kbd>Mod</kbd>+<kbd>P</kbd> (go to file) keep working, but Vim keeps its control keys: <kbd>Ctrl</kbd>+<kbd>R</kbd>, <kbd>O</kbd>, <kbd>I</kbd>, <kbd>V</kbd>, <kbd>D</kbd>, <kbd>U</kbd>, <kbd>F</kbd>, <kbd>B</kbd>, <kbd>E</kbd>, <kbd>Y</kbd>, <kbd>A</kbd>, <kbd>X</kbd> and <kbd>[</kbd> (so on Windows and Linux, open a file, toggle the project explorer and ask the AI from the command palette). Change shortcuts in **Settings → Keyboard shortcuts** if you want more keys for Vim.

### Saving

<kbd>Mod</kbd>+<kbd>S</kbd> saves, <kbd>Mod</kbd>+<kbd>Shift</kbd>+<kbd>S</kbd> saves as and <kbd>Mod</kbd>+<kbd>Alt</kbd>+<kbd>S</kbd> saves all. Files are written safely: to a temporary file next to the original that then replaces it, keeping its permissions, so an interrupted save never leaves a half-written file. This works the same on servers.

If another program changed the file since you opened it, Termwire notices (when the window gets focus and every few seconds while the file is visible): a file without unsaved changes reloads, and one with changes shows a warning where you can **Compare**, **Reload** or **Overwrite**. Saving over a file that changed is never silent.

**Auto save** is on, as in IntelliJ: a file is saved a moment after you stop typing (1 second; 3 seconds or more for files on servers, so typing does not send a write per pause), and whenever you leave it: for another file or pane, a terminal, another tab or another app. Open files are also saved before **Run File** (<kbd>F5</kbd>) or a task runs, before git stages, commits, discards or switches branches, before a file or pane closes and before the vault locks (a lock after inactivity waits up to 3 seconds for it; one when the computer sleeps cannot wait). So the dot of unsaved changes on a tab only shows for a moment, and undo still goes back past saves.

Auto save never saves new files that have no path yet, read-only files, the hex and image editors, files that changed on disk (the **Compare** / **Reload** / **Overwrite** warning decides), deleted files and files that need **Save with sudo**. If an auto save fails (a server went away, no permission), it says so once and that file waits for you to save it with <kbd>Mod</kbd>+<kbd>S</kbd>; then auto save picks it up again. For these, closing a pane, a tab or the window, switching vaults or locking the vault by hand still asks about unsaved changes.

Auto saves never format the file, so code does not move under the cursor; **Format on save** runs when you save yourself (<kbd>Mod</kbd>+<kbd>S</kbd>, **Save all**, **Run File**). **Trim trailing whitespace** and **End files with a newline** apply when you leave a file, but not to the lines with a cursor, and not while you only pause typing.

**Settings → Editor → Auto save** chooses **After a pause** (the default), **When leaving the file** (no saves while you pause typing) or **Off** (nothing saves itself; unsaved files are asked about, and an automatic lock does not wait for them). **Pause (milliseconds)** sets the pause. The same card has **Format on save**, **Trim trailing whitespace** and **End files with a newline**.

**EditorConfig**: `.editorconfig` files in a file's folder and the folders above it (up to one with `root = true`) set its `indent_style`, `indent_size`, `tab_width`, `trim_trailing_whitespace` and `insert_final_newline`, and `end_of_line` for new, empty files; they win over the settings. They are read on the file's machine, so projects on servers follow theirs too.

Files larger than **Read-only above (MB)** (8 MB by default) open read-only to stay fast, text files over 64 MB open in the [log viewer](#viewers), and binary files in the hex viewer.

**Save with sudo**: when a file may not be written (`/etc/hosts`, a server's config), the error offers **Save with sudo**. The text goes to a private temporary folder, and `sudo tee` in a terminal beside the editor copies it over the file, which keeps its owner and permissions; type your password there. The document counts as saved once the file holds your text, and the temporary folder is removed either way. On Linux, macOS and servers.

## Markdown

Markdown files open with a **live preview**: side by side with the source, the preview alone, or the source alone (<kbd>Mod</kbd>+<kbd>Shift</kbd>+<kbd>V</kbd> switches; **Settings → Editor → Markdown opens as** chooses the start). The preview follows GitHub-flavoured Markdown — tables, task lists, strikethrough — highlights code blocks, shows images next to the file, and scrolls with the source. Links open in your browser after asking.

The toolbar formats the selection: headings, bold, italic, strikethrough, inline code, lists, task lists, quotes, links, images, code blocks, tables and rules.

**Paste an image** (a screenshot, or an image copied from a web page) into a Markdown file and it is saved in an `images` folder next to the file, on this device or on the server, as `<file>-<date>-<time>.png`, with a link to it inserted at the cursor. Save the file once first if it is new.

**Export as HTML** saves the document as a standalone web page (next to the file by default, on its machine), styled for light and dark mode, with relative images left pointing where they were.

## JSON and YAML

JSON, JSON Lines (`.jsonl`, `.ndjson`) and YAML files open in the editor with a **Source · Split · Tree** switch above them (<kbd>Mod</kbd>+<kbd>Shift</kbd>+<kbd>V</kbd> cycles through it, as for Markdown). The **tree** shows the document's structure:

- Objects and lists fold open and closed, with the number of keys or items next to them; values are coloured by type (strings, numbers, booleans, `null`). Small files open two levels deep, large ones at the top level; **Expand all** and **Collapse all** are next to the filter.
- **Filter keys and values** shows only the paths to the nodes whose key or value contains the text, with the matches marked and counted.
- Each node's menu (right-click, or the ⋯ at the end of its row) has **Copy path** as JSONPath (`$.hosts[1].name`, `$['key with spaces']`), **Copy jq path** (`.hosts[1].name`, `.["key with spaces"]`), **Copy value** (a string as it is, anything else as JSON) and **Reveal in editor**. The path of the selected node is shown below the tree.
- Clicking a node in the split view selects it in the text; <kbd>Enter</kbd> (or **Reveal in editor**) jumps there from the tree alone. The arrow keys move through the tree and fold and unfold nodes.
- The tree follows the text as you type. While the text does not parse, a banner gives the error with its line and column (**Go to error** puts the cursor there) and the tree keeps the last version that did.
- JSON is read leniently: comments and trailing commas are fine (JSONC), `.json5` files may also use single quotes, unquoted keys, hexadecimal numbers and `Infinity`. JSON Lines files show as a list of their records. A YAML file with several documents (`---`) shows them as a list; aliases show as `*name`. Large integers keep all their digits.
- Only the rows on screen are drawn, so files of several megabytes stay smooth.

The command palette (and the wand in the toolbar) rewrites a data file, each as one step you can undo:

| Command         | What it does                                                                                                                                                                      |
| --------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Format JSON** | Indents the JSON with the file's indentation. JSON with comments is formatted by the editor's own JSON formatter, which keeps them (this is also what **Format document** does)   |
| **Minify JSON** | Writes the JSON on one line (JSON Lines: each record on its line) without spaces or comments                                                                                      |
| **Sort keys**   | Sorts the keys of every object alphabetically. JSON is written anew (without comments); YAML keeps its comments, the file's header comment on top and each entry's with the entry |

**Show data tree** in the palette opens the split view. TOML files have no tree.

## Jupyter notebooks

Notebooks (`.ipynb`) open read-only in the **notebook viewer**: Markdown cells rendered like the [Markdown preview](#markdown) (with their attached images), code cells highlighted in the notebook's language with their execution counts (`In [3]:`), and their outputs:

- streams and plain text (standard error tinted), with terminal colours shown and other escape codes removed;
- images (PNG, JPEG, GIF, WebP, SVG — SVG as an image, so scripts in it never run);
- HTML outputs, such as pandas tables, sanitised: scripts, styles, frames, forms and event handlers are removed, and images load only when they are embedded in the notebook;
- Markdown and JSON outputs;
- errors with their tracebacks in colour.

Cells are drawn in batches as you scroll, so large notebooks open quickly, and very long outputs are cut with a button to show all. The **JSON** switch shows the notebook's JSON in the editor (with the [data tree](#json-and-yaml)); edits there show up in the notebook view. **Open as text** in the ⋯ menu opens the file as plain JSON. Notebooks cannot be run.

## Viewers

Files that are not text open in a viewer; **Open as text** or **Show as hex** is always one click away.

| Files                                                                                           | Viewer                                                                                                                                                                                                                                                                                                |
| ----------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Images: PNG, JPEG, GIF, WebP, AVIF, BMP, ICO, SVG                                               | Zoom, fit to window or width, actual size, rotate, background for transparency                                                                                                                                                                                                                        |
| Video: MP4, WebM, MOV, M4V, OGV, MKV                                                            | The system's player (with full screen), speed and loop                                                                                                                                                                                                                                                |
| Audio: MP3, M4A, AAC, WAV, OGG, Opus, FLAC                                                      | Player with speed and loop                                                                                                                                                                                                                                                                            |
| PDF                                                                                             | Pages with zoom, page navigation, selectable text and search (highlighted hits, <kbd>Enter</kbd> for the next page with a hit)                                                                                                                                                                        |
| Jupyter notebooks (`.ipynb`)                                                                    | Cells and outputs, read-only (see [Jupyter notebooks](#jupyter-notebooks))                                                                                                                                                                                                                            |
| Tables: CSV, TSV                                                                                | Table with a header row, sorting by column and a row filter; double-click a cell to edit it (<kbd>Enter</kbd> and <kbd>Tab</kbd> move on), add rows, or insert and delete them from a row number's menu                                                                                               |
| Logs and other large text files                                                                 | Opens at the end, loads earlier parts while you scroll up, **follows** the file as it grows (like `tail -f`, also on servers), filters lines and colours errors and warnings. Files too large for the editor open here read-only; **Follow as log** (in a file's ⋯ menu) opens any text file this way |
| Archives: ZIP (and JAR, WAR, APK, AAB, IPA, WHL, NuPkg, VSIX, XPI, EPUB), TAR, TAR.GZ / TGZ, GZ | The entries as a tree: name, size, packed size and date, sorting by column, a filter, folders that open and close, and a summary. Double-click a file (or <kbd>Enter</kbd>) to open it read-only; **Extract all…** and **Extract selected…** unpack into a folder (see [Archives](#archives))         |
| Anything else that is not text                                                                  | Hex editor (see below)                                                                                                                                                                                                                                                                                |

Media from servers streams over the session's SFTP channel, with seeking. Which video and audio formats play depends on the system's web view: on Linux, the GStreamer plugins (for example `gst-libav`) add formats. SVG files are shown as images, so scripts in them never run.

### Archives

Opening a `.zip` (or a format built on zip: `.jar`, `.war`, `.ear`, `.aar`, `.apk`, `.aab`, `.ipa`, `.whl`, `.nupkg`, `.vsix`, `.xpi`, `.epub`), a `.tar`, `.tar.gz` / `.tgz` / `.crate`, or a single `.gz` file shows what is inside instead of the bytes. The format is recognised from the content, so a misnamed archive still opens; `.tar.bz2`, `.tar.xz`, `.tar.zst`, `.7z` and `.rar` show in the hex view. **Open in hex view** (in the ⋯ menu) shows any archive's bytes.

- **Browse**: click a folder's arrow or double-click it; <kbd>←</kbd> and <kbd>→</kbd> close and open folders, <kbd>↑</kbd> and <kbd>↓</kbd> move, <kbd>Shift</kbd> or <kbd>Mod</kbd> + click select several entries. The filter matches anywhere in an entry's path and opens the folders on the way. Click a column to sort by it.
- **Open an entry**: double-click a file or press <kbd>Enter</kbd>. It opens read-only in a document of its own, titled `archive.zip › path/in/archive`: text in the editor with its language detected, Markdown and tables in their viewers, images, video, audio and PDFs in theirs, anything else as hex. Entries up to 32 MB open this way; extract larger ones.
- **Extract**: **Extract all…** or **Extract selected…** (also in an entry's right-click menu) unpack into a folder on the same computer or server as the archive. On this device you pick the folder; on a server you type its path (a folder named after the archive is suggested, and created if missing). Progress shows in a notification. Files that already exist are kept unless you choose **Replace** when asked.

Archives are treated as untrusted: entries whose names would land outside the destination folder (`../`, absolute paths, drive letters) are marked with a warning and never extracted; symbolic and hard links and special files are skipped, and nothing is written through a symbolic link already in the destination folder. Extraction stops at 100 000 entries, 4 GB per file and 8 GB in all (less for small archives that unpack to more than a thousand times their size), counting the bytes that actually come out, so a "zip bomb" stops early. Encrypted zip entries and compression methods other than _stored_ and _deflate_ are reported as not supported. Archives on servers are copied to a private temporary file on this device to be read (up to 1 GB; deleted when the vault locks).

### Editing images

**Edit image** (the pencil in the image viewer) opens PNG, JPEG, WebP, GIF, BMP, AVIF and ICO files for simple edits: **Rotate left/right**, **Flip horizontally/vertically**, **Crop** (drag a frame, move it or pull its corners; free or at 1:1, 4:3, 3:2, 16:9 or 9:16; <kbd>Enter</kbd> crops, <kbd>Esc</kbd> cancels) and **Resize** (with or without keeping the aspect ratio). <kbd>Mod</kbd>+<kbd>Z</kbd> and <kbd>Mod</kbd>+<kbd>Shift</kbd>+<kbd>Z</kbd> undo and redo the last twelve steps.

Save with **Save** or <kbd>Mod</kbd>+<kbd>S</kbd>, like any file: the edited image is written safely to the same file, on this device or on a server, and unsaved edits are asked about when you close the file. PNG, JPEG (with a white background for transparent areas) and WebP are written in their own format; for other formats use **Save as** with a `.png`, `.jpg` or `.webp` name. **Discard edits** goes back to the file as it is. Switching to another file keeps your edits until you come back. Images up to 64 MB and 64 megapixels can be edited.

### Hex editor

Binary files open in the hex editor: offsets, bytes in hex and the same bytes as text, 16 to a row. Only the rows on screen are read, so files of any size open at once.

- **Move** with the mouse or the arrow keys, <kbd>Page Up</kbd>/<kbd>Page Down</kbd>, <kbd>Home</kbd>/<kbd>End</kbd> (row) and <kbd>Mod</kbd>+<kbd>Home</kbd>/<kbd>End</kbd> (file); hold <kbd>Shift</kbd> (or drag) to select. <kbd>Tab</kbd> switches between the hex and the text column. **Go to offset** takes decimal or `0x…` hex.
- **Data inspector**: the bar at the bottom reads the bytes at the cursor as binary, signed and unsigned 8-, 16-, 32- and 64-bit integers, 32- and 64-bit floats and a UTF-8 character; **LE**/**BE** switches the byte order.
- **Find bytes**: hex such as `de ad be ef` (also `0xDEADBEEF` or `de:ad`), or text with the hex button turned off. <kbd>Enter</kbd> selects the next match, from the cursor on, wrapping around at the end.
- **Edit** files up to 48 MB: type hex digits in the hex column or characters in the text column to overwrite bytes (the file keeps its size). <kbd>Mod</kbd>+<kbd>C</kbd> copies the selection (as hex, or as text from the text column), <kbd>Mod</kbd>+<kbd>V</kbd> overwrites from the cursor, <kbd>Mod</kbd>+<kbd>Z</kbd> and <kbd>Mod</kbd>+<kbd>Y</kbd> undo and redo. Changed bytes are highlighted; **Save** writes them safely, on this device or on a server, and **Discard changes** goes back to the file.

## Language servers

On desktop, a **language server** adds completion, hover, signature help, go to definition, declaration, type definition and implementation, references, highlights, outline, rename, formatting, quick fixes, inlay hints and diagnostics for its language. Termwire knows these servers. Most of them it can install for you, into its own folder; the others come with a toolchain you install yourself, and Termwire finds them on your `PATH`:

| Language               | Server (command)                                         | Installed by                             |
| ---------------------- | -------------------------------------------------------- | ---------------------------------------- |
| Rust                   | rust-analyzer (`rust-analyzer`)                          | Termwire, or yours                       |
| TypeScript, JavaScript | typescript-language-server (`--stdio`) with TypeScript   | Termwire (on its Node.js), or yours      |
| Python                 | Pyright (`pyright-langserver --stdio`)                   | Termwire (on its Node.js), or yours      |
| Python                 | python-lsp-server (`pylsp`)                              | you (needs Python)                       |
| Go                     | gopls (`gopls`)                                          | you (needs Go)                           |
| C, C++, Objective-C    | clangd (`clangd`)                                        | Termwire (not on Linux on Arm), or yours |
| Shell                  | bash-language-server (`start`)                           | Termwire (on its Node.js), or yours      |
| YAML                   | yaml-language-server (`--stdio`)                         | Termwire (on its Node.js), or yours      |
| Lua                    | lua-language-server                                      | Termwire, or yours                       |
| Markdown               | Marksman (`marksman server`)                             | Termwire, or yours                       |
| TOML                   | Taplo (`taplo lsp stdio`)                                | Termwire, or yours                       |
| PHP                    | Intelephense (`--stdio`)                                 | Termwire (on its Node.js), or yours      |
| Terraform              | terraform-ls (`serve`)                                   | Termwire, or yours                       |
| Dockerfile             | dockerfile-language-server (`docker-langserver --stdio`) | Termwire (on its Node.js), or yours      |
| Java, Kotlin           | jdtls, kotlin-language-server                            | you (needs Java)                         |
| C#                     | csharp-ls                                                | you (needs .NET)                         |
| Ruby                   | Ruby LSP (`ruby-lsp`)                                    | you (needs Ruby)                         |
| Zig                    | zls                                                      | you (needs Zig)                          |

A server starts for the project around a file: the closest folder with a marker such as `Cargo.toml`, `package.json`, `go.mod` or `pyproject.toml`. Language servers can run code from the project (build scripts, plugins), so the first time one could start in a folder, Termwire asks; after you **Trust and start**, it starts by itself in that folder and its subfolders. A server without open files stops after a minute.

The editor pane's status line shows the server of the current file and what it is doing; click it to **Restart**, **Stop** or **Show log**. **Settings → Editor → Language servers** shows where each server comes from, installs, updates and removes Termwire's copies, turns servers on and off, changes their commands, adds servers of your own (any program that speaks LSP over standard input and output) and lists the trusted folders. These settings stay on the device and are never synced, because they name programs on this computer. Termwire only starts commands from this list, never one sent by the UI.

Language servers work on files on this device. Files on servers get the editor's built-in language features.

### Enabling language support

When a file's language has a server Termwire can install, the status line shows **Enable** _Language_ **support** (for example **Enable TypeScript support**). Nothing is downloaded until you click it. Then:

1. The status line shows the progress (**Installing TypeScript support… 42%**); **×** stops it, and what was already downloaded is kept for the next try.
2. Termwire installs the server into its own folder — never system-wide, and it never touches your own Node.js, npm or `PATH`.
3. The server starts for the file. If its folder is not trusted yet, Termwire asks first.

If the install fails, a message says why, with **Retry**. **Settings → Editor → Language servers** does the same with **Install**, shows **Update** when a newer version comes with Termwire, and **Remove**; it shows the space each server uses, and **Remove all managed servers** deletes everything Termwire installed.

How Termwire installs a server:

- **Single programs** (rust-analyzer, clangd, lua-language-server, Marksman, Taplo, terraform-ls) are downloaded from the project's GitHub releases (terraform-ls from `releases.hashicorp.com`). Each download is pinned in Termwire to an exact version, size and SHA-256 for your system; anything else is refused. Archives are unpacked without links and without paths that would leave the folder.
- **Node-based servers** (TypeScript, Pyright, bash-language-server, yaml-language-server, Intelephense, dockerfile-language-server) run on a **Node.js** that Termwire installs for them: an LTS version pinned with the SHA-256 from `nodejs.org`, installed once, with the first of these servers. The server's npm packages are installed with that Node's npm from a **lockfile that ships with Termwire**, which pins every package to an exact version and its integrity hash: `npm ci --ignore-scripts` from `registry.npmjs.org` only, with an empty npm configuration (your `.npmrc` is not read), and no install scripts.
- An install is unpacked into a temporary folder, checked, and only then moved into place, so a server is either fully installed or not at all; an update replaces the old version only once the new one is complete.

Everything lives in Termwire's data folder, under `lsp/` (`lsp/<server>/<version>/`, and the Node.js runtime in `lsp/node/<version>/`).

### Your own installation

A server installed by Termwire is started first. Otherwise Termwire looks for the server's command on the `PATH` it started with; if you changed a server's command in **Settings → Editor → Language servers** (the pencil), that command is always used. The settings show which one runs: **Installed by Termwire**, **On PATH** or **Your command**.

For servers Termwire does not install, the status line shows **Language support is not enabled · Needs** _toolchain_ (for example **Needs Go**). Click it, or **Use your own** in the settings, for:

- The usual **install command** for your system (for Go `go install golang.org/x/tools/gopls@latest`), with a button to copy it. Termwire never runs it for you.
- **Run in terminal** types the command in a terminal below the editor pane (the split's terminal, if it has one) and gives it the keyboard; press <kbd>Enter</kbd> to run it.
- **Install page** opens the server's install instructions, for servers without a command for your system.
- **Language server settings** opens **Settings → Editor → Language servers**, to point Termwire at a server installed elsewhere.
- **Check again** looks for the server now.

Termwire also looks for the server again when the window gets the focus back, and every few seconds for a while after **Run in terminal**; once it is found, the server starts for your file (in a folder you trust, after asking).

## Git

When the project explorer's folder, or an open file, is in a git repository, Termwire shows what changed, as in VS Code, and lets you stage, discard and commit changes and switch branches. Merging, pulling and pushing stay in the terminal.

- **Project explorer and file tabs**: changed files show a letter in their colour: **M** modified, **A** added, **U** untracked, **D** deleted, **R** renamed, **C** conflict. Folders with changes inside get a dot.
- **Gutter**: bars next to lines added (green) or changed (blue), and a triangle where lines were deleted, compared with the file's **staged version** (the index, which is the last commit unless you staged changes): what `git diff` shows. The marks follow your typing and update after saving.
- **Source control** view of the project explorer (<kbd>Mod</kbd>+<kbd>Shift</kbd>+<kbd>G</kbd> in the editor, or its branch icon, which counts the changed files): the branch (or the commit, when `HEAD` is detached) with the commits to pull (↓) and to push (↑) when it has an upstream, and the changed files, as **Staged Changes** and **Changes**. Click a file to compare, beside the terminal like any file you open: a change that is not staged compares the staged version (left) with the file (right, which you can edit); a staged change compares the last commit with the staged version. Untracked files open as they are, and deleted files show their last version, read-only. The refresh button reads the status again. Click the branch to [switch branches](#switching-branches).
- **Inline blame**: after the end of the line the cursor is on, faded: who last changed it, how long ago and the start of the commit's first line (“Ada Lovelace, 3 days ago • Fix the parser”), as GitLens does. It is a note, not text in the file: the cursor stays before it. Lines you changed and did not commit yet say so. While a file has unsaved changes, lines you edited show nothing and the others keep their blame. Turn it off in **Settings → Editor → Inline blame**.
- **File history**: **File History** in the command palette or the editor's context menu lists the commits that changed the current file, newest first (following renames), with author and age. Pick one to compare that version (left) with the file as it is now (right, which you can edit).

### Staging, discarding and committing

Hover a file in the source control view for its buttons: **Stage Changes** (+) and **Discard Changes** (↶) for changes that are not staged, **Unstage Changes** (−) for staged ones. The group headers have the same buttons for all their files (**Stage All Changes**, **Discard All Changes**, **Unstage All Changes**).

- **Discarding** asks first and cannot be undone: a changed file gets its staged version back (the last commit's, unless you staged something), a deleted file comes back, and an **untracked** file or folder is **deleted** (files your `.gitignore` ignores are never touched). Open files show the restored text.
- **Committing**: write the message in the box above the changes and click **Commit** or press <kbd>Mod</kbd>+<kbd>Enter</kbd>. Only what is staged is committed. With **Amend last commit**, the staged changes go into the last commit instead; leave the message empty to keep the last commit's message.

Every action reads the status again when it is done; errors (such as a missing `user.name`) show as a notification.

**Hooks do not run**: no `pre-commit`, `commit-msg`, `post-commit` or any other hook, so checks your hooks would do (linters, commit message rules) are skipped. A repository that sets up hooks in its configuration (`hook.*`, newer git) is refused instead. Commit in a terminal when you want your hooks.

**Signed commits**: when you sign commits (`commit.gpgSign`, with GPG, SSH or X.509 keys), commits made here are signed too, but only with the signing programs from your own (`~/.gitconfig`) or the system's git configuration, never ones the repository sets. Termwire cannot ask for a passphrase: the key has to be unlocked in its agent (`gpg-agent`, `ssh-agent`, or a pinentry window that the agent opens itself). If signing fails, nothing is committed and the notification says why.

**Filters**: staging or discarding a file that uses a git filter (such as Git LFS) is refused, because Termwire does not run filters and git would store or write the wrong content; use a terminal for those files.

### Switching branches

Click the branch at the top of the source control view to open the branch picker, as VS Code's **Checkout to…**: your **Branches** and the **Remote Branches**, the most recently committed to first, with the upstream of each branch, the commits to pull (↓) and to push (↑) and the age of its last commit; the current branch is marked. Type to filter, then press <kbd>Enter</kbd> (or click) to switch.

- **A remote branch** (`origin/feature`) is checked out as a local branch of the same name (`feature`) that tracks it; when that local branch exists already, Termwire switches to it.
- **Create New Branch…** creates a branch at the current commit and switches to it; what you typed in the filter becomes its name. **Create New Branch From…** first asks for the branch to start from (local or remote). Names git does not allow (spaces, `..`, `~^:?*[\`, a leading `-`…) or that a branch already has are refused as you type.

Switching never forces anything. When you have changes that the other branch would overwrite, git refuses, and Termwire lists the files and offers **Stash and Switch**: your changes, untracked files included (never ignored ones), go into a git stash named “Termwire: before switching to …”, then the branch is switched. They stay in the stash until you restore them, on this branch or another, with `git stash pop` in a terminal. **Cancel** changes nothing. Changes that the other branch does not touch simply come along, as with `git switch`.

After switching, the status is read again, and open files show the other branch's text: files without unsaved edits reload, files with unsaved edits are marked as changed on disk. Hooks (`post-checkout`) do not run, submodules are not updated, and with git filters (such as Git LFS) a switch that would write filtered files is refused. Switching needs git 2.23 or newer.

### How git runs

The status is read when an editor pane or the source control view shows, when the window gets focus, after a save, and every few seconds while they are visible (every ten seconds on servers). Files on a server use git on that server, over the connection that is already open (for a terminal session, the same one its files come from); git must be installed there. Staging, discarding, committing, switching branches, blame and history work on servers the same way.

Git runs without anything the repository could run on its own: no hooks, file system monitors, clean and smudge filters (such as Git LFS), diff drivers or text conversions, signature checks, no automatic maintenance after a commit, no network access (not even the on-demand downloads of a partial clone), no prompts, no editor and no pager. File names are passed as they are (a `*` in a name is not a pattern), and a commit message goes to git on its input, never on its command line. Reading the status never takes the repository's lock; only staging, discarding, committing, stashing and switching branches write to it. Branch names are checked before they reach git, never read as options. In repositories that rely on a clean filter, files may therefore show as modified. On this device, Termwire looks for `git` on your `PATH` (and in the usual install locations); on macOS it does not use the `/usr/bin/git` stub until the developer tools are installed.

## AI agents

With [agent access](/guide/ai-agents) turned on, AI tools such as Claude Code can work with the editor over MCP: list the files you have open, read their current text including unsaved changes, open a file for you at a line, and read the errors and warnings of open files. An agent never changes a file itself: it **proposes** a change, which opens as a comparison (your file on the left, the proposal on the right) with **Proposed by …** and **Reject**, **Accept and save** and **Accept**. Accepting changes the document as one step you can undo and leaves it unsaved until you save or [auto save](#saving) does; closing the comparison rejects it. See [AI agents → Editor](/guide/ai-agents#editor) for the rules.

## Termwire as the default app for files

On Windows, macOS and Linux, Termwire can open files from your file manager: double-click a Markdown file and it opens in the editor with its preview, or a PNG in the image viewer. Turn this on per group of file types in **Settings → Editor → Open files with Termwire**:

| Group           | Files                                                                                                   |
| --------------- | ------------------------------------------------------------------------------------------------------- |
| Text and code   | `.txt`, `.log`, and source code such as `.py`, `.rs`, `.js`, `.ts`, `.go`, `.c`, `.java`, `.sql`, `.sh` |
| Markdown        | `.md`, `.markdown`, `.mdx` and the other Markdown extensions                                            |
| Data and config | JSON, YAML, TOML, XML, INI, `.conf`, `.properties`, `.env`, CSV and TSV                                 |
| Images          | PNG, JPEG, GIF, WebP, AVIF, BMP, ICO, SVG                                                               |
| Video and audio | MP4, M4V, WebM, MOV, OGV, MKV, MP3, M4A, AAC, WAV, OGG, Opus, FLAC                                      |
| PDF             | PDF documents                                                                                           |

A file opened this way goes to the running Termwire, like `termwire open FILE`, and waits until you unlock the vault. Every change is made for your user only (no administrator rights), and switching a group off removes what was added. Web pages (`.html`), programs (`.exe`, `.bat`, `.cmd`) and desktop entries are never claimed, because another app should run or show them.

### Windows

Windows does not let any app make itself the default for a file type: the choice is stored with a hash only Windows itself writes, so that programs cannot take over file types behind your back. Termwire registers itself as a candidate, and you make the choice:

- Each group gets a ProgID (`Termwire.Text`, `Termwire.Markdown`, `Termwire.Data`, `Termwire.Image`, `Termwire.Media`, `Termwire.Pdf`) that runs `termwire.exe open "<file>"`, and every extension of the group lists it under `Software\Classes\.<ext>\OpenWithProgids`. `Software\Classes\Applications\termwire.exe` (with `SupportedTypes`) names the types Termwire is offered for, and the extensions are added to Termwire's capabilities, so Termwire is listed in **Settings → Apps → Default apps → Termwire**, all under `HKEY_CURRENT_USER`.
- Termwire then shows up in **Open with**. To make it the default, right-click a file → **Open with** → **Choose another app** → **Termwire** → **Always**, or set the types in Default apps. The setting shows **Default** once Windows opens the group's main type (`.txt`, `.md`, `.json`, `.png`, `.mp4`, `.pdf`) with Termwire, and otherwise offers **Open Default apps**.
- **“Open with Termwire” for all files** adds the entry to the context menu of every file (`Software\Classes\*\shell\Termwire`). On Windows 11 it is under **Show more options**.
- Switching a group off deletes its ProgID, so files you had set to open with it go back to the app Windows used before. Uninstalling with the setup `.exe` removes all of it; with the `.msi`, switch the options off first.

### macOS

Termwire's `Info.plist` declares the file types it can open (as an editor for text, code, Markdown and data, as a viewer for images, media and PDF), with the rank `Alternate`: Termwire is always listed under **Open With** in Finder, but never takes a type by itself. Turning a group on makes Termwire the default handler of each type through Launch Services (`LSSetDefaultRoleHandlerForContentType`), the same as **Get Info → Open with → Change All…**. Extensions without a type of their own (such as `.rs` or `.toml`) are looked up when you switch, and types of another kind are skipped (`.ts` is also an MPEG video stream on macOS).

The app each type had before is remembered (in `file-handlers.json` in Termwire's data folder), and switching the group off gives the types back to it, or to TextEdit, Preview or QuickTime Player when none was set. Shell scripts are not part of these groups: **Settings → Terminal → [Default terminal](./default-terminal.md#macos)** decides whether they run in a new tab.

### Linux

The `.deb` and `.rpm` packages ship a second desktop entry, `Termwire-Editor.desktop`, that lists the MIME types of all groups and runs `termwire open %F`. It is hidden from the application menu (`Termwire.desktop` stays the launcher) but appears in **Open With** lists. Without an installed entry (an AppImage, a source build), Termwire writes one to `~/.local/share/applications` when you turn on a group, and removes it when all groups are off.

Turning a group on makes `Termwire-Editor.desktop` the first `[Default Applications]` choice for each of its MIME types in `~/.config/mimeapps.list`, ahead of the apps that were there; switching it off removes Termwire and the previous app is the default again. Some desktops keep their own list (`gnome-mimeapps.list`, `kde-mimeapps.list`) that wins over the shared one; if `xdg-mime` still reports another app, the setting says so, and you choose Termwire in the desktop's settings or with **Open With → Always**.

On phones and tablets the setting is hidden.

## Settings

**Settings → Appearance → Editor** sets how the editor looks: the font (by default the terminal's), size, line height and ligatures, the **syntax colours** (from the terminal's colour scheme or the app's palette), bracket colours and the cursor. **Settings → Editor** sets line numbers, word wrap, whitespace, the minimap (off by default; its width and size, or drag its left edge to make it wider or narrower), indentation guides, **inline blame** (on by default), tab width and spaces, **Show hidden files** (on by default) for the [project explorer](./files.md) and [file explorers](./sftp.md), and **Reopen files after unlocking**, which remembers which files were open on this device (never their content). Editor tabs come back with their folders and files when you unlock; editor panes of splits come back with their split when **Settings → General → Restore tabs** is on.

## Keyboard shortcuts

See [Keyboard shortcuts → Editor](./keyboard-shortcuts.md#editor). All of them can be changed in **Settings → Shortcuts**; inside a file, the editor's own keys (such as <kbd>Mod</kbd>+<kbd>D</kbd> and <kbd>Mod</kbd>+<kbd>F</kbd>) come first.
