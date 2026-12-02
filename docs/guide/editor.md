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
- **From your file manager**: once Termwire is the [default app](#termwire-as-the-default-app-for-files) for a type, double-click a file in Explorer, Finder or your Linux file manager.
- **From the command palette** (<kbd>Mod</kbd>+<kbd>K</kbd>): **Open file…**, **Open folder…** and **New file**.

An editor tab is rooted at a folder, shown in its **Explorer**. A file you open from a terminal goes to the editor tab whose folder holds it, or to a new one rooted at the terminal's working directory. Files from different hosts never share a tab.

## Opening files from the terminal

With shell integration, Termwire knows each terminal's working directory and resolves file names in its output on the machine the terminal runs on: this device for a local shell, or the server over the session's own SFTP channel for an SSH session (no second login). Only names of files that exist become links, so ordinary words are left alone.

Recognised forms include `path/to/file`, `~/file`, `./file`, `file:12`, `file:12:5`, `file(12,5)` (MSBuild, C#), `File "x.py", line 12` (Python) and bare names from the latest `ls` in that directory. A link opens the file at its line and column; a folder opens in an editor tab with that folder in the Explorer. In [command blocks](./terminal.md), names are resolved from the directory the command ran in.

**Settings → Editor → File names in terminals** chooses **Ctrl/⌘ + click** (the default), a plain **Click**, or **Off**.

### The `tw` command

Shell integration (bash, zsh, fish and PowerShell, locally and over SSH) adds a small command, `termwire-open`, and `tw` as a short name for it unless a `tw` command already exists:

| Command                      | What it does                                                    |
| ---------------------------- | --------------------------------------------------------------- |
| `tw FILE…` / `tw open FILE…` | Opens files in the editor; `FILE:LINE` and `FILE:LINE:COL` jump |
| `tw folder [DIR]`            | Opens a folder (default: the current one) in an editor tab      |
| `tw files [DIR]`             | Shows a folder in the [Files tab](./files.md)                   |
| `tw diff A B`                | Compares two files side by side                                 |

`tw` only prints a terminal escape sequence carrying the session's secret shell-integration token, so other programs' output cannot open files in Termwire, and it works the same over SSH: the files are opened on the server. On this device, `termwire open FILE[:LINE[:COL]]…` from any shell does the same through the app's command line.

## Editing

The editor has what you would expect from a modern IDE:

- **Syntax highlighting** for about 100 languages, detected from the file name, its first line (`#!/usr/bin/env python3`) or an Emacs/Vim modeline; pick another in the status bar.
- Multiple cursors, column selection, find and replace with regular expressions, folding, the minimap, bracket pair colours, sticky scroll and the **command palette of the editor** (<kbd>F1</kbd>).
- **Completion, hover, go to definition, rename and diagnostics** for TypeScript, JavaScript, JSON, CSS, SCSS, Less and HTML out of the box, and for many more languages with a [language server](#language-servers).
- **Document tabs** with an unsaved-changes dot, preview tabs (a file opened with one click is replaced by the next until you edit it or double-click), drag to reorder or to another group, and **Split right** (<kbd>Mod</kbd>+<kbd>\\</kbd>) for up to four groups side by side.
- **Breadcrumbs** with the path, and a **status bar** with the line and column, selection, indentation, encoding (UTF-8, UTF-8 with BOM, UTF-16 LE/BE, Windows 1252), line endings (LF/CRLF) and language. Click any of them to change it.
- **Quick open** (<kbd>Mod</kbd>+<kbd>P</kbd>): fuzzy search for files in the folder and recent files; add `:LINE` to jump to a line.
- **Find in files** (<kbd>Mod</kbd>+<kbd>Shift</kbd>+<kbd>F</kbd>): search the folder with case, whole word, regular expressions and include/exclude globs, and replace in the results. On this device, `.gitignore` is respected.
- **Problems** (<kbd>Mod</kbd>+<kbd>Shift</kbd>+<kbd>M</kbd>): the errors and warnings of every open file.
- **Compare**: **Compare with saved file**, or **Select for compare** and **Compare with selected** in the Explorer.

The Explorer creates, renames, moves (drag and drop) and deletes files and folders, copies paths, and opens a terminal in a folder.

### Saving

<kbd>Mod</kbd>+<kbd>S</kbd> saves, <kbd>Mod</kbd>+<kbd>Shift</kbd>+<kbd>S</kbd> saves as and <kbd>Mod</kbd>+<kbd>Alt</kbd>+<kbd>S</kbd> saves all. Files are written safely: to a temporary file next to the original that then replaces it, keeping its permissions, so an interrupted save never leaves a half-written file. This works the same on servers.

If another program changed the file since you opened it, Termwire notices (when the window gets focus and every few seconds while the file is visible): a file without unsaved changes reloads, and one with changes shows a warning where you can **Compare**, **Reload** or **Overwrite**. Saving over a file that changed is never silent.

**Settings → Editor** has **Auto save** (after a pause or when leaving the file), **Format on save**, **Trim trailing whitespace** and **End files with a newline**. Closing a tab or the window, switching vaults or locking the vault by hand with unsaved files asks first. An automatic lock (after inactivity or when the computer sleeps) does not wait: save before you step away.

Files larger than **Read-only above (MB)** (8 MB by default) open read-only to stay fast, and binary files open in the [hex viewer](#viewers).

## Markdown

Markdown files open with a **live preview**: side by side with the source, the preview alone, or the source alone (<kbd>Mod</kbd>+<kbd>Shift</kbd>+<kbd>V</kbd> switches; **Settings → Editor → Markdown opens as** chooses the start). The preview follows GitHub-flavoured Markdown — tables, task lists, strikethrough — highlights code blocks, shows images next to the file, and scrolls with the source. Links open in your browser after asking.

The toolbar formats the selection: headings, bold, italic, strikethrough, inline code, lists, task lists, quotes, links, images, code blocks, tables and rules.

## Viewers

Files that are not text open in a viewer; **Open as text** or **Show as hex** is always one click away.

| Files                                             | Viewer                                                                         |
| ------------------------------------------------- | ------------------------------------------------------------------------------ |
| Images: PNG, JPEG, GIF, WebP, AVIF, BMP, ICO, SVG | Zoom, fit to window or width, actual size, rotate, background for transparency |
| Video: MP4, WebM, MOV, M4V, OGV, MKV              | The system's player (with full screen), speed and loop                         |
| Audio: MP3, M4A, AAC, WAV, OGG, Opus, FLAC        | Player with speed and loop                                                     |
| PDF                                               | Pages with zoom, page navigation and selectable text                           |
| Tables: CSV, TSV                                  | Table with a header row, sorting by column and a row filter                    |
| Anything else that is not text                    | Hex view with offset navigation                                                |

Media from servers streams over the session's SFTP channel, with seeking. Which video and audio formats play depends on the system's web view: on Linux, the GStreamer plugins (for example `gst-libav`) add formats. SVG files are shown as images, so scripts in them never run.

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

**Settings → Editor** also sets the font (by default the terminal's), size, line height and ligatures, the **syntax colours** (from the terminal theme or the app's palette), line numbers, word wrap, whitespace, the minimap, indentation guides, cursor animation, tab width and spaces, and **Reopen files after unlocking**, which remembers which files were open on this device (never their content). Editor tabs come back with their folders when you unlock.

## Keyboard shortcuts

See [Keyboard shortcuts → Editor](./keyboard-shortcuts.md#editor). All of them can be changed in **Settings → Shortcuts**; inside a file, the editor's own keys (such as <kbd>Mod</kbd>+<kbd>D</kbd> and <kbd>Mod</kbd>+<kbd>F</kbd>) come first.
