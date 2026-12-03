---
title: Default terminal
description: Make Termwire the terminal other apps open — the command line, ssh:// links, "Open in Termwire" for folders on Windows, xdg-terminal-exec on Linux and shell scripts on macOS — and what each OS does not allow.
---

# Default terminal

Termwire can stand in for your system terminal: other programs can open a tab in it with a command, in a folder, or connected to a server from an `ssh://` link. Use it when you want "Open in Terminal", an `ssh://` link in your browser or a script you double-click to end up in Termwire rather than in the terminal that came with your system.

## Turn it on

1. Open **Settings → Terminal → Default terminal** (on desktop).
2. Switch on the integrations you want. Which ones there are depends on your system: see [Windows](#windows), [macOS](#macos) and [Linux](#linux).

Every change is made for your user only (no administrator rights), and switching an option off removes it again. The `termwire` [command line](#command-line) works without any of them.

::: tip Opening files
To make Termwire the app your file manager opens text, code, Markdown, data files, images, media or PDFs with, see [The editor → Termwire as the default app for files](/guide/editor#termwire-as-the-default-app-for-files) (**Settings → Editor → Open files with Termwire**).
:::

## Command line

```text
termwire [-e | --command | -x | --execute | -- <program> [args…]] [--working-directory <dir>] [--title <title>]
termwire ssh://user@host:port
termwire <directory>
termwire [open] [--wait] <file>[:line[:column]]…
```

`tw` is a short name for `termwire` wherever the command is installed: on Windows through App Paths (see below), on Linux through the `.deb` and `.rpm` packages. In a terminal with [shell integration](/guide/shell-integration), `tw` is the integration's own command instead (see [The `tw` command](/guide/opening-files#the-tw-command)); `termwire` still takes the options below there.

| Option                                                                      | What it does                                                                                                                                                                                                                                           |
| --------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `-e <program> [args…]`                                                      | Runs the program in a new local tab instead of your shell; the tab ends when it exits. Everything after `-e` belongs to the command. `--command`, `-x`, `--execute` and `--` are the same.                                                             |
| `-e "<program> <args>"`, `--command="<program> <args>"`                     | One string is split into words (with shell quoting, but no shell runs), as many `x-terminal-emulator` callers pass it, and as `--command=` passes it in the style of GNOME Terminal. A path that exists is never split.                                |
| `--working-directory <dir>`, `--working-directory=<dir>`, `--workdir <dir>` | Starts the tab in this directory. A directory as a plain argument does the same.                                                                                                                                                                       |
| `--title <title>`, `--title=<title>`, `-T`                                  | Names the tab.                                                                                                                                                                                                                                         |
| `ssh://user@host:port`                                                      | Opens the [saved host](/guide/hosts-and-groups) with that address, port and user (the most recently used one if there are several), or else a quick connection.                                                                                        |
| `<file>`, `open <file>[:line[:column]]`                                     | Opens the file in the [editor](/guide/opening-files#from-any-shell-or-program), at the line and column if given. A `file://` URL works too. Files are never run. `open <directory>` shows the folder in the project explorer (or a file explorer tab). |
| `--wait`, `-w`                                                              | Returns only once the opened files are closed again, so Termwire can be `$EDITOR` or git's `core.editor` (see [Waiting for the file](/guide/opening-files#waiting-for-the-file-termwire-as-your-editor)).                                              |

Options Termwire does not know are ignored, and so are paths that do not exist.

If Termwire is already running, a second `termwire …` hands its arguments to the running app, which opens the tabs and comes to the front. Requests made while the vault is locked wait until you unlock it: the lock screen covers every tab, so nothing opens behind it. That includes local terminals, although they need no secrets.

::: info What a link can do
An `ssh://` link only ever connects: the user name, host and port are used, and everything else in the link — a password, a path, a query — is ignored. Host keys are checked as usual, and nothing is run on the server. Only `-e`, which you type yourself or which a program on your computer passes, runs a command, and only in a local terminal. Arguments handed over by a second launch are length-limited and checked before anything opens.
:::

## Windows

| Setting                        | What it registers (in `HKEY_CURRENT_USER`)                                                                                                  |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------- |
| "Open in Termwire" for folders | `Software\Classes\Directory\shell`, `Directory\Background\shell` and `Drive\shell` → `termwire --working-directory "<folder>"`              |
| Handle ssh:// links            | The `Termwire.ssh` ProgID, Termwire's capabilities in `Software\RegisteredApplications`, and the `ssh` scheme if no other app registered it |
| Start from Run and Explorer    | `Software\Microsoft\Windows\CurrentVersion\App Paths\termwire.exe` and `tw.exe`, so `termwire` and `tw` work in Run, Explorer and `start`   |

- Type `termwire` or `tw` into **Explorer's address bar** to open a tab in the folder you are looking at. Windows starts such commands in the current folder, and Termwire opens a local tab wherever it is started without arguments, except from its own folder (Start menu and taskbar shortcuts start there, and open no tab) or the Windows folder. The same works from <kbd>Win</kbd>+<kbd>R</kbd> (your user folder) and for `start tw` in a terminal.
- `tw` is only registered if no other program uses the name, and switching the option off only removes it if it still points at Termwire.
- On Windows 11 the folder entry is in the classic menu: right-click → **Show more options**, or <kbd>Shift</kbd>+right-click. The compact Windows 11 menu only shows entries of packaged apps.
- If another app is already chosen for `ssh://` links, Windows keeps using it. Termwire then says so and opens **Settings → Apps → Default apps → Termwire**, where you pick it for `SSH`.
- Uninstalling with the setup `.exe` removes the entries. With the `.msi`, switch the options off first.

### Why Termwire is not in "Default terminal application"

Windows 11 (and Windows 10 since KB5026435) lets you choose a **Default terminal application** under **Settings → System → For developers** or in Windows Terminal's settings. That list is not open to ordinary programs:

- It only contains packaged apps. Windows reads it from the app extension catalog: a terminal must be an MSIX package that declares the `com.microsoft.windows.terminal.host` app extension, and the list pairs it with a `com.microsoft.windows.console.host` extension from the same package ([`DelegationConfig.cpp`](https://github.com/microsoft/terminal/blob/main/src/propslib/DelegationConfig.cpp)).
- The console host hands a new console over through COM: it creates the terminal's out-of-process server and calls `ITerminalHandoff3::EstablishPtyHandoff` ([`ITerminalHandoff.idl`](https://github.com/microsoft/terminal/blob/main/src/host/proxy/ITerminalHandoff.idl)). Marshalling that interface needs the `OpenConsoleProxy.dll` proxy that Windows Terminal registers in its package manifest ([`Package.appxmanifest`](https://github.com/microsoft/terminal/blob/main/src/cascadia/CascadiaPackage/Package.appxmanifest)).

Termwire is installed with an NSIS setup or an MSI, not as an MSIX package, so it cannot register these extensions. Writing the delegation CLSIDs into `HKEY_CURRENT_USER\Console\%%Startup` by hand would depend on Windows Terminal's own console host and proxy and is not something Termwire does. Windows Terminal stays your default for console programs; use the options above to open Termwire from Explorer, links and Run.

## macOS

macOS has no system-wide default terminal. Like other Terminal alternatives, Termwire declares in its `Info.plist` that it can open `ssh://` links, shell scripts and folders, and can make itself the default through Launch Services:

| Setting             | What it does                                                                                                                           |
| ------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| Handle ssh:// links | Makes Termwire the default app for `ssh://` (switching it off gives the links back to Terminal).                                       |
| Open shell scripts  | Makes Termwire the default app for `.command` and `.tool` (`com.apple.terminal.shell-script`) and `.sh` (`public.shell-script`) files. |

- Double-clicking an executable script runs it in a new tab in your home folder, as Terminal does. A script that is not executable opens a shell in its folder instead, and a script downloaded from the internet (it carries the quarantine flag) asks before it runs.
- Drag a folder onto Termwire in the Dock, or run `open -a Termwire ~/projects`, to open a tab there.
- For a Finder menu entry, create a **Quick Action** in Automator or Shortcuts that receives folders in Finder and runs the shell script `open -a Termwire "$@"`.

## Linux

The packages (`.deb`, `.rpm`, AppImage) ship a desktop entry, `Termwire.desktop`, that declares Termwire a terminal emulator and `ssh://` handler:

```ini
Exec=termwire %U
Categories=System;TerminalEmulator;
MimeType=x-scheme-handler/ssh;
X-TerminalArgExec=-e
X-TerminalArgDir=--working-directory=
X-TerminalArgTitle=--title=
```

| Setting                            | What it does                                                                                                                                                                                                                                                                                        |
| ---------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Make Termwire the default terminal | Puts `Termwire.desktop` first in `~/.config/xdg-terminals.list` (and in a desktop-specific list such as `gnome-xdg-terminals.list` if you have one), the [xdg-terminal-exec](https://gitlab.freedesktop.org/terminal-wg/specifications) choice used by launchers and file managers that support it. |
| Handle ssh:// links                | Runs `xdg-mime default Termwire.desktop x-scheme-handler/ssh` (or edits `~/.config/mimeapps.list`). Switching it off gives the previous handler back.                                                                                                                                               |

The `.deb` and `.rpm` packages also link `/usr/bin/tw` to `termwire`, unless another package already uses that name; uninstalling removes the link again. Shells with shell integration use their own `tw` instead, which also knows `tw folder`, `tw files`, `tw diff` and `tw log`.

Without an installed desktop entry (an AppImage, a source build), Termwire writes one for itself to `~/.local/share/applications/Termwire.desktop` and removes it again when both options are off.

### x-terminal-emulator (Debian, Ubuntu)

Many programs on Debian and Ubuntu start `x-terminal-emulator`, which the alternatives system points at one terminal. Changing it needs root, so Termwire leaves it to you. Termwire accepts the `-e` and `-T` options that callers use, in both the `-e cmd args…` and `-e "cmd args"` forms:

```bash
sudo update-alternatives --install /usr/bin/x-terminal-emulator x-terminal-emulator /usr/bin/termwire 20
sudo update-alternatives --config x-terminal-emulator
```

### Desktop environments

- **GNOME** has no setting for the default terminal. Where xdg-terminal-exec is installed (for example on recent Ubuntu releases), GNOME uses it to start programs that need a terminal, so the first option applies. A file manager's own "Open in Terminal" entry may still open the terminal that provides it.
- **KDE Plasma**: choose Termwire in **System Settings → Default Applications → Terminal Emulator**; it is listed because of `TerminalEmulator` in its desktop entry.

## Phones and tablets

Android, iOS and iPadOS have no default terminal, so the section is hidden there.

See also: [The terminal](/guide/terminal) · [Terminal profiles](/guide/terminal#terminal-profiles) · [Opening files](/guide/opening-files)
