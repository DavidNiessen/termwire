---
title: Opening files
description: Open a file from the terminal in Termwire's editor (type tw and a file name, or Ctrl/⌘+click a file name in the output) on this device and on your servers, use Termwire as $EDITOR with --wait, and open files from any program with the termwire command.
---

# Opening files

Type `tw` and a file name in a terminal, and the file opens in Termwire's [editor](/guide/editor), right beside the terminal. It works the same on a server you are connected to over SSH: the file is opened and saved on the server, with nothing to download or upload.

```bash
tw notes.txt
```

You can also <kbd>Ctrl</kbd>+click (<kbd>⌘</kbd>+click on macOS) any file name the terminal prints (in the output of `ls`, a compiler error or `git status`) to open it. On this page <kbd>Mod</kbd> means <kbd>⌘</kbd> on macOS and <kbd>Ctrl</kbd> on Windows and Linux.

## Open a file with `tw`

1. In a terminal, go to the folder with the file (or use its path).
2. Type `tw` and the file's name, for example `tw notes.txt`, and press <kbd>Enter</kbd>.
3. The file opens in an editor pane on the right of the terminal, in the same tab. Click into it and edit.
4. Changes are [saved by themselves](/guide/editor#saving) a moment after you stop typing; <kbd>Mod</kbd>+<kbd>S</kbd> saves at once. Close the file with the **×** on its tab or on the pane.

A few variations:

- `tw app.py:42` opens the file at line 42, and `tw app.py:42:7` at line 42, column 7.
- `tw a.txt b.txt` opens several files (up to 20 at a time).
- `tw folder` shows the folder you are in in the [project explorer](/guide/files); `tw diff old.txt new.txt` compares two files side by side.

::: tip The file has to exist
`tw` opens files that are already there; a name that does not exist shows _… wasn't found._ To start a new file, create it first (`touch notes.txt`, then `tw notes.txt`), or use **New file** in the [project explorer](/guide/files) or the command palette.
:::

If the shell says `tw: command not found`, [shell integration](/guide/shell-integration) is not on in that terminal; see [What `tw` needs](#what-tw-needs).

## Click file names in the terminal

With shell integration, Termwire knows each terminal's working directory and turns file names in its output into links. <kbd>Ctrl</kbd>+click (<kbd>⌘</kbd>+click on macOS) one to open it:

- A **file** opens at its line and column, beside the terminal (see [Where a file opens](#where-a-file-opens)).
- A **folder** opens in the [project explorer](/guide/files).

Names are looked up on the machine the terminal runs on: this device for a local shell, or the server for an SSH session, over the session's own SFTP channel (no second login). Only names of files that exist become links, so ordinary words are left alone.

Recognised forms include:

| Form                    | Example                                                       |
| ----------------------- | ------------------------------------------------------------- |
| A path                  | `path/to/file`, `~/file`, `./file`                            |
| A file and a line       | `file:12`, `file:12:5`                                        |
| MSBuild and C#          | `file(12,5)`                                                  |
| Python tracebacks       | `File "x.py", line 12`                                        |
| A name in the directory | `README.md`, `LICENSE`, `.gitignore`, `tests`, `my notes.txt` |
| A path through a folder | `src/LICENSE` when `src` is a folder there                    |

The last two forms cover `ls`, `dir` and `Get-ChildItem` listings: any file or folder in the directory is a link where its name appears in the output, including dotfiles, names without an extension and names with spaces. Quotes, brackets and the marks `ls -F` adds (`tests/`, `run.sh*`) are not part of the name.

The directory is the one a listing lists. With [shell integration](/guide/shell-integration), Termwire knows the command each line of output came from and where it ran:

- `ls src`, `dir C:\src` or `Get-ChildItem -Path src` lists `src`, so its names are looked up there.
- `ls -R`, `ls src docs` and `Get-ChildItem` print a header above each folder's names (`src/sub:`, `Directory: C:\src`), so the names under it are looked up in that folder.
- Other output is read in the directory its command ran in, even after a later `cd`.

A command line is read as a listing for `ls` and its relatives (`ll`, `la`, `dir`, `eza`, `exa`, `lsd`) and for `Get-ChildItem` (`gci`), also behind `sudo` or piped into a filter such as `head` or `grep`. When the shell decides what is listed (`ls src/*`, `ls $DIR`), names are looked up where the command ran. The directories are read again after each command, so a file a command just created is a link too.

**Settings → Editor → File names in terminals** chooses **Ctrl/⌘ + click** (the default), a plain **Click**, or **Off**.

## The `tw` command

Shell integration (bash, zsh, fish and PowerShell, locally and over SSH) adds a small command, `termwire-open`, and `tw` as a short name for it unless a `tw` command already exists:

| Command                      | What it does                                                                                                                       |
| ---------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| `tw FILE…` / `tw open FILE…` | Opens files in the editor; `FILE:LINE` and `FILE:LINE:COL` jump to the place                                                       |
| `tw --wait FILE…` (or `-w`)  | Opens files and returns once you close them (see [Waiting for the file](#waiting-for-the-file-termwire-as-your-editor))            |
| `tw folder [DIR]`            | Shows a folder (default: the current one) in the [project explorer](/guide/files), until the terminal changes directory            |
| `tw files [DIR]`             | The same; given a file, shows the folder it is in                                                                                  |
| `tw diff A B`                | Compares two files side by side                                                                                                    |
| `tw log FILE…`               | Opens files in the [log viewer](/guide/viewers), following them as they grow                                                       |
| `tw open URL…` / `tw URL`    | Opens `http`, `https` and `mailto` links in your browser (see [Open links](/guide/scripting-terminals#open-links-in-your-browser)) |

An argument with a scheme and `://` (such as `https://…`), or a `mailto:` link, is a link, not a file: `tw open notes.md https://example.com` opens the file in the editor and the link in your browser.

`tw` also runs commands in new tabs and splits, types into terminals and reads them (`tw run`, `tw send`, `tw capture`, …): see [Scripting terminals with tw](/guide/scripting-terminals).

### Edit files on a server

`tw` works the same over SSH: run `tw /etc/nginx/nginx.conf` in an SSH session and the file opens in the editor on your screen, but it is read from and saved to the server, over the session's SFTP channel. There is nothing to install on the server, and no copy to upload afterwards.

### What `tw` needs

- **Shell integration** in the terminal. It is on for local shells. For a server, Termwire asks once after you connect (**Enable shell integration for** _host_**?**): choose **Enable**. Your answer is kept for a saved host; change it later in the host's settings under **Shell integration**. See [Shell integration](/guide/shell-integration).
- **bash, zsh, fish or PowerShell.** cmd gets shell integration, but no `tw`.
- **A file channel.** Telnet and serial sessions, and SSH sessions with SFTP turned off, have no files to open (_Files of this terminal can't be opened_).

If another command named `tw` already exists in your shell, Termwire leaves it alone, and `termwire-open` does the same as `tw`. The `tw` that the Linux `.deb` and `.rpm` packages install as a short name for the [`termwire` command](#from-any-shell-or-program) does not count: shell integration replaces it with its own, so `tw` works the same on every system, `tw folder`, `tw files`, `tw diff` and `tw log` included.

### Why other programs can't open files

`tw` only prints a terminal escape sequence that carries the session's secret shell-integration token. Other output that passes through the terminal (a `cat` of a file, a page fetched with `curl`) does not have the token, so it cannot open files in Termwire.

## Waiting for the file: Termwire as your `$EDITOR`

Some programs start an editor and wait until you are done, such as `git commit` for the commit message. `termwire --wait FILE…` (or `-w`) opens the files and returns only once you have closed all of them, so these programs can use Termwire:

```bash
git config --global core.editor "termwire --wait"
```

```bash
export EDITOR="termwire --wait" VISUAL="termwire --wait"
```

A file a program is waiting for shows **A program is waiting for this file to be closed.** with a **Done** button, which saves the file and closes it. Closing the file's editor pane, or locking the vault, lets the program go as well; <kbd>Ctrl</kbd>+<kbd>C</kbd> in the waiting terminal stops waiting.

In a terminal with shell integration, `tw --wait FILE…` does the same, also over SSH: run `tw --wait ~/.ssh/config` on a server to edit the file in Termwire and continue when you close it. Since `tw` is a shell function (an alias in PowerShell), programs that start an editor themselves (such as `git` on the server) cannot use it; they need a real command on that machine.

How it works: the waiting command creates an empty `termwire-wait-…` file in its machine's temp folder and returns when it is gone; Termwire deletes it (on that machine, over the session's SFTP channel for SSH) when the files are closed. Termwire only ever deletes files with that name.

## From any shell or program

On this device, the `termwire` command opens files too, from any terminal, script or launcher, with or without shell integration:

```bash
termwire notes.md
```

```bash
termwire open src/main.rs:12:5 README.md
```

- A file named on the command line always opens in the editor, in an editor tab of its own, and is never run.
- A folder opens a terminal tab there; `termwire open DIR` shows it in the project explorer, or in a file explorer tab.
- If Termwire is not running, it starts. Requests made while the vault is locked wait until you unlock it.

The rest of the command line (`-e`, `--working-directory`, `ssh://` links) is in [Default terminal → Command line](/guide/default-terminal#command-line).

## Other ways to open a file

- **From the [project explorer](/guide/files)**: click a file to look at it (a preview, replaced by the next file you click), double-click it to keep it open.
- **From a [file explorer tab](/guide/sftp)**: double-click a file, or choose **Open with system app** to use another program (**Settings → Editor → Open files with** sets the default).
- **By drag and drop**: drop files from Explorer, Finder or your file manager onto an editor pane; a dropped folder becomes the pane's folder if it has none.
- **From your file manager**: once Termwire is the [default app](/guide/editor#termwire-as-the-default-app-for-files) for a type, double-click a file in Explorer, Finder or your Linux file manager.
- **From the command palette** (<kbd>Mod</kbd>+<kbd>K</kbd>): **Open file…**, **New file**, and your recent files (kept across restarts with **Reopen files after unlocking**). **Open folder…** shows a folder in the project explorer.
- **Quick open** (<kbd>Mod</kbd>+<kbd>P</kbd>) in the editor: fuzzy search for files in the pane's folder and recent files.

## Where a file opens

A file opens where you are:

1. In the **editor pane you are in**, or the editor pane of the split you are in (the one you used last).
2. Otherwise **beside the terminal or file explorer you are in**: the pane is split and an editor pane opens on its right, in the same tab. Its folder is the terminal's working directory (or the folder the file explorer shows) when the file is inside it, else the file's folder.
3. Otherwise (the Home tab, settings, logs, `termwire FILE` from another program, or a split that is full) in an **editor tab of its own**: the one whose folder holds the file, or a new one.

A file that is open already in that pane is shown again (at the line asked for). Files from different hosts can share a pane: each file remembers where it lives. See [Split panes](/guide/workspaces) for moving and resizing the editor pane.

---

**Related:** [The editor](/guide/editor) · [Shell integration](/guide/shell-integration) · [Project explorer](/guide/files) · [File explorer & SFTP](/guide/sftp)
