---
title: The editor
description: "Termwire's built-in editor: code with syntax highlighting and language servers, git, Markdown with live preview, JSON and YAML as a tree, and viewers for images, media, PDF, tables, archives and hex, for files on this device and on your servers."
---

# The editor

Termwire has a code editor built in, so you can fix a file without leaving the terminal, on this device or on any server you reach over SSH. Type `tw notes.txt` in a terminal and the file opens right beside it; on a server, it is read from and saved to the server, with no remote workspace to set up.

The editor is based on [Monaco](https://microsoft.github.io/monaco-editor/), the editor of VS Code. It is a pane next to your terminal rather than an IDE of its own: a file you open from a terminal opens as a [split](/guide/workspaces) on the terminal's right, in the same tab. The folders (with a search field over them), source control, problems and the outline are views of the [project explorer](/guide/files) on the left.

On this page <kbd>Mod</kbd> means <kbd>⌘</kbd> on macOS and <kbd>Ctrl</kbd> on Windows and Linux.

## Opening and saving files

### Opening files

The quickest ways to open a file:

- **Type `tw` and its name** in a terminal: `tw notes.txt`, or `tw app.py:42` to jump to line 42.
- **<kbd>Ctrl</kbd>+click** (<kbd>⌘</kbd>+click on macOS) a file name in the terminal's output: `ls`, a compiler error such as `src/main.rs:12:5`, a stack trace or `git status`.
- **Click it** in the [project explorer](/guide/files), or double-click it in a [file explorer tab](/guide/sftp).
- **Drag it** from Explorer, Finder or your file manager onto an editor pane, or double-click it there once Termwire is the [default app](#termwire-as-the-default-app-for-files) for its type.
- **The command palette** (<kbd>Mod</kbd>+<kbd>K</kbd>): **Open file…**, **New file** and your recent files; **Quick open** (<kbd>Mod</kbd>+<kbd>P</kbd>) in the editor.

[Opening files](/guide/opening-files) has the details: the whole `tw` command, which file names become links, Termwire as your `$EDITOR` (`termwire --wait`), the `termwire` command for other programs, and [where a file opens](/guide/opening-files#where-a-file-opens).

### Saving

You rarely need to save by hand: **auto save** writes a file a moment after you stop typing and whenever you leave it (see [Auto save](#auto-save)). To save yourself, <kbd>Mod</kbd>+<kbd>S</kbd> saves, <kbd>Mod</kbd>+<kbd>Shift</kbd>+<kbd>S</kbd> saves as and <kbd>Mod</kbd>+<kbd>Alt</kbd>+<kbd>S</kbd> saves all.

Files are written safely: to a temporary file next to the original that then replaces it, keeping its permissions, so an interrupted save never leaves a half-written file. This works the same on servers.

If another program changed the file since you opened it, Termwire notices (when the window gets focus and every few seconds while the file is visible): a file without unsaved changes reloads, and one with changes shows a warning where you can **Compare**, **Reload** or **Overwrite**. Saving over a file that changed is never silent.

### Auto save

**Auto save** is on, as in IntelliJ: a file is saved a moment after you stop typing (1 second; 3 seconds or more for files on servers, so typing does not send a write per pause), and whenever you leave it: for another file or pane, a terminal, another tab or another app. Open files are also saved before **Run File** (<kbd>F5</kbd>) or a task runs, before git stages, commits, discards or switches branches, before a file or pane closes and before the vault locks (a lock after inactivity waits up to 3 seconds for it; one when the computer sleeps cannot wait). So the dot of unsaved changes on a tab only shows for a moment, and undo still goes back past saves.

Auto save never saves new files that have no path yet, read-only files, the hex and image editors, files that changed on disk (the **Compare** / **Reload** / **Overwrite** warning decides), deleted files and files that need **Save with sudo**. If an auto save fails (a server went away, no permission), it says so once and that file waits for you to save it with <kbd>Mod</kbd>+<kbd>S</kbd>; then auto save picks it up again. For these, closing a pane, a tab or the window, switching vaults or locking the vault by hand still asks about unsaved changes.

Auto saves never format the file, so code does not move under the cursor; **Format on save** runs when you save yourself (<kbd>Mod</kbd>+<kbd>S</kbd>, **Save all**, **Run File**). **Trim trailing whitespace on save** and **End files with a newline on save** apply when you leave a file, but not to the lines with a cursor, and not while you only pause typing.

**Settings → Editor → Auto save** chooses **After a pause** (the default), **When leaving the file** (no saves while you pause typing) or **Off** (nothing saves itself; unsaved files are asked about, and an automatic lock does not wait for them). **Pause (milliseconds)** sets the pause. The same card has **Format on save**, **Trim trailing whitespace on save** and **End files with a newline on save**.

### Save with sudo

When a file may not be written (`/etc/hosts`, a server's config), the error offers **Save with sudo**. The text goes to a private temporary folder, and `sudo tee` in a terminal beside the editor copies it over the file, which keeps its owner and permissions; type your password there. The document counts as saved once the file holds your text, and the temporary folder is removed either way. On Linux, macOS and servers.

### EditorConfig and large files

**EditorConfig**: `.editorconfig` files in a file's folder and the folders above it (up to one with `root = true`) set its `indent_style`, `indent_size`, `tab_width`, `trim_trailing_whitespace` and `insert_final_newline`, and `end_of_line` for new, empty files; they win over the settings. They are read on the file's machine, so projects on servers follow theirs too.

**Large files**: files larger than **Read-only above (MB)** (8 MB by default) open read-only to stay fast, text files over 64 MB open in the [log viewer](/guide/viewers#follow-a-log-file), and binary files in the [hex editor](/guide/viewers#hex-editor).

## Editor panes

An editor pane shows one file at a time. With one file its header shows the file's name in the middle, as other panes do; with several, the header shows their tabs, left-aligned: click to switch, middle-click or **×** to close, double-click a preview (its name in italics) to keep it, and drag to reorder. An unsaved file shows a dot. When the last file of a pane closes, the pane closes; an editor tab on its own closes with its last file.

At the right of the header, the pane's menu (**⋮**) has:

- **Close saved** and **Close all**.
- **Split right** / **Split down** (the same file in a second editor pane, <kbd>Mod</kbd>+<kbd>\\</kbd>), and **Split right with terminal** / **Split down with terminal**.
- **Maximize pane** / **Restore panes** and **Move to new tab**, in a split.
- **Copy path**, **Copy relative path** (to the pane's folder), **Reveal in project explorer** (opens the explorer on the file), and **Show in file explorer**.
- **Compare with saved file**, **Compare with clipboard**, **Compare with file…**, **Compare with HEAD** (for a file with git changes), **File History**, and the other ways to show the file (**Open as text**, **Follow as log**, the fitting [viewer](/guide/viewers)).

and then **×**, which closes the pane, asking about unsaved files first. As with every pane, the split, maximize and menu buttons show when you hover the header; drag the header to move the pane elsewhere in the tab or onto the tab bar, and double-click it to maximize the pane.

**Dragging a file's tab** moves the file:

- onto the **tab bar**: it becomes an **editor tab of its own**, where you drop it;
- onto **another editor pane** (its header or its middle): it moves there;
- onto the **edge of any pane**: a new editor pane opens on that side with the file.

A slim **status line** at the foot of each editor pane shows the language (click to change it), the line and column, the selection, indentation, encoding (UTF-8, UTF-8 with BOM, UTF-16 LE/BE, Windows 1252) and line endings (LF/CRLF); click any of them to change it. It also shows the file's [language server](#language-servers) or, when a server for the language is known but not installed, **Enable** _Language_ **support**, which [installs it](#enabling-language-support) with one click.

## Editing

The editor has what you would expect from a modern IDE:

- **Syntax highlighting** for about 100 languages, detected from the file name, its first line (`#!/usr/bin/env python3`) or an Emacs/Vim modeline; pick another in the status line.
- Multiple cursors, column selection, find and replace with regular expressions, folding, the minimap, bracket pair colours, sticky scroll and the **command palette of the editor** (<kbd>F1</kbd>). The app's shortcuts work in the editor too (<kbd>Mod</kbd>+<kbd>K</kbd> is the app's command palette, so the editor has no <kbd>Mod</kbd>+<kbd>K</kbd> chords); see [Keyboard shortcuts](/guide/keyboard-shortcuts#editor) for the keys the editor keeps.
- **Completion, hover, go to definition, rename and diagnostics** for TypeScript, JavaScript, JSON, CSS, SCSS, Less and HTML out of the box, and for many more languages with a [language server](#language-servers).
- **File tabs** in the pane's header, with an unsaved-changes dot, the folder next to the name when two open files share a name, and preview tabs (see [Editor panes](#editor-panes)). The same file can show in several panes (**Split right**, <kbd>Mod</kbd>+<kbd>\\</kbd>): an edit in one shows in the others.
- **Quick open** (<kbd>Mod</kbd>+<kbd>P</kbd>): fuzzy search for files in the pane's folder and recent files; add `:LINE` to jump to a line.
- **Find in files** (<kbd>Mod</kbd>+<kbd>Shift</kbd>+<kbd>F</kbd>) puts the keyboard in the [search field](/guide/files#search) above the project explorer's files: it finds file names, and searches the contents of the folder with case, whole word, regular expressions and include/exclude globs, and replace in the results. On this device, `.gitignore` is respected.
- **Snippets**: your [snippets](/guide/snippets) are in the command palette under **Insert snippet** while a file is open; their `{{variables}}` become tab stops (<kbd>Tab</kbd> moves to the next one, the same variable fills in everywhere).
- **Outline** (a view of the project explorer): the classes, functions and variables of the file (from its language server, or the built-in TypeScript and JavaScript support) or the headings of a Markdown file, with the one at the cursor highlighted and a filter; click to go there. <kbd>Mod</kbd>+<kbd>Shift</kbd>+<kbd>O</kbd> in the editor jumps to a symbol too.
- **Problems** (<kbd>Mod</kbd>+<kbd>Shift</kbd>+<kbd>M</kbd>): a view of the project explorer with the errors and warnings of every open file; its icon counts them.
- **Compare**: **Compare with saved file**, **Compare with clipboard** (the copied text on the left), **Compare with file…**, or **Select for compare** and **Compare with selected** in the project explorer. The comparison counts the changes, jumps between them, shows them side by side or inline, and can ignore changes in whitespace.

The [project explorer](/guide/files) creates, renames, moves (drag and drop) and deletes files and folders, copies paths, and opens a terminal in a folder.

### Run code in the terminal

- **A terminal beside the editor** (<kbd>Ctrl</kbd>+<kbd>&#96;</kbd>): moves to the terminal of the editor's split or, if it has none, splits the editor pane and opens a terminal below it in the editor's folder (a local shell, or a new connection to the host for a folder on a server). It is a pane like any other: resize, maximize, move or close it.
- **Run in the terminal**: <kbd>F5</kbd> (or **Run File in Terminal** in the editor's right-click menu) saves the file and runs it in that terminal with its interpreter: `bash`, `python3`, `node`, `ruby`, `perl`, `php`, `lua`, `Rscript`, `go run`, `pwsh` and more. <kbd>Shift</kbd>+<kbd>F5</kbd> (**Run Selection in Terminal**) types the selected lines, or the cursor's line, into it. Files on a server run on that server.
- **Run task** (<kbd>Mod</kbd>+<kbd>Shift</kbd>+<kbd>F5</kbd>, or in the command palette) lists the tasks of the pane's folder and runs the one you pick in the terminal beside the editor: `package.json` scripts (with `npm`, `pnpm`, `yarn` or `bun`, from the lock file), `deno.json` tasks, `composer.json` scripts, `Makefile` targets, `justfile` recipes, and the usual commands of Cargo, Go, Gradle, Maven, CMake and Docker Compose projects. The task run last comes first. Folders on a server get their tasks run on that server.

### Local AI

Optional, and off by default. **Ask AI** (<kbd>Mod</kbd>+<kbd>I</kbd>, or in the right-click menu and the command palette) rewrites the selection or writes code at the cursor from an instruction, **Explain with AI** explains the selection, and **Fix with AI** (a quick fix of an error, and in **Problems**) proposes a fix. The model runs on your device; every proposal is shown as a change to **Accept** (one undo step) or **Discard**, and nothing is applied on its own. See [Local AI → In the editor](/guide/local-ai#in-the-editor).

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

App shortcuts such as <kbd>Mod</kbd>+<kbd>K</kbd> (command palette) and <kbd>Mod</kbd>+<kbd>P</kbd> (go to file) keep working, but Vim keeps its control keys: <kbd>Ctrl</kbd>+<kbd>R</kbd>, <kbd>O</kbd>, <kbd>I</kbd>, <kbd>V</kbd>, <kbd>D</kbd>, <kbd>U</kbd>, <kbd>F</kbd>, <kbd>B</kbd>, <kbd>E</kbd>, <kbd>Y</kbd>, <kbd>A</kbd>, <kbd>X</kbd> and <kbd>[</kbd> (so on Windows and Linux, open a file, toggle the project explorer and ask the AI from the command palette). Change shortcuts in **Settings → Shortcuts** if you want more keys for Vim.

### IntelliJ key bindings

Set **Settings → Editor → Key bindings** to **IntelliJ** to edit with IntelliJ IDEA's default keys: those of its macOS keymap on a Mac, and of its Windows/Linux keymap on Windows and Linux.

| Action                                     | macOS                                                                                               | Windows and Linux                                                                                                                |
| ------------------------------------------ | --------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| Add the next occurrence to the selection   | <kbd>⌃</kbd>+<kbd>G</kbd>                                                                           | <kbd>Alt</kbd>+<kbd>J</kbd>                                                                                                      |
| Unselect the last occurrence               | <kbd>⌃</kbd>+<kbd>⇧</kbd>+<kbd>G</kbd>                                                              | <kbd>Alt</kbd>+<kbd>Shift</kbd>+<kbd>J</kbd>                                                                                     |
| Select all occurrences                     | <kbd>⌃</kbd>+<kbd>⌘</kbd>+<kbd>G</kbd>                                                              | <kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>Shift</kbd>+<kbd>J</kbd>                                                                     |
| Add a caret above / below                  | <kbd>⌥</kbd> <kbd>⌥</kbd>+<kbd>↑</kbd> / <kbd>↓</kbd>                                               | <kbd>Ctrl</kbd> <kbd>Ctrl</kbd>+<kbd>↑</kbd> / <kbd>↓</kbd>                                                                      |
| Column selection mode                      | <kbd>⌘</kbd>+<kbd>⇧</kbd>+<kbd>8</kbd>                                                              | <kbd>Alt</kbd>+<kbd>Shift</kbd>+<kbd>Insert</kbd>                                                                                |
| Extend / shrink the selection              | <kbd>⌥</kbd>+<kbd>↑</kbd> / <kbd>↓</kbd>                                                            | <kbd>Ctrl</kbd>+<kbd>W</kbd> / <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>W</kbd>                                                     |
| Duplicate the line or selection            | <kbd>⌘</kbd>+<kbd>D</kbd>                                                                           | <kbd>Ctrl</kbd>+<kbd>D</kbd>                                                                                                     |
| Delete the line                            | <kbd>⌘</kbd>+<kbd>⌫</kbd>                                                                           | <kbd>Ctrl</kbd>+<kbd>Y</kbd>                                                                                                     |
| Move the line up / down                    | <kbd>⌥</kbd>+<kbd>⇧</kbd>+<kbd>↑</kbd> / <kbd>↓</kbd>                                               | <kbd>Alt</kbd>+<kbd>Shift</kbd>+<kbd>↑</kbd> / <kbd>↓</kbd>                                                                      |
| Move the statement up / down (its lines)   | <kbd>⌘</kbd>+<kbd>⇧</kbd>+<kbd>↑</kbd> / <kbd>↓</kbd>                                               | <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>↑</kbd> / <kbd>↓</kbd>                                                                     |
| Start a new line / one before              | <kbd>⇧</kbd>+<kbd>Enter</kbd> / <kbd>⌘</kbd>+<kbd>⌥</kbd>+<kbd>Enter</kbd>                          | <kbd>Shift</kbd>+<kbd>Enter</kbd> / <kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>Enter</kbd>                                              |
| Join lines                                 | <kbd>⌃</kbd>+<kbd>⇧</kbd>+<kbd>J</kbd>                                                              | <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>J</kbd>                                                                                    |
| Toggle case                                | <kbd>⌘</kbd>+<kbd>⇧</kbd>+<kbd>U</kbd>                                                              | <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>U</kbd>                                                                                    |
| Comment with line / block comment          | <kbd>⌘</kbd>+<kbd>/</kbd> / <kbd>⌘</kbd>+<kbd>⌥</kbd>+<kbd>/</kbd>                                  | <kbd>Ctrl</kbd>+<kbd>/</kbd> / <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>/</kbd>                                                     |
| Reformat code (the selection, or the file) | <kbd>⌘</kbd>+<kbd>⌥</kbd>+<kbd>L</kbd>                                                              | <kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>L</kbd>                                                                                      |
| Auto-indent lines                          | <kbd>⌃</kbd>+<kbd>⌥</kbd>+<kbd>I</kbd>                                                              | <kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>I</kbd>                                                                                      |
| Optimize imports                           | <kbd>⌃</kbd>+<kbd>⌥</kbd>+<kbd>O</kbd>                                                              | <kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>O</kbd>                                                                                      |
| Show intention actions (quick fixes)       | <kbd>⌥</kbd>+<kbd>Enter</kbd>                                                                       | <kbd>Alt</kbd>+<kbd>Enter</kbd>                                                                                                  |
| Basic completion                           | <kbd>⌃</kbd>+<kbd>Space</kbd>                                                                       | <kbd>Ctrl</kbd>+<kbd>Space</kbd>                                                                                                 |
| Parameter info                             | <kbd>⌘</kbd>+<kbd>P</kbd>                                                                           | <kbd>Ctrl</kbd>+<kbd>P</kbd>                                                                                                     |
| Quick documentation / error description    | <kbd>F1</kbd> or <kbd>⌃</kbd>+<kbd>J</kbd> / <kbd>⌘</kbd>+<kbd>F1</kbd>                             | <kbd>Ctrl</kbd>+<kbd>Q</kbd> / <kbd>Ctrl</kbd>+<kbd>F1</kbd>                                                                     |
| Quick definition (in a peek)               | <kbd>⌥</kbd>+<kbd>Space</kbd> or <kbd>⌘</kbd>+<kbd>Y</kbd>                                          | <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>I</kbd>                                                                                    |
| Go to declaration or usages                | <kbd>⌘</kbd>+<kbd>B</kbd>                                                                           | <kbd>Ctrl</kbd>+<kbd>B</kbd>                                                                                                     |
| Go to implementation / type declaration    | <kbd>⌘</kbd>+<kbd>⌥</kbd>+<kbd>B</kbd> / <kbd>⌘</kbd>+<kbd>⇧</kbd>+<kbd>B</kbd>                     | <kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>B</kbd> / <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>B</kbd>                                      |
| Show usages / find usages                  | <kbd>⌘</kbd>+<kbd>⌥</kbd>+<kbd>F7</kbd> / <kbd>⌥</kbd>+<kbd>F7</kbd>                                | <kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>F7</kbd> / <kbd>Alt</kbd>+<kbd>F7</kbd>                                                      |
| Rename                                     | <kbd>⇧</kbd>+<kbd>F6</kbd>                                                                          | <kbd>Shift</kbd>+<kbd>F6</kbd>                                                                                                   |
| Navigate back / forward                    | <kbd>⌘</kbd>+<kbd>[</kbd> / <kbd>]</kbd> (or <kbd>⌘</kbd>+<kbd>⌥</kbd>+<kbd>←</kbd> / <kbd>→</kbd>) | <kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>←</kbd> / <kbd>→</kbd>                                                                       |
| Go to line                                 | <kbd>⌘</kbd>+<kbd>L</kbd>                                                                           | <kbd>Ctrl</kbd>+<kbd>G</kbd>                                                                                                     |
| File structure                             | <kbd>⌘</kbd>+<kbd>F12</kbd>                                                                         | <kbd>Ctrl</kbd>+<kbd>F12</kbd>                                                                                                   |
| Next / previous highlighted error          | <kbd>F2</kbd> / <kbd>⇧</kbd>+<kbd>F2</kbd>                                                          | <kbd>F2</kbd> / <kbd>Shift</kbd>+<kbd>F2</kbd>                                                                                   |
| Move to the matching brace                 | <kbd>⌃</kbd>+<kbd>M</kbd>                                                                           | <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>M</kbd>                                                                                    |
| Find / replace                             | <kbd>⌘</kbd>+<kbd>F</kbd> / <kbd>⌘</kbd>+<kbd>R</kbd>                                               | <kbd>Ctrl</kbd>+<kbd>F</kbd> / <kbd>Ctrl</kbd>+<kbd>R</kbd>                                                                      |
| Find next / previous                       | <kbd>⌘</kbd>+<kbd>G</kbd> / <kbd>⌘</kbd>+<kbd>⇧</kbd>+<kbd>G</kbd>                                  | <kbd>F3</kbd> / <kbd>Shift</kbd>+<kbd>F3</kbd> (or <kbd>Ctrl</kbd>+<kbd>L</kbd> / <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>L</kbd>) |
| Expand / collapse a region                 | <kbd>⌘</kbd>+<kbd>+</kbd> / <kbd>⌘</kbd>+<kbd>-</kbd>                                               | <kbd>Ctrl</kbd>+<kbd>+</kbd> / <kbd>Ctrl</kbd>+<kbd>-</kbd>                                                                      |
| Expand / collapse recursively              | <kbd>⌘</kbd>+<kbd>⌥</kbd>+<kbd>+</kbd> / <kbd>-</kbd>                                               | <kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>+</kbd> / <kbd>-</kbd>                                                                       |
| Expand / collapse all                      | <kbd>⌘</kbd>+<kbd>⇧</kbd>+<kbd>+</kbd> / <kbd>-</kbd>                                               | <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>+</kbd> / <kbd>-</kbd>                                                                     |
| Scroll a line up / down (caret stays)      |                                                                                                     | <kbd>Ctrl</kbd>+<kbd>↑</kbd> / <kbd>↓</kbd>                                                                                      |
| The editor's commands (Find Action)        | <kbd>⌘</kbd>+<kbd>⇧</kbd>+<kbd>A</kbd>                                                              | <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>A</kbd>                                                                                    |

To add a caret above or below, press <kbd>⌥</kbd> (<kbd>Ctrl</kbd> on Windows and Linux) twice, hold it down the second time and press <kbd>↑</kbd> or <kbd>↓</kbd>; each further arrow adds another caret. Move statement moves the selected lines, as the editor has no statements. The folding keys work with <kbd>+</kbd> and <kbd>-</kbd> on the keypad too.

In the code editor these keys win over app shortcuts on the same keys: <kbd>Mod</kbd>+<kbd>B</kbd> goes to the declaration rather than toggling the project explorer, <kbd>Mod</kbd>+<kbd>P</kbd> shows parameter info rather than going to a file, <kbd>⇧</kbd>+<kbd>F6</kbd> renames rather than moving to the previous region, and <kbd>F2</kbd> goes to the next error rather than renaming. On macOS this also concerns <kbd>⌘</kbd>+<kbd>D</kbd> (split right), <kbd>⌘</kbd>+<kbd>⇧</kbd>+<kbd>G</kbd> (source control), <kbd>⌘</kbd>+<kbd>⇧</kbd>+<kbd>B</kbd> (broadcast), <kbd>⌘</kbd>+<kbd>[</kbd> / <kbd>]</kbd> and <kbd>⌘</kbd>+<kbd>⌥</kbd>+<kbd>←</kbd> / <kbd>→</kbd> (panes); on Windows and Linux <kbd>Ctrl</kbd>+<kbd>W</kbd> and <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>W</kbd> (close the tab), <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>J</kbd> (jump to), <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>M</kbd> (problems), <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>B</kbd> (broadcast) and <kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>←</kbd> / <kbd>→</kbd> (panes). Those actions keep their keys everywhere else, and all of them are in the command palette (<kbd>Mod</kbd>+<kbd>K</kbd>, which stays the app's). **Settings → Shortcuts** dims the keys the editor takes. Keys IntelliJ shares with the app keep working as before, such as <kbd>Mod</kbd>+<kbd>S</kbd> to save, <kbd>Mod</kbd>+<kbd>Shift</kbd>+<kbd>F</kbd> to find in files and, on macOS, <kbd>⌘</kbd>+<kbd>W</kbd> to close the file.

IntelliJ actions the editor has no counterpart for are not part of it, so their keys keep their usual meaning: recent files (<kbd>Mod</kbd>+<kbd>E</kbd>), go to file, class or symbol, complete statement, surround with, generate, and moving to a code block's start or end. Keys the system takes, such as <kbd>⌘</kbd>+<kbd>⇧</kbd>+<kbd>/</kbd> (the Help menu's search on macOS), are left out.

## Language servers

On desktop, a **language server** adds completion, hover, signature help, go to definition, declaration, type definition and implementation, references, highlights, outline, rename, formatting, quick fixes, inlay hints and diagnostics for its language.

To turn one on, open a file of that language and click **Enable** _Language_ **support** in the editor's status line (see [Enabling language support](#enabling-language-support)). Nothing is downloaded until you do.

Termwire knows these servers. Most of them it can install for you, into its own folder; the others come with a toolchain you install yourself, and Termwire finds them on your `PATH`:

| Language               | Server (command)                                             | Installed by                             |
| ---------------------- | ------------------------------------------------------------ | ---------------------------------------- |
| Rust                   | rust-analyzer (`rust-analyzer`)                              | Termwire, or yours                       |
| TypeScript, JavaScript | typescript-language-server (`--stdio`) with TypeScript       | Termwire (on its Node.js), or yours      |
| Python                 | Pyright (`pyright-langserver --stdio`)                       | Termwire (on its Node.js), or yours      |
| Python                 | python-lsp-server (`pylsp`)                                  | you (needs Python)                       |
| Go                     | gopls (`gopls`)                                              | you (needs Go)                           |
| C, C++, Objective-C    | clangd (`clangd`)                                            | Termwire (not on Linux on Arm), or yours |
| Shell                  | bash-language-server (`start`)                               | Termwire (on its Node.js), or yours      |
| YAML                   | yaml-language-server (`--stdio`)                             | Termwire (on its Node.js), or yours      |
| Lua                    | lua-language-server                                          | Termwire, or yours                       |
| Markdown               | Marksman (`marksman server`)                                 | Termwire, or yours                       |
| TOML                   | Taplo (`taplo lsp stdio`)                                    | Termwire, or yours                       |
| PHP                    | Intelephense (`--stdio`)                                     | Termwire (on its Node.js), or yours      |
| Terraform              | terraform-ls (`serve`)                                       | Termwire, or yours                       |
| Dockerfile             | dockerfile-language-server (`docker-langserver --stdio`)     | Termwire (on its Node.js), or yours      |
| Java                   | jdtls                                                        | you (needs Java)                         |
| Kotlin                 | Kotlin LSP (`kotlin-lsp --stdio`), or kotlin-language-server | Termwire (with its own Java), or yours   |
| C#                     | csharp-ls                                                    | you (needs .NET)                         |
| Ruby                   | Ruby LSP (`ruby-lsp`)                                        | you (needs Ruby)                         |
| Zig                    | zls                                                          | you (needs Zig)                          |

A server starts for the project around a file, and one server serves all of that project's files, so **Find Usages** and **Rename** cover the whole project. The project is the workspace the file belongs to, when there is one: a Cargo workspace (`Cargo.toml` with `[workspace]`), a Go workspace (`go.work`), a JavaScript or TypeScript monorepo or install (`pnpm-workspace.yaml`, a lock file, `workspaces` in `package.json`), a Gradle build (`settings.gradle`), a .NET solution (`*.sln`) or a uv workspace. Otherwise it is the closest folder with a marker such as `Cargo.toml`, `package.json`, `go.mod` or `pyproject.toml` (of nested Maven modules or CMake folders, the outermost), and without one the top of the repository. Termwire looks for these up to the top of the file's repository (above the editor tab's folder if the repository is larger), outside a repository up to the editor tab's folder, and never in your home folder itself. Language servers can run code from the project (build scripts, plugins), so the first time one could start in a folder, Termwire asks; after you **Trust and start**, it starts by itself in that folder and its subfolders. A server without open files stops after a minute.

Eclipse JDT (jdtls) runs on the Java of your shell: `JAVA_HOME`, else the `java` on your `PATH`. Its recent versions need a recent Java (jdtls 1.64 needs Java 25), so when that Java is older, Termwire starts jdtls with the newest JDK installed in the usual places that is new enough (Homebrew, `/Library/Java/JavaVirtualMachines`, `/usr/lib/jvm`, SDKMAN, asdf, mise, IntelliJ's and Gradle's downloads, `Program Files`), for jdtls only; **Show log** says which. When none is, the server does not start and says which Java it needs.

The editor pane's status line shows the server of the current file and what it is doing; click it to **Restart**, **Stop** or **Show log**. **Settings → Editor → Language servers** shows where each server comes from, installs, updates and removes Termwire's copies, turns servers on and off, changes their commands, adds servers of your own (any program that speaks LSP over standard input and output) and lists the trusted folders. These settings stay on the device and are never synced, because they name programs on this computer. Termwire only starts commands from this list, never one sent by the UI.

Language servers work on files on this device. Files on servers get the editor's built-in language features.

### Navigating code

With a language server, the editor navigates code as IntelliJ does. On macOS the key is <kbd>⌘</kbd> (<kbd>Ctrl</kbd>+click is a right click there), elsewhere <kbd>Ctrl</kbd>:

- **Go to Declaration or Usages**: <kbd>⌘</kbd>/<kbd>Ctrl</kbd>+click a name, or click it with the middle mouse button (<kbd>F12</kbd>, or <kbd>⌘B</kbd>/<kbd>Ctrl+B</kbd> with the IntelliJ keymap). The declaration opens, in whichever file it is, also when that file is not open. When there are several (an overloaded function, an `expect`/`actual` pair), a list lets you choose. On a declaration itself, it lists the declaration's usages instead; a single usage opens at once.
- **Go to Implementation(s)**: <kbd>⌘⌥</kbd>/<kbd>Ctrl+Alt</kbd>+click (<kbd>⌘</kbd>/<kbd>Ctrl</kbd>+<kbd>F12</kbd>, or <kbd>⌥⌘B</kbd>/<kbd>Ctrl+Alt+B</kbd> with the IntelliJ keymap). **Go to Type Declaration**: <kbd>⌘⇧</kbd>/<kbd>Ctrl+Shift</kbd>+click. **Show Usages** (<kbd>⌥⌘F7</kbd>/<kbd>Ctrl+Alt+F7</kbd> with the IntelliJ keymap) lists the usages at the cursor in the same kind of list. All of them are also in the editor's context menu.
- Holding <kbd>⌘</kbd>/<kbd>Ctrl</kbd> over a name underlines it when it leads somewhere and shows the line it leads to.
- Declarations in libraries open too: the Kotlin server's library sources (from `-sources.jar` files) and decompiled classes (the JDK's, for one) open read-only, and their names lead on to other library files.
- Lists show what the server found so far, update while it searches and can be filtered by typing; <kbd>↑</kbd> <kbd>↓</kbd> choose, <kbd>Enter</kbd> goes there, <kbd>Esc</kbd> closes. **Open in Find Usages view** moves the list to the **Usages** view.
- **Back** and **Forward** (<kbd>Ctrl</kbd>+<kbd>-</kbd> and <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>-</kbd>; with the IntelliJ keymap <kbd>⌘[</kbd> and <kbd>⌘]</kbd> or <kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>←</kbd> and <kbd>→</kbd>) return to where a jump started and go forward again, across files.
- While a server is still starting or indexing its project (the status line says so), it cannot find declarations in other files yet: a click then says it is waiting and goes there once the server is ready, instead of doing nothing.

### Find usages and rename

With a language server, Termwire finds and renames symbols across the whole project, as IntelliJ does:

- **Find Usages** (<kbd>Alt</kbd>+<kbd>F7</kbd>, the editor's context menu or the command palette) lists every place the variable, function or class at the cursor is used in the project explorer's **Usages** view: its declaration apart, the others grouped by file with each line shown and the symbol marked. Usages show up as the server finds them, and the list grows until the search is done. Click one to go there; **↻** searches again after you edit.
- **Rename** (<kbd>F2</kbd>) asks for the new name and renames the symbol everywhere at once: in files that are open (they change in the editor, unsaved, one undo step each), in files that are not (they are changed on disk directly, many at a time, in their own encoding and line endings, and nothing else in them changes), and files the server renames along with it. In a large project the server can take a while to work out the changes: a notification then shows the progress, with **Cancel**. The notification that follows has an **Undo** that puts every file back, except files changed since. **Preview** shows every change in the **Usages** view first, by file: leave out single changes or whole files with their check boxes, then **Do Refactor** (or **Cancel**).

Without a language server for the file, the editor's own features do what they can: a peek of the references in the file, and a rename within the file.

### Enabling language support

When a file's language has a server Termwire can install, the status line shows **Enable** _Language_ **support** (for example **Enable TypeScript support**). Nothing is downloaded until you click it. Then:

1. The status line shows the progress (**Installing TypeScript support… 42%**); **×** stops it, and what was already downloaded is kept for the next try.
2. Termwire installs the server into its own folder, never system-wide, and it never touches your own Node.js, npm or `PATH`.
3. The server starts for the file. If its folder is not trusted yet, Termwire asks first.

If the install fails, a message says why, with **Retry**. **Settings → Editor → Language servers** does the same with **Install**, shows **Update** when a newer version comes with Termwire, and **Remove**; it shows the space each server uses, and **Remove all managed servers** deletes everything Termwire installed.

How Termwire installs a server:

- **Single programs** (rust-analyzer, clangd, lua-language-server, Marksman, Taplo, terraform-ls, Kotlin LSP) are downloaded from the project's GitHub releases (terraform-ls from `releases.hashicorp.com`, JetBrains' Kotlin LSP from `download.jetbrains.com`, about 360 MB with its own Java runtime). Each download is pinned in Termwire to an exact version, size and SHA-256 for your system; anything else is refused. Archives are unpacked without links and without paths that would leave the folder.
- **Node-based servers** (TypeScript, Pyright, bash-language-server, yaml-language-server, Intelephense, dockerfile-language-server) run on a **Node.js** that Termwire installs for them: an LTS version pinned with the SHA-256 from `nodejs.org`, installed once, with the first of these servers. The server's npm packages are installed with that Node's npm from a **lockfile that ships with Termwire**, which pins every package to an exact version and its integrity hash: `npm ci --ignore-scripts` from `registry.npmjs.org` only, with an empty npm configuration (your `.npmrc` is not read), and no install scripts.
- An install is unpacked into a temporary folder, checked, and only then moved into place, so a server is either fully installed or not at all; an update replaces the old version only once the new one is complete.

Everything lives in Termwire's data folder, under `lsp/` (`lsp/<server>/<version>/`, and the Node.js runtime in `lsp/node/<version>/`).

### Your own installation

A server installed by Termwire is started first. Otherwise Termwire looks for the server's command where your shell would: on the `PATH` of your login shell, then on the `PATH` Termwire started with, then in the usual install folders (Homebrew's `/opt/homebrew/bin` and `/usr/local/bin`, `~/.local/bin`, `~/.cargo/bin`, `~/go/bin`, `~/.dotnet/tools`, the shims of asdf, mise, pyenv and rbenv, SDKMAN's Java and Kotlin). If you changed a server's command in **Settings → Editor → Language servers** (the pencil), that command is always used. The settings show which one runs: **Installed by Termwire**, **On PATH** or **Your command**. For Kotlin, JetBrains' `kotlin-lsp` is used, or the older `kotlin-language-server` when only that one is installed. That one is deprecated and does not know Kotlin 2.3 and later (it reports every standard library call, such as `listOf` or `map`, as unresolved), so Termwire calls it **Outdated** in the status line and the settings, says so once, and offers to install the current server, which then takes over the open files.

A server you installed starts with the environment of your login shell, as in a terminal: its `PATH`, `JAVA_HOME` and the other variables your shell's start-up files set, so it finds its runtime (`java`, `node`, `go`) even when Termwire was started from the Dock or a launcher. To read it, Termwire starts your shell once a minute at most, as a login and interactive shell, with `TERMWIRE_RESOLVING_ENVIRONMENT=1` set (skip slow parts of your start-up files when it is) and no input, and gives it 5 seconds; not on Windows, where apps get your environment anyway.

Java and Kotlin servers start at the root of the build a file belongs to: the folder with `settings.gradle(.kts)` of a Gradle build, or the outermost `pom.xml` of a Maven build, rather than the module's own folder.

For servers Termwire does not install, the status line shows **Language support is not enabled · Needs** _toolchain_ (for example **Needs Go**). Click it, or **Use your own** in the settings, for:

- The usual **install command** for your system (for Go `go install golang.org/x/tools/gopls@latest`), with a button to copy it. Termwire never runs it for you.
- **Run in terminal** types the command in a terminal below the editor pane (the split's terminal, if it has one) and gives it the keyboard; press <kbd>Enter</kbd> to run it.
- **Install page** opens the server's install instructions, for servers without a command for your system.
- **Language server settings** opens **Settings → Editor → Language servers**, to point Termwire at a server installed elsewhere.
- **Check again** looks for the server now.

Termwire also looks for the server again when the window gets the focus back, and every few seconds for a while after **Run in terminal**; once it is found, the server starts for your file (in a folder you trust, after asking).

## Git

When the project explorer's folder, or an open file, is in a git repository, Termwire shows what changed, as in VS Code, and lets you stage, discard and commit changes, switch, merge, rebase, rename and delete branches, resolve conflicts, stash changes, tag commits, fetch, pull, push and publish them, and clone repositories.

- **Project explorer and file tabs**: changed files show a letter in their colour: **M** modified, **A** added, **U** untracked, **D** deleted, **R** renamed, **C** conflict. Folders with changes inside get a dot.
- **Gutter**: bars next to lines added (green) or changed (blue), and a triangle where lines were deleted, compared with the file's **staged version** (the index, which is the last commit unless you staged changes): what `git diff` shows. The marks follow your typing and update after saving.
- **Source control** view of the project explorer (<kbd>Mod</kbd>+<kbd>Shift</kbd>+<kbd>G</kbd> in the editor, or its branch icon, which counts the changed files): the branch (or the commit, when `HEAD` is detached) with the commits to pull (↓) and to push (↑) when it has an upstream, and the changed files, as **Staged Changes** and **Changes**. Click a file to compare, beside the terminal like any file you open: a change that is not staged compares the staged version (left) with the file (right, which you can edit); a staged change compares the last commit with the staged version. Untracked files open as they are, and deleted files show their last version, read-only. The refresh button fetches the upstream's remote (every remote when the branch has no upstream), as **Fetch** does, and then reads everything again: the status, the branches, stashes, tags and the history. Click the branch to [switch branches](#switching-branches).
- **Inline blame**: after the end of the line the cursor is on, faded: who last changed it, how long ago and the start of the commit's first line (“Ada Lovelace, 3 days ago • Fix the parser”), as GitLens does. It is a note, not text in the file: the cursor stays before it. Lines you changed and did not commit yet say so. While a file has unsaved changes, lines you edited show nothing and the others keep their blame. Turn it off in **Settings → Editor → Inline blame**.
- **Compare with HEAD**: for a changed file, compares its version in the last commit (left) with the file as it is now (right, which you can edit, unsaved changes included): all its changes at once, staged or not, as IntelliJ's "Compare with the same repository version" does. A renamed file is compared with the last commit's version under its old name. It is in the file's context menu in the project explorer, the editor's context menu and **⋮** menu, the command palette, and the context menu of a file in the **Source control** view (which also has **Show Changes**, **Open**, stage, unstage and discard). New, untracked and deleted files have nothing to compare with, so it is not offered for them.
- **File history**: **File History** in the command palette or the editor's context menu lists the commits that changed the current file, newest first (following renames), with author and age. Pick one to compare that version (left) with the file as it is now (right, which you can edit).

### Staging, discarding and committing

Hover a file in the source control view for its buttons: **Stage Changes** (+) and **Discard Changes** (↶) for changes that are not staged, **Unstage Changes** (−) for staged ones. The group headers have the same buttons for all their files (**Stage All Changes**, **Discard All Changes**, **Unstage All Changes**).

- **Committing**: write the message in the box above the changes and click **Commit** or press <kbd>Mod</kbd>+<kbd>Enter</kbd>. Only what is staged is committed. With **Amend last commit**, the staged changes go into the last commit instead; leave the message empty to keep the last commit's message.
- **Discarding** asks first and cannot be undone: a changed file gets its staged version back (the last commit's, unless you staged something), a deleted file comes back, and an **untracked** file or folder is **deleted** (files your `.gitignore` ignores are never touched). Open files show the restored text.

Every action reads the status again when it is done; errors (such as a missing `user.name`) show as a notification.

::: warning Hooks run only in trusted folders
Outside [trusted folders](#trusted-folders), no `pre-commit`, `commit-msg`, `post-commit` or any other hook runs, so checks your hooks would do (linters, commit message rules) are skipped, and a repository that sets up hooks in its configuration (`hook.*`, newer git) is refused instead. The source control view says so when the repository has hooks, with **Trust folder**. Trust the folder, or commit in a terminal, when you want your hooks.
:::

**Signed commits**: when you sign commits (`commit.gpgSign`, with GPG, SSH or X.509 keys), commits made here are signed too, but only with the signing programs from your own (`~/.gitconfig`) or the system's git configuration, never ones the repository sets (in a trusted folder, the repository's settings apply as in a terminal). Termwire cannot ask for a passphrase: the key has to be unlocked in its agent (`gpg-agent`, `ssh-agent`, or a pinentry window that the agent opens itself). If signing fails, nothing is committed and the notification says why.

**Filters**: outside trusted folders, staging or discarding a file that uses a git filter (such as Git LFS) is refused, because Termwire does not run filters there and git would store or write the wrong content; trust the folder, or use a terminal for those files. In a trusted folder, filters run as in a terminal.

### Switching branches

Click the branch at the top of the source control view to open the branch picker, as VS Code's **Checkout to…**: your **Branches** and the **Remote Branches**, the most recently committed to first, with the upstream of each branch, the commits to pull (↓) and to push (↑) and the age of its last commit; the current branch is marked. Type to filter, then press <kbd>Enter</kbd> (or click) to switch.

- **A remote branch** (`origin/feature`) is checked out as a local branch of the same name (`feature`) that tracks it; when that local branch exists already, Termwire switches to it.
- **Create New Branch…** creates a branch at the current commit and switches to it; what you typed in the filter becomes its name. **Create New Branch From…** first asks for the branch to start from (local or remote). Names git does not allow (spaces, `..`, `~^:?*[\`, a leading `-`…) or that a branch already has are refused as you type.

Switching never forces anything. When you have changes that the other branch would overwrite, git refuses, and Termwire lists the files and offers **Stash and Switch**: your changes, untracked files included (never ignored ones), go into a git stash named “Termwire: before switching to …”, then the branch is switched. They stay in the stash until you restore them, on this branch or another, from [Stashes](#stashes). **Cancel** changes nothing. Changes that the other branch does not touch simply come along, as with `git switch`.

After switching, the status is read again, and open files show the other branch's text: files without unsaved edits reload, files with unsaved edits are marked as changed on disk. Submodules are not updated. Outside trusted folders, hooks (`post-checkout`) do not run, and with git filters (such as Git LFS) a switch that would write filtered files is refused. Switching needs git 2.23 or newer.

### Merging and rebasing

**Merge Branch…** and **Rebase Branch…** (in the **⋯** menu of the source control view, under **Branch**, and in the command palette as **Git: Merge Branch…** and **Git: Rebase Branch…**) open the branch picker to choose the other branch: a merge brings its commits into the current branch (`git merge`, with git's usual message, “Merge branch 'feature'”), a rebase replays the current branch's commits on top of it (`git rebase`). The [branch actions](#branch-actions) have both too. Your git settings apply (`merge.ff`, `merge.conflictStyle`…). Outside [trusted folders](#trusted-folders), hooks do not run, as for committing, and a repository with merge drivers of its own is refused.

When your local changes are in the way, git refuses and Termwire offers **Stash and Go On**: git stashes them, merges or rebases, and puts them back when it is done (`--autostash`; if they no longer apply cleanly, they stay in the stash).

When git stops on conflicts, the notification lists the files, and the source control view shows what is going on, as VS Code does:

- a banner, “Merging.” or “Rebasing main, commit 2 of 5.”, with how many conflicts are left, and **Abort**, plus **Skip** (drop the commit) and **Continue** for a rebase, cherry-pick or revert;
- the files with conflicts under **Merge Changes**, marked **C**. Click one to resolve it in the [merge editor](#the-merge-editor), or open it and edit out git's `<<<<<<<`, `=======` and `>>>>>>>` markers yourself. Staging a file (+, **Mark Resolved** in its menu, or **Stage All Resolved** on the group) marks it as resolved; when it still has markers, Termwire asks first. Its menu also has **Accept Yours** and **Accept Theirs**, which take that version of the whole file.

When nothing is left, commit the merge with **Commit Merge** (the message is git's, which you can change), or **Continue** the rebase: Termwire takes git's message for each commit and never opens an editor. **Abort** asks first, then puts the branch and your files back to how they were before. A merge, rebase, cherry-pick or revert you started in a terminal shows the same way, and while one is going on the command palette has **Git: Abort …** (and **Git: Continue …**, except for a merge, which you finish by committing).

### The merge editor

Clicking a conflicted file opens it in the merge editor, as IntelliJ does: **yours** on the left (the branch you are on; during a rebase, the branch you rebase onto), **theirs** on the right (the branch being merged, or the commit being replayed), and the **result** in the middle. Above each version, its name says what git calls it. The three are lined up and scroll together.

The result starts as the version both sides started from, with every change that does not conflict already applied (marked blue). What is left are the conflicts (red): both sides changed the same lines, or lines next to each other. Between the versions, each conflict has buttons:

- **»** (in yours) or **«** (in theirs) takes that side's lines into the result. Once one side is in, the other's button adds its lines after it, for when you want both, in the order you choose;
- **✕** ignores that side's change.

A conflict is resolved once both sides are taken or ignored. A change that merged on its own has **↶**, which puts back the lines both started from. The result is an ordinary editor: change anything by hand, and **undo** takes back the buttons' decisions along with the text. The toolbar has **↑** and **↓** to go to the previous or next conflict, how many are left, and the wand, which resolves the simple conflicts (where the two sides' changes only touch: both are applied). **Accept Yours** and **Accept Theirs** take that version of the whole file instead.

**Apply** (or saving, Mod+S) writes the result to the file, stages it, which tells git the conflict is resolved, and closes the merge editor; while conflicts are left, it asks first (they keep the lines both started from). Closing the merge editor with changes asks first, and saving there applies them.

Files that are not text, and files one side deleted (or only one side has), get a choice instead: keep yours, keep theirs, or delete the file. On a phone, one version shows at a time (switch between them above the editor), and each conflict's actions are in a menu beside the result.

### Branch actions

In the branch picker, the **⋯** button of a branch (or <kbd>→</kbd> on the selected one) opens its actions: **Switch to**, **New Branch From…**, **Merge into** the current branch, **Rebase** the current branch **onto** it, **Tag…** its last commit ([tags](#tags)), **Rename…** and **Delete…**; for a remote branch, **Delete on Remote…**.

- **Rename…** checks the new name as you type, as for a new branch; the branch keeps its upstream.
- **Delete…** asks first and is offered for every branch but the current one. A branch with commits that no other branch or its upstream has asks again before it goes (`git branch -D`), since those commits are hard to get back.
- **Delete on Remote…** deletes the branch on the server, for everyone (`git push origin --delete`), with your [passwords and keys](#pull-push-and-sync); local branches that track it keep their commits.

### Stashes

A stash puts your changes away and takes the files back to the last commit, to pick them up later, on this branch or another.

- **Stash Changes…** and **Stash Including Untracked…** (in the **⋯** menu of the source control view, under **Stash**, and in the command palette as **Git: Stash Changes…** and **Git: Stash Including Untracked…**) ask for a message, which you can leave empty for git's (“Work in progress on 1a2b3c4 …”). The first leaves untracked files where they are; neither touches ignored files.
- **Stashes**, below the changes, lists them newest first, with the branch each was made on and its age; it is closed at first and stays as you leave it. Open a stash to list its files, and click a file to compare it as it was stashed (right) with the version it was changed from (left); both sides are read-only.
- Hover a stash for **Pop Stash** (apply it, then drop it), **Apply Stash** (keep it) and **Drop Stash…**, which asks first; the group header has **Drop All Stashes…**. Its context menu has the same. **Pop Latest Stash** (**⋯** › **Stash**, and the command palette) pops the newest.
- When your local changes touch the stash's files, git refuses and nothing changes: commit or stash them first. When the stash conflicts with what was committed since, its files show under **Merge Changes**: [resolve them](#merging-and-rebasing) and stage them. A popped stash is then kept, so drop it once you are done.

Termwire checks that a stash is still the one you see before it acts on it, so one made or dropped in a terminal meanwhile is never taken for another. Outside [trusted folders](#trusted-folders), applying a stash that would write files using a git filter (such as Git LFS) is refused, as for switching branches.

### Tags

**Tags**, below the stashes in the source control view, lists the repository's tags, the most recently made first, with their message, commit and age; like **Stashes**, it is closed at first.

- **Create Tag…** (the **+** of the group, **⋯** › **Tags**, the command palette as **Git: Create Tag…**, or **Tag…** in a branch's [actions](#branch-actions)) asks for the name, checked as you type, and an optional message. With a message, the tag is annotated (it has its own author and date, and is signed when you sign tags with `tag.gpgSign`); without, it is lightweight. It points at the current commit, or at the branch's last commit. The notification offers **Push**.
- Hover a tag for **Push Tag…** and **Delete Tag…**; its context menu also has **Copy Name** and **Delete on Remote…**. **Push All Tags…** (the group's button, **⋯** › **Tags**, or **Git: Push All Tags**) pushes every tag. With several remotes, Termwire asks which one.
- Deleting a tag here leaves the remotes' alone, and deleting it on a remote leaves yours; both ask first. A remote that has a tag of the same name at another commit refuses the push.

### Commit graph

**Graph**, below the tags in the source control view, shows the history as a graph, the newest commit first: each commit with its message, author and age, the lines that join it to its parents, and the branches and tags that point at it (the current branch is highlighted). It is closed at first; **Git: Show Commit Graph** in the command palette opens it.

- It shows the current branch and its upstream, so you see what there is to pull or push. Its button shows **all branches**, remote branches and tags instead, and back. 100 commits are read at a time; **Load more commits** reads the next ones.
- Click a commit to open it: its whole message, who wrote it and when (and who committed it and when, if that was someone else), its parents, and the files it changed. Click a file to compare it with its version before the commit.
- A commit's context menu has **Copy Commit Hash**, **Copy Commit Message**, **Create Branch Here…** (the new branch starts at the commit and you switch to it; local changes in the way can be stashed first) and **Create Tag Here…**.

The graph follows the repository: it is read again when you commit, switch branches, pull or push.

### Pull, push and sync

When the branch has an upstream, the source control view shows **Sync Changes** with the commits to pull (↓) and to push (↑): it pulls, then pushes your commits, as VS Code does. A branch without an upstream shows **Publish Branch** instead: it is pushed to the remote under the same name and tracks it from then on (with several remotes, Termwire asks which one; with none, it offers a new repository on GitHub or another remote to add). The **⋯** menu of the view, with the actions grouped as in VS Code (**Pull**, **Push**, **Fetch**, **Branch**, **Remote**, **Stash**, **Tags** and, for a repository on GitHub, **GitHub**), and the command palette (**Git: Pull**, **Git: Push**…), have every action:

- **Pull** brings in the upstream's commits as `git pull` would, following your `pull.rebase` and `pull.ff` settings; **Pull (Rebase)** and **Pull (Merge)** choose. When your local changes are in the way, Termwire offers **Stash and Pull**: they are stashed, the pull runs, and they are put back (if they no longer apply cleanly, they stay in the [stash](#stashes)). When the pull stops on conflicts, the notification lists the files; [resolve them](#merging-and-rebasing) in the source control view.
- **Push** pushes the branch as `git push` would. When the remote has commits you do not have, the push is refused and the notification offers **Pull**. **Force Push…** asks first and uses `--force-with-lease`: it is refused when the remote changed since you last fetched.
- **Fetch** gets the upstream's remote, **Fetch From All Remotes** every remote. With **Settings → Editor → Fetch in the background**, the repositories you have open are fetched every 3 minutes, so the view shows what there is to pull; background fetches never ask for passwords.
- **Add Remote…** and **Remove Remote…** change the repository's remotes (`https://…`, `ssh://…`, `git@host:path` or a folder).
- **Publish to GitHub…** (when no remote is on GitHub; also **GitHub: Publish to GitHub…** in the command palette) creates an empty repository on GitHub, for your account or one of your organizations, with its name (the folder's, made into one GitHub takes), a description, and private (the default) or public. It is added as `origin` (or `github` when there is an `origin` already), over the protocol the GitHub CLI uses for git, and the current branch is published to it. A repository without commits yet gets the remote only.
- **Fork on GitHub…** (when a remote is on GitHub; also **GitHub: Fork Repository…** in the command palette, and **Fork on GitHub…** in a new pull request's tab when you cannot push to the repository) makes your own copy of that repository, for your account or one of your organizations, under its name or another. Then either your fork becomes that remote (usually `origin`) and the original becomes `upstream`, as `gh repo fork` does; or the fork is added beside it, named after its owner. Your branches keep following the original until you publish them to the fork. GitHub copies the repository in the background, so a push right after forking may have to wait a moment. With a fork there already, GitHub uses that one.

While git talks to the remote, the view shows what it is doing (**Receiving objects 45%**) and **×** stops it; open files show the pulled changes afterwards.

**Passwords and keys**: git uses your own setup, as in your terminal: your SSH agent and keys, your credential helpers (the macOS Keychain, Git Credential Manager, `gh auth`…), proxies and certificates from your shell. When git or ssh has to ask (a password, a key passphrase, an unknown host key, touching a security key), the question comes up in Termwire, marked as git's: your answer goes only to that git, and a credential helper may store it as usual. On servers, git uses the server's own credentials and never asks; where it would have to, the action fails.

### Cloning a repository

**Clone Repository…** (in the command palette as **Git: Clone Repository…**, in the Source control view of a folder that is not in a repository, in its **⋯** menu, and as **Clone Repository Here…** in the context menu of a folder in the project explorer) asks for:

- the repository's **URL**: `https://…`, `ssh://…`, `git@github.com:owner/repository.git`, or a folder with a repository. Or switch to **GitHub** (straight there with **GitHub: Clone Repository…** in the command palette) and pick one of the repositories your account can reach: your own, those you collaborate on and your organizations', most recently pushed first, with a search and a choice of owner (the 500 most recent are listed). It is cloned over the protocol the GitHub CLI uses for git (https or ssh); with several GitHub hosts logged in, pick the host first;
- the folder to **clone into**: the folder you started from, else the one you cloned into last, else your home folder; on a server, a folder there (git runs on the server, with its credentials);
- the new **folder's name**, which follows the URL (`repository` for `…/repository.git`) until you change it;
- on this device, whether to **trust the new folder**: its git hooks and filters (such as Git LFS) and its language servers run, as for a [trusted folder](#trusted-folders). Not needed in a folder that is trusted already.

The dialog shows git's progress, and **Stop** stops it (git removes what it had cloned). Passwords and keys work as for [pulling and pushing](#pull-push-and-sync). The new folder then opens in the project explorer.

A repository whose files use git filters (Git LFS and the like) needs them to write those files: without them git writes small placeholders instead. When the new folder is not trusted, Termwire writes no files and says which use a filter; **Trust and Write Files** trusts the folder and writes them, with the filters running (Git LFS downloads its files). With **Not Now** the repository is there without its files, which show as deleted; once you trust the folder, discarding those deletions writes them.

### GitHub

When a repository's remote is on GitHub, Termwire links to it. GitHub here means github.com, GitHub Enterprise Cloud (`*.ghe.com`), and Enterprise servers the GitHub CLI is logged in to. The remote it uses is the one the current branch tracks, else `origin`, else the first one on GitHub. This also works for repositories on servers: the remote says where the repository is.

- **Open on GitHub** and **Copy GitHub Link** are in the editor's right-click menu, at the selected lines (`#L4-L9`), and in the pane's menu (⋮). The explorer's menu has them for files and folders. Files git does not track yet have none, since GitHub does not have them. Links point at the branch as it is on GitHub. A copied link points at the commit instead, once GitHub has it (nothing left to push), so it keeps showing the same lines after the branch moves on.
- **Open Repository on GitHub** and **Open Branch on GitHub** are in the source control view's **⋯** menu, under **GitHub**. A branch that was never published has no page yet.
- **Open Commit on GitHub** is in a commit's menu in the [commit graph](#commit-graph).
- The command palette has **GitHub: Open Repository**, **GitHub: Open Branch**, **GitHub: Open File** and **GitHub: Copy Link to File**.

Opening pages needs nothing else. Everything else on GitHub goes through the [GitHub CLI](https://cli.github.com) (`gh`) on this device, with the account it is logged in to (`gh auth login`): Termwire never sees a token.

#### Pull requests

For a repository on GitHub, the source control view has a **Pull Requests** group. It lists the open pull requests once it is opened, most recently updated first. The pull request of your current branch is marked _current_. Next to the search field you can switch the list to **Created by Me**, **Waiting for My Review** or **Closed**. A check or cross shows how the checks of each one's latest commit went.

Clicking one opens it in a tab:

- **Conversation**: the description and the comments and reviews, in order, with the reviewers and labels. At the end it says whether the pull request can be merged: checks, reviews, and conflicts with the base branch. Links to GitHub open in your browser, and other links ask first. Images are not loaded (Termwire fetches nothing from the web by itself): each one is a link instead.
- **Commits**, newest last. Clicking one opens it on GitHub.
- **Checks** of the latest commit, failed ones first. Clicking one opens its log.
- **Files** it changes. Clicking one compares it with the commit the branch started from, as GitHub does. Files are read from your repository when it has the commits, and from GitHub when it does not.

**Check Out** (in the tab, or on a pull request's menu in the list) fetches the pull request from the repository's GitHub remote and switches to it; when you have uncommitted changes, it asks first, as switching branches does. An open pull request from a branch of the same repository is checked out as that branch, following it on the remote, so you can push to it. Others, such as those from forks, become a local branch `pr/<number>`. Once checked out, the button reads **Update**: it fetches the pull request again and moves the branch to its latest commit, unless the branch has commits of its own (then it says so and leaves it alone).

At the end of the conversation you can take part, with the permissions you have on GitHub:

- **Comment** (or <kbd>Ctrl</kbd>/<kbd>⌘</kbd> + <kbd>Enter</kbd>) adds a comment, written in Markdown; **Preview** shows it as GitHub will. **Review** submits a review of the latest commit instead: **Approve**, **Request Changes** (with a comment) or **Comment as Review**. Your own pull requests cannot be approved or have changes requested.
- **Close Pull Request** closes it, after your comment when there is one; a closed one can be reopened.
- The merge box offers the ways the repository allows merging (**Create a Merge Commit**, **Squash and Merge**, **Rebase and Merge**; the arrow picks one, and it is remembered for the repository). It first shows the commit GitHub will make: leave the title and message empty to keep GitHub's. **Delete … afterwards** deletes the branch on GitHub once it is merged (a branch of the same repository only; your local branch stays). When GitHub says the requirements are not met yet, merging asks first; it works only when you may bypass them. A pull request with conflicts is not merged here: check it out and merge its base branch, or resolve them on GitHub.
- **Update Branch** merges the base branch into a branch that is behind it, on GitHub. **Ready for Review** takes a draft out of draft, and **Convert to draft** (below the reviewers) turns it back. The gear next to **Reviewers** asks people to review it, or no longer.
- A merged or closed pull request whose branch is still there offers **Delete Branch**.

To open a pull request from the current branch, click **Create Pull Request** (the **+** on the Pull Requests group, the suggestion at the top of the list when the branch has none yet, the notification after publishing a branch, or **GitHub: Create Pull Request** in the command palette). A tab opens:

- **Into**: the repository your fork was made from (or the repository itself; you can pick either) and its default branch. **main** opens a search of the repository's branches on GitHub.
- **Title** and **Description**, filled in the way GitHub does: the subject and message of the only commit, or the branch name, and the repository's pull request template if it has one (pick another template when it has several). **Preview** shows the description as GitHub will.
- **Create as draft** opens it as a draft.
- Below, the **Commits** the branch brings and the **Files** it changes, compared with where it left the base branch as your repository last fetched it. Clicking a file compares it.

The tab follows the branch you are on. It says when the branch already has an open pull request (with a link to it), has nothing the base branch does not, would go into itself, or has commits on both sides of its upstream branch (pull first). **Create Pull Request** first publishes the branch, or pushes the commits GitHub does not have yet, then opens the pull request and shows it in the tab's place.

Pull requests are read through the GitHub CLI on this device, also for repositories on servers. If it is missing or not logged in to the repository's host, the group and the tab say so. **Log In in Terminal** runs `gh auth login` for that host. Run it, then click **Check Again**.

### How git runs

The status is read when an editor pane or the source control view shows, when the window gets focus, after a save, and every ten seconds on servers while they are visible. Repositories on your computer are watched instead (and read every 30 seconds just in case): when files in the working tree change (except those git ignores), or the repository itself does (its index, `HEAD`, branches, tags and stashes), the view follows within a second, even while Termwire is in the background. So a commit, checkout, pull or stash made in a terminal or another program shows without a refresh, and so do the branches and the history that changed with it. On servers, the branches and the history are read again when the status shows that the branch, its commit or its upstream changed. Files on a server use git on that server, over the connection that is already open (for a terminal session, the same one its files come from); git must be installed there. Staging, discarding, committing, switching, merging and rebasing branches, stashes, blame and history work on servers the same way.

Outside trusted folders, git runs without anything the repository could run on its own: no hooks, file system monitors, clean and smudge filters (such as Git LFS), diff drivers or text conversions, signature checks, no automatic maintenance after a commit, no network access except for the actions above (not even the on-demand downloads of a partial clone), no prompts, no editor and no pager. File names are passed as they are (a `*` in a name is not a pattern), and a commit message goes to git on its input, never on its command line. Reading the status never takes the repository's lock; only the actions above (staging, committing, switching branches, merging, stashing…) write to it. Branch names are checked before they reach git, never read as options. In repositories that rely on a clean filter, files may therefore show as modified.

### Trusted folders

A repository's hooks and filters are code from the project, as a language server's build scripts are, so they share one list of **trusted folders** on this device (**Settings → Editor → Language servers**, never synced). In a trusted folder and its subfolders, git runs as in your terminal: hooks (`pre-commit`, `commit-msg`, `post-checkout`…), filters such as Git LFS, and the repository's signing settings, with the environment of your login shell (so hooks find `node`, `npx` and the like) and longer time limits (10 minutes for a commit). When a commit fails because of a hook, the notification shows what the hook printed. File system monitors, diff drivers, text conversions, prompts, editors and network access stay off everywhere.

Talking to remotes follows the same line. Outside trusted folders (and on servers), the programs git starts to reach a remote come from your own and the system's git configuration, never the repository's: the ssh command, credential helpers and the programs that transfer the data. A repository that names a remote helper or merge drivers of its own is refused, submodules are not fetched or pushed, and pushing is refused when the repository has a `pre-push` hook that would not run (Git LFS uploads its files there). The transports are https, http, ssh and repositories on disk; `git://` only in trusted folders, and never `ext::`.

When a repository has hooks (in `.git/hooks`, a `core.hooksPath` such as husky's, or `hook.*` configuration) or filters that do not run, the source control view says which, with **Trust folder**; it asks first. On servers, a repository's hooks and filters never run.

On this device, Termwire looks for `git` on your `PATH` (and in the usual install locations); on macOS it does not use the `/usr/bin/git` stub until the developer tools are installed.

## Markdown

Markdown files open with a **live preview**: side by side with the source, the preview alone, or the source alone (<kbd>Mod</kbd>+<kbd>Shift</kbd>+<kbd>V</kbd> switches; **Settings → Editor → Markdown opens as** chooses the start). The preview follows GitHub-flavoured Markdown (tables, task lists, strikethrough), highlights code blocks, shows images next to the file, and scrolls with the source. Links open in your browser after asking.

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

## Viewers

Files that are not text open in a viewer instead: images (with simple edits: rotate, flip, crop, resize), video, audio, PDF, CSV and TSV tables, logs that follow the file as it grows, Jupyter notebooks, ZIP and TAR archives (browse and extract), and a hex editor for everything else. **Open as text** or **Show as hex** is always one click away. See [Viewers](/guide/viewers).

## AI agents

With [agent access](/guide/ai-agents) turned on, AI tools such as Claude Code can work with the editor over MCP: list the files you have open, read their current text including unsaved changes, open a file for you at a line, and read the errors and warnings of open files. An agent never changes a file itself: it **proposes** a change, which opens as a comparison (your file on the left, the proposal on the right) with **Proposed by …** and **Reject**, **Accept and save** and **Accept**. Accepting changes the document as one step you can undo and leaves it unsaved until you save or [auto save](#auto-save) does; closing the comparison rejects it. See [AI agents → Editor](/guide/ai-agents#editor) for the rules.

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

A file opened this way goes to the running Termwire, like `termwire open FILE` (see [Opening files](/guide/opening-files#from-any-shell-or-program)), and waits until you unlock the vault. Every change is made for your user only (no administrator rights), and switching a group off removes what was added. Web pages (`.html`), programs (`.exe`, `.bat`, `.cmd`) and desktop entries are never claimed, because another app should run or show them.

On phones and tablets the setting is hidden.

### Windows

Windows does not let any app make itself the default for a file type: the choice is stored with a hash only Windows itself writes, so that programs cannot take over file types behind your back. Termwire registers itself as a candidate, and you make the choice:

- Each group gets a ProgID (`Termwire.Text`, `Termwire.Markdown`, `Termwire.Data`, `Termwire.Image`, `Termwire.Media`, `Termwire.Pdf`) that runs `termwire.exe open "<file>"`, and every extension of the group lists it under `Software\Classes\.<ext>\OpenWithProgids`. `Software\Classes\Applications\termwire.exe` (with `SupportedTypes`) names the types Termwire is offered for, and the extensions are added to Termwire's capabilities, so Termwire is listed in **Settings → Apps → Default apps → Termwire**, all under `HKEY_CURRENT_USER`.
- Termwire then shows up in **Open with**. To make it the default, right-click a file → **Open with** → **Choose another app** → **Termwire** → **Always**, or set the types in Default apps. The setting shows **Default** once Windows opens the group's main type (`.txt`, `.md`, `.json`, `.png`, `.mp4`, `.pdf`) with Termwire, and otherwise offers **Open Default apps**.
- **“Open with Termwire” for all files** adds the entry to the context menu of every file (`Software\Classes\*\shell\Termwire`). On Windows 11 it is under **Show more options**.
- Switching a group off deletes its ProgID, so files you had set to open with it go back to the app Windows used before. Uninstalling with the setup `.exe` removes all of it; with the `.msi`, switch the options off first.

### macOS

Termwire's `Info.plist` declares the file types it can open (as an editor for text, code, Markdown and data, as a viewer for images, media and PDF), with the rank `Alternate`: Termwire is always listed under **Open With** in Finder, but never takes a type by itself. Turning a group on makes Termwire the default handler of each type through Launch Services (`LSSetDefaultRoleHandlerForContentType`), the same as **Get Info → Open with → Change All…**. Extensions without a type of their own (such as `.rs` or `.toml`) are looked up when you switch, and types of another kind are skipped (`.ts` is also an MPEG video stream on macOS).

The app each type had before is remembered (in `file-handlers.json` in Termwire's data folder), and switching the group off gives the types back to it, or to TextEdit, Preview or QuickTime Player when none was set. Shell scripts are not part of these groups: **Settings → Terminal → [Default terminal](/guide/default-terminal#macos)** decides whether they run in a new tab.

### Linux

The `.deb` and `.rpm` packages ship a second desktop entry, `Termwire-Editor.desktop`, that lists the MIME types of all groups and runs `termwire open %F`. It is hidden from the application menu (`Termwire.desktop` stays the launcher) but appears in **Open With** lists. Without an installed entry (an AppImage, a source build), Termwire writes one to `~/.local/share/applications` when you turn on a group, and removes it when all groups are off.

Turning a group on makes `Termwire-Editor.desktop` the first `[Default Applications]` choice for each of its MIME types in `~/.config/mimeapps.list`, ahead of the apps that were there; switching it off removes Termwire and the previous app is the default again. Some desktops keep their own list (`gnome-mimeapps.list`, `kde-mimeapps.list`) that wins over the shared one; if `xdg-mime` still reports another app, the setting says so, and you choose Termwire in the desktop's settings or with **Open With → Always**.

## Settings

**Settings → Appearance → Editor** sets how the editor looks (see [Themes & appearance → Editor](/guide/appearance#editor)): the **syntax colours** (from the terminal's colour scheme or the app's palette), the background and highlights, bracket colours, and the font (by default the terminal's), size, line height, ligatures and the cursor.

**Settings → Editor** has the rest:

| Card        | Settings                                                                                                                                                                                                                                                                                                      |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Display** | **Line numbers**, **Word wrap**, **Show whitespace**, **Minimap** (off by default; its width and size, or drag its left edge to make it wider or narrower), **Indentation guides**, **Sticky scroll**, **Inline blame** (on by default) and **Smooth scrolling**                                              |
| **Editing** | **Key bindings** (Standard, [Vim](#vim-key-bindings) or [IntelliJ](#intellij-key-bindings)), **Tab width**, **Indent with spaces**, **Detect indentation**, [**Auto save**](#auto-save) and its pause, **Format on save**, **Emmet**, trimming and final newlines, **Preview tabs** and **Markdown opens as** |
| **Files**   | **Show hidden files** (on by default) for the [project explorer](/guide/files) and [file explorers](/guide/sftp), **Open files with**, **File names in terminals**, **Reopen files after unlocking** and **Read-only above (MB)**                                                                             |

On desktop, the same page has **Open files with Termwire** ([default app for files](#termwire-as-the-default-app-for-files)) and **Language servers** ([language servers](#language-servers)).

**Reopen files after unlocking** remembers which files were open on this device (never their content). Editor tabs come back with their folders and files when you unlock; editor panes of splits come back with their split when **Settings → General → Reopen tabs on start** is on.

## Keyboard shortcuts

See [Keyboard shortcuts → Editor](/guide/keyboard-shortcuts#editor). All of them can be changed in **Settings → Shortcuts**; inside a file, the editor's own keys (such as <kbd>Mod</kbd>+<kbd>D</kbd> and <kbd>Mod</kbd>+<kbd>F</kbd>) come first.

---

**Related:** [Opening files](/guide/opening-files) · [Viewers](/guide/viewers) · [Project explorer](/guide/files) · [File explorer & SFTP](/guide/sftp)
