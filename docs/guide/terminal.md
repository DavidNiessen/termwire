---
title: The terminal
description: "Termwire's terminal for SSH, Mosh, Telnet, serial and local shells: tabs, terminal profiles, search, zoom, links, highlighted output, paste guard, password prompts, triggers, tmux, notifications, inline images and more."
---

# The terminal

Termwire is a full terminal app, for SSH, Mosh, Telnet and serial sessions as well as local shells. You can open as many tabs as you like, split them into panes, and work in each the way you would in any terminal, with extras such as command blocks, autocomplete and a history list right at the prompt.

The features work the same over SSH and on your own computer: what they need from the remote machine is read over the session's own connection, and nothing is ever run on the server for them. This page covers the basics; the bigger features have pages of their own (see [Learn more](#learn-more)).

<kbd>Mod</kbd> is <kbd>⌘</kbd> on macOS and <kbd>Ctrl</kbd> on Windows and Linux.

## Tabs

| Action                   | Windows / Linux                                                             | macOS                                                                            |
| ------------------------ | --------------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| New terminal tab         | <kbd>Ctrl</kbd>+<kbd>T</kbd>, <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>T</kbd> | <kbd>⌘</kbd>+<kbd>T</kbd>                                                        |
| Close tab                | <kbd>Ctrl</kbd>+<kbd>W</kbd>, <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>W</kbd> | <kbd>⌘</kbd>+<kbd>W</kbd>                                                        |
| Reopen closed tab        | <kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>Shift</kbd>+<kbd>T</kbd>                | <kbd>⌘</kbd>+<kbd>⇧</kbd>+<kbd>T</kbd>                                           |
| Connect to a host…       | <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>N</kbd>                               | <kbd>⌘</kbd>+<kbd>O</kbd>                                                        |
| Split right              | <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>D</kbd>                               | <kbd>⌘</kbd>+<kbd>D</kbd>                                                        |
| Split down               | <kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>Shift</kbd>+<kbd>D</kbd>                | <kbd>⌘</kbd>+<kbd>⇧</kbd>+<kbd>D</kbd>                                           |
| Go to the pane left…     | <kbd>Alt</kbd>+<kbd>←</kbd> (and the other arrows)                          | <kbd>⌘</kbd>+<kbd>⌥</kbd>+<kbd>←</kbd> (and the other arrows)                    |
| Rename tab               | <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>R</kbd>                               | <kbd>⌘</kbd>+<kbd>⇧</kbd>+<kbd>R</kbd>                                           |
| Next / previous tab      | <kbd>Ctrl</kbd>+<kbd>Tab</kbd>, <kbd>Ctrl</kbd>+<kbd>PgDn/PgUp</kbd>        | <kbd>⌃</kbd>+<kbd>Tab</kbd>, <kbd>⌘</kbd>+<kbd>⇧</kbd>+<kbd>]</kbd>/<kbd>[</kbd> |
| Go to tab 1–8, last tab¹ | <kbd>Ctrl</kbd>+<kbd>1</kbd>…<kbd>8</kbd>, <kbd>9</kbd>                     | <kbd>⌘</kbd>+<kbd>1</kbd>…<kbd>8</kbd>, <kbd>9</kbd>                             |

¹ The pinned Home tab is 1. On Windows and Linux, <kbd>Alt</kbd>+<kbd>1</kbd>…<kbd>9</kbd> works too.

### Open tabs

- **New terminal tab** opens a local shell on desktop (the default [terminal profile](#terminal-profiles)) in the directory of the local tab you are in. On phones and tablets, where there is no local shell, it opens the connection picker.
- The **▾** next to the title bar's **+** opens a new tab with any terminal profile (or the connection picker); <kbd>Mod</kbd>+<kbd>Shift</kbd>+<kbd>1</kbd>…<kbd>9</kbd> opens the first nine profiles directly, and the command palette has a **New terminal: …** entry for each.
- **Duplicate** (tab menu or command palette) opens another connection to the same host (or another local shell in the same directory) right next to the tab.
- **Split** a tab to the right or down (the split button in the title bar, the tab's right-click menu, a pane's header or the shortcuts above): the new pane is another connection to the same host (or a local shell with the same profile, in the same directory). Dragging another tab onto a terminal shows the two side by side. In a split, <kbd>Mod</kbd>+<kbd>W</kbd> closes only the focused pane, and when one pane is left it becomes a normal tab again. Drag dividers to resize panes, drag a pane's header to move it, and maximize a pane while you work in it; see [Split panes](/guide/workspaces).

### Name tabs

**Tab title** (**Settings → General**) chooses what a terminal tab is called:

- **Host or profile name** (default): the saved host's label (`user@host` for a quick connection), the [terminal profile](#terminal-profiles)'s name for a local shell (_PowerShell_, _bash_, _Ubuntu (WSL)_), or the port for a serial connection.
- **Working directory**: the last folder of the shell's current directory (`~` at home), reported by [shell integration](/guide/shell-integration).
- **Shell title**: whatever the shell or program sets as the title (often the directory, or the path of `powershell.exe`).
- **Running program**: the program of the command running (`vim`, `npm`), else the host or profile name.

Each falls back to the host or profile name when there is nothing to show. Pointing at a tab shows the full title the shell set or the directory. The headers of [split panes](/guide/workspaces) follow the same setting, and a split tab is called after its focused terminal (or its first one while a file explorer or editor pane has the focus).

**Double-click** a tab (or press <kbd>F2</kbd> on it) to rename it; a renamed tab keeps its name whatever the shell sets or the Tab title setting says (a renamed split tab no longer follows its terminals). Clear the name to hand the title back.

### Close and reopen tabs

- Closing a tab or pane in which a command is still running (known with [shell integration](/guide/shell-integration)) asks first, so a stray <kbd>Ctrl</kbd>+<kbd>W</kbd> does not end a long job.
- **Right-click** a tab for duplicate, rename, close, close other tabs and close tabs to the right.
- Right after you close a tab or pane, a message offers **Undo** for a few seconds (on phones too). Closing several tabs at once (close other tabs, close tabs to the right) undoes as one.
- **Reopen closed** in a tab's menu lists the last 20 tabs, panes and split tabs you closed, newest first, each with its icon and title (a pane also says which split it goes back to). <kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>Shift</kbd>+<kbd>T</kbd> (<kbd>⌘</kbd>+<kbd>⇧</kbd>+<kbd>T</kbd> on macOS) reopens the newest; the command palette has **Reopen closed tab or pane** and lists them under **Recently closed**.
- What you reopen comes back where it was: a tab at its place in the tab bar, a pane in its split next to the pane beside it, at the size it had (if that pane is gone, next to what is left of the split; if the split is gone, as a tab of its own), and a split tab with its layout, sizes, focused pane and names. A split that turned back into a tab when you closed its other pane becomes a split again.
- A terminal reopens as a new connection to the same host, or a local shell with the same profile in the folder it was in (a shell on a host starts in the host's home folder, as with **Reopen tabs on start**). A file explorer opens at the folder it showed, an editor with the files it had open, read again from disk: unsaved changes you chose to discard when closing it stay discarded. With **Keep their output** on (it is by default), a reopened terminal shows the blocks it had above its new session, as below; that output is only kept in memory.
- The list holds references to hosts, folders and files, never passwords or file contents. It is kept in memory only: it is cleared when the vault locks and when you quit.
- **Reopen tabs on start** (**Settings → General**) reopens your terminal tabs and splits after you unlock. Host references and directories are saved, encrypted in this device's vault, and never synced. With **Keep their output** (on by default) a reopened terminal also shows the blocks of its last session above the new one, under a line that says when that session was; the newest 5,000 lines are kept, in the same vault. Only [block rendering](/guide/command-blocks#block-rendering) keeps output: in classic rendering, and for a command still running when you quit, nothing is saved.
- With **Resume programs** (on by default), a reopened terminal also starts the program that was running in it again (an editor, a REPL, a coding agent), if the program supports it, whether it was reopened on start or with **Reopen closed**. A duplicated or split terminal does not. See [Resume programs](#resume-programs).
- With **Keep local terminals running when Termwire closes** (desktop, on by default), local terminals keep running while Termwire is closed or the vault is locked, and a reopened tab shows the same shell again. See [Background terminals](#background-terminals).

::: tip Ctrl+W and Ctrl+T in the shell
On Windows and Linux, <kbd>Ctrl</kbd>+<kbd>W</kbd> closes the tab in every terminal, also at a bash, zsh or fish prompt (over SSH too); <kbd>Ctrl</kbd>+<kbd>Backspace</kbd> deletes the word before the cursor there. Full-screen programs (vim, nano, tmux…) still get <kbd>Ctrl</kbd>+<kbd>W</kbd>. bash, zsh and fish keep <kbd>Ctrl</kbd>+<kbd>T</kbd> (swap characters) while their terminal has the focus; there <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>T</kbd> opens a tab. See [Keys that stay with the shell](/guide/keyboard-shortcuts#keys-that-stay-with-the-shell). Every shortcut can be changed in **Settings → Shortcuts**.
:::

## Background terminals

On Windows, macOS and Linux, local terminals can keep running when you quit Termwire, lock the vault or install an update: a build, a server or a coding agent goes on, and the reopened tab shows the terminal as it is now, with its screen and scrollback, instead of a new shell.

- It is on when both **Reopen tabs on start** and **Keep local terminals running when Termwire closes** (**Settings → General**, on by default) are on. It applies to local terminals opened after turning it on; SSH, Mosh, Telnet, serial and container sessions always end with the app.
- Closing a tab ends its terminal, as before. Quitting, locking and updates only let go of it. **Reopen closed**, **Duplicate** and a new split start a new shell (a reopened one [resumes its program](#resume-programs)).
- The [quick terminal](#quick-terminal) always ends with the app: it starts a new shell each time Termwire starts.
- A terminal attached to again is the same terminal for [`tw`](/guide/scripting-terminals): its id (`$TERMWIRE_TERMINAL`) and `tw` in it keep working. [Program status](/guide/program-status), [detected ports](/guide/port-forwarding#ports-detected-in-a-terminal), triggers and notifications come from what it prints after you attach: the screen drawn again does not report ports or ring anything a second time.
- **Settings → General → Background terminals** lists the local terminals of the open vault that run in the background: what runs in them (with [shell integration](/guide/shell-integration)) or their title, their directory, shell and when they started. **Show** goes to the tab that shows one, **Open** attaches a new tab to it, and **End** stops it and everything running in it (after asking).
- A terminal belongs to the vault it was opened in: other vaults neither list nor attach to it. While the vault is locked, nothing is shown, and its terminals keep running.
- Background terminals end when you sign out or restart the computer. A reopened tab whose terminal has ended says so and starts a new shell, which then [resumes the program](#resume-programs) that ran in it, if the program supports it.

How it works: the first local terminal starts a small background process, `termwire session-host` (the same program, started on demand, never at login). It runs the shells and keeps each terminal's screen and its newest 1,000 lines of scrollback, and the app connects to it over a private local connection that only your user account can use (see [Session host](/security/#session-host)). It exits by itself a few seconds after its last terminal ends and the app has gone. After an update, terminals that were started by the previous version keep running in its host until they end, marked **Earlier version** in the list, and new terminals start in the new version's host.

Some things are kept only while a tab is attached:

- What the terminal printed while no tab showed it is part of its scrollback, but [session logs](/guide/session-logs) and the saved output of **Keep their output** have a gap for that time.
- The [command blocks](/guide/command-blocks) of earlier commands come back as the terminal's scrollback, without their separators, exit status and duration (in block rendering, as one block); the prompt the shell waits at and the commands after it are blocks as usual.
- Questions programs ask the terminal (such as where the cursor is) are answered by the host while no tab is attached; images and other things the host does not keep come back only when the program draws them again.
- A status a program reported (progress, waiting for you) shows again when the program next reports it; `tw` requests made while no tab was attached are not answered.

## Resume programs

Programs that support it tell Termwire the command that brings them back, such as `vim notes.md` or `my-agent --resume 4f2c`. When a terminal is [reopened](#close-and-reopen-tabs), on start or after you closed it, Termwire runs that command again, so you are back in your editor, REPL or agent session instead of at a bare prompt.

- The program is started in the directory it named, as the program itself: a shell function or alias with the same name is not used. If it was the terminal's first process (a [terminal profile](#terminal-profiles) that runs it instead of a shell), it starts in place of the shell again; otherwise Termwire types the command at the shell's first prompt, where it runs as a job of your shell, after your startup files.
- A note at the top of the terminal says what was resumed (**Resumed: vim notes.md**), with a link to the settings. Close it with **×**; it also goes away by itself.
- If a program cannot be resumed (the shell's prompt never comes, or it is cmd), the note says so. A program that fails to start is not tried again.
- Only one program is resumed per terminal: the one that started the others (an agent rather than the editor it opened), else the first one that registered.
- Programs that end on purpose (`:q`) say so, and are not resumed. One that was stopped (killed, crashed) is forgotten when the shell reports that its command ended or, in local terminals, when its process is gone.

### Settings

- **Resume programs** (**Settings → General**, under **Reopen tabs on start**; on by default) turns it on or off. It applies to terminals opened after turning it on: only those offer their programs to register.
- **Ask before resuming** (off by default) shows the command in the terminal with **Resume** and **Don't resume** first. A program you don't resume is forgotten.
- Each host and group has its own **Resume programs** in its **Integration** settings (inherited like the other host settings): **Default (from Settings)**, **Resume**, **Ask first** or **Don't resume**. With **Don't resume**, its shells are not offered to register at all.
- Commands are saved with the open tabs, encrypted in this device's vault, and never synced.

### Where it works

| Terminal                                        | Resume programs                                                                          |
| ----------------------------------------------- | ---------------------------------------------------------------------------------------- |
| Local shells (bash, zsh, fish, PowerShell, WSL) | Yes, with [shell integration](/guide/shell-integration) for programs typed at the prompt |
| SSH sessions, on desktop, tablets and phones    | Yes, with shell integration loaded (it carries the token to the shell)                   |
| cmd                                             | Only a program that was the terminal's first process                                     |
| Mosh, Telnet, serial, containers                | No: these sessions have no shell integration to carry the token, or no shell of yours    |

When Termwire itself runs as root, its terminals do not offer programs to register.

### For program authors

Programs register with the open **program resume** protocol, `OSC 7577`. A terminal that supports it puts a random token, different for each terminal, in the environment variable `OSC7577_TOKEN` of the shell it starts (over SSH, Termwire's shell integration sets it in the remote shell). Its presence is how a program knows it can register; there is no query and no reply.

A report is `ESC ] 7577 ; <body> ST` (`ST` is `ESC \` or `BEL`), written to the terminal. The body is `key=value` pairs separated by `:`:

| Key     | Value                                                                                                                       |
| ------- | --------------------------------------------------------------------------------------------------------------------------- |
| `pid`   | the process the command restores (usually your own)                                                                         |
| `time`  | the current Unix time in seconds                                                                                            |
| `argv`  | the command, as comma-separated base64 elements, one literal argument each; the first is a command name or an absolute path |
| `cwd`   | optional: the base64 absolute directory to run it in                                                                        |
| `clear` | `1` forgets your record: send it when you exit on purpose (not on `SIGHUP` or `SIGTERM`)                                    |
| `need`  | optional: comma-separated keys the terminal must understand, else it rejects the report                                     |
| `mac`   | always last: the lowercase hex SHA-256 of the body before `:mac=`, a `:`, and the token                                     |

The token is only used to compute `mac`; never print it. Because of it, text that merely passes through the terminal (a file shown with `cat`, a server's output) cannot register anything. Termwire ignores a report with a wrong `mac`, a `time` more than five minutes from its clock, or one older than the last report of that `pid`. A report that passes those checks but is otherwise invalid (a relative program path, a control character in an argument) is rejected and removes that process's record. Reports of up to 8 KiB, up to 64 arguments of up to 4 KiB each, and 8 programs per terminal are kept.

A program in a shell script, with `sha256sum` (or `shasum` on macOS):

```sh
# Run me again as `notes --resume` in this directory.
if [ -n "$OSC7577_TOKEN" ]; then
  b64() { printf '%s' "$1" | base64 | tr -d '\n'; }
  body="pid=$$:time=$(date +%s):argv=$(b64 notes),$(b64 --resume):cwd=$(b64 "$PWD")"
  mac=$(printf '%s:%s' "$body" "$OSC7577_TOKEN" |
    { sha256sum 2>/dev/null || shasum -a 256; } | cut -d' ' -f1)
  printf '\033]7577;%s:mac=%s\033\\' "$body" "$mac"
fi
```

To forget the record on exit, send the same with `body="pid=$$:time=$(date +%s):clear=1"`.

A program that runs other programs with fewer rights (a sandbox, another user) removes `OSC7577_TOKEN` from their environment, so they cannot register commands that would run with yours.

## Terminal profiles

On desktop, a local terminal tab starts one of your **terminal profiles**: a program with its arguments, an optional start directory and environment variables.

### Shells found on your computer

The first time you unlock on a computer, Termwire looks for the installed shells and adds a profile for each:

- **Windows:** Windows PowerShell, PowerShell 7 (`pwsh` on `PATH` or in its usual install folders), Command Prompt, Git Bash (Git for Windows' `bin\bash.exe`, as a login shell), every installed WSL distribution (started with `wsl.exe -d <name>` in its Linux home directory) and, when Visual Studio or its Build Tools are installed, the Developer Command Prompt and Developer PowerShell.
- **macOS and Linux:** your login shell (`$SHELL`) and the other shells listed in `/etc/shells` (zsh, bash, fish, …), each as a login shell.

Only Windows PowerShell and Command Prompt (on macOS and Linux, your login shell) are shown in the new-tab menus at first; the other shells found are added hidden, so turn on the ones you want in Settings.

### Manage profiles

In **Settings → Terminal → Terminal profiles**:

- add your own (any program, e.g. `nu` or `ssh.exe jumphost`), edit, reorder or hide profiles, and choose the **Default profile**;
- run **Detect shells** again after installing a new one (it only adds profiles; your changes to existing ones stay);
- **New tab opens** chooses what <kbd>Mod</kbd>+<kbd>T</kbd> starts: the **Default profile** (the default) or the **Last used profile** (remembered across restarts).

Profiles name programs on this computer, so they are stored in this device's vault only and never synced. Each profile can have its own **terminal theme** (in the profile editor, or from the **Themes** tab of the terminal side panel while one of its tabs is open); without one it uses the colour scheme from **Settings → Appearance → Terminal** (by default, the active [theme](/guide/appearance)'s own).

[Shell integration](/guide/shell-integration#local-shells) loads by itself into the shells of your profiles (PowerShell, cmd, bash, zsh and fish; WSL shells get it typed in at the first prompt).

## Search

<kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>F</kbd> (<kbd>⌘</kbd>+<kbd>F</kbd> on macOS) searches the output. Results update as you type and show the match count, and the search can match case, whole words or a regular expression. With [block rendering](/guide/command-blocks#block-rendering) it goes through the cards and then the output of a command that is still running; to search a single block, use **Find within block** in the [block menu](/guide/command-blocks#block-menu).

## Zoom and clear

- **Zoom** the terminal's font with <kbd>Mod</kbd>+<kbd>=</kbd> (larger), <kbd>Mod</kbd>+<kbd>-</kbd> (smaller) and <kbd>Mod</kbd>+<kbd>0</kbd> (back to normal).
- <kbd>Ctrl</kbd>+**mouse wheel** zooms too (<kbd>⌘</kbd> or <kbd>Ctrl</kbd>+wheel on macOS), one step per notch, as does a **pinch** on a trackpad. The rest of the window does not zoom.
- Zoom applies to that terminal only; the font and its normal size are set under [Appearance](/guide/appearance).
- **Clear** the terminal with <kbd>Mod</kbd>+<kbd>Shift</kbd>+<kbd>K</kbd>.

## Links

<kbd>Ctrl</kbd>+click (<kbd>⌘</kbd>+click on macOS) a web address in the output, or a link a program printed as a hyperlink (OSC 8), to open it. Termwire first asks **Open this link in your browser?** and shows the full address, so a link cannot take you somewhere other than it says; **Open link** opens it in your browser.

Only `http`, `https` and `mailto` links open; links of any other kind are ignored. [Hint mode](#hint-mode) can open links from the keyboard.

File names in the output (`src/main.rs:12:5` in a compiler error, a Python traceback) open in Termwire's editor the same way; see [Opening files](#opening-files).

## Select and copy text

- Select text with the mouse and copy it with the right-click menu or the keyboard. On Windows and Linux, <kbd>Ctrl</kbd>+<kbd>C</kbd> copies while text is selected (otherwise it interrupts the command, as usual), <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>C</kbd> copies too, and <kbd>Ctrl</kbd>+<kbd>V</kbd> or <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>V</kbd> pastes. On macOS, <kbd>⌘</kbd>+<kbd>C</kbd> copies and <kbd>⌘</kbd>+<kbd>V</kbd> pastes, so <kbd>⌃</kbd>+<kbd>C</kbd> always interrupts.
- **Copy on select** and **Right-click to paste** (**Settings → Terminal → Behaviour**) work as in many Linux terminals: selecting copies, and a right-click pastes instead of opening the menu.
- Programs such as tmux and vim can copy to your clipboard with OSC 52; **Remote clipboard writes (OSC 52)** in the same place chooses **Ask**, **Allow** or **Deny**.

### Hint mode

<kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>Space</kbd> (<kbd>⌘</kbd>+<kbd>⇧</kbd>+<kbd>Space</kbd> on macOS) labels everything worth grabbing on screen: links, IP addresses (with ports), file paths (with `:line:column`), UUIDs, git commits and other hex ids, with a letter or two, home row first.

- Type a label to **copy** that text.
- Hold <kbd>Shift</kbd> on the last letter to **type it at the prompt** instead, or, for a link, to open it.
- <kbd>Backspace</kbd> takes back a letter and <kbd>Esc</kbd> leaves; clicking a label works too.

The same text gets the same label everywhere on screen.

### Copy mode

<kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>X</kbd> (<kbd>⌘</kbd>+<kbd>⇧</kbd>+<kbd>X</kbd> on macOS) selects text in the output and scrollback with the keyboard, the way vi does. A cursor appears where the terminal's cursor is (or at the bottom of the screen when you have scrolled back), and the view follows it.

| Keys                                                                                                                        | What they do                                                |
| --------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------- |
| <kbd>h</kbd> <kbd>j</kbd> <kbd>k</kbd> <kbd>l</kbd>, arrows                                                                 | Move by a character or a line                               |
| <kbd>w</kbd> <kbd>b</kbd> <kbd>e</kbd>                                                                                      | Next word, start of the word, end of the word               |
| <kbd>0</kbd> <kbd>^</kbd> <kbd>$</kbd>                                                                                      | Start of the line, first character, end of the text         |
| <kbd>g</kbd> <kbd>G</kbd>                                                                                                   | Top and bottom of the scrollback                            |
| <kbd>H</kbd> <kbd>M</kbd> <kbd>L</kbd>                                                                                      | Top, middle and bottom of the screen                        |
| <kbd>Ctrl</kbd>+<kbd>U</kbd> / <kbd>D</kbd>, <kbd>Ctrl</kbd>+<kbd>B</kbd> / <kbd>F</kbd>, <kbd>PgUp</kbd> / <kbd>PgDn</kbd> | Half a page, a page                                         |
| <kbd>v</kbd> / <kbd>V</kbd>                                                                                                 | Select characters / whole lines (press again to stop)       |
| <kbd>o</kbd>                                                                                                                | Jump to the other end of the selection                      |
| <kbd>y</kbd>, <kbd>Enter</kbd>                                                                                              | Copy the selection (or the line under the cursor) and leave |
| <kbd>Esc</kbd>, <kbd>q</kbd>                                                                                                | Drop the selection, or leave                                |

Nothing you press in copy mode reaches the shell. With block rendering, copy mode shows the whole terminal until you leave it.

## Highlighted output

Termwire colours useful things in the output of your commands (prompts and command lines are left alone):

- errors and warnings (`error`, `failed`, `denied`, `warning`, `timeout`, …), success words (`ok`, `done`, `passed`, `active (running)`, …) and debug words;
- IP and MAC addresses, dates, UUIDs, commit hashes and HTTP status codes.

These are drawn in the colours of the terminal's colour scheme, so they suit it in light and dark themes and change with it: errors and failing status codes in its red, warnings in its yellow, success words and successful status codes in its green, dates in its magenta, UUIDs and MAC addresses in its cyan, IP addresses in its blue, hashes in its bright magenta and debug words in its bright black.

Add your own patterns with colours under **Settings → Terminal → Custom output highlighting**: **Add rule**, a regular expression (for example `prod-\w+`), a colour and **Match case** if you want it.

To turn output highlighting off, turn off **Highlight keywords (error, warning, IPs)** in the same place. Your own patterns are only applied while it is on.

The command line you type is coloured too; see [Syntax highlighting](/guide/autocomplete#syntax-highlighting).

## Paste guard

Pasting a command Termwire rates as high or critical risk at a shell prompt (`curl … | sh`, `rm -rf /`, `mkfs`, a force push) first shows what it does and asks. Several lines pasted into a program without bracketed paste are shown before they run, too.

Turn the risk check off with **Check risky pastes** in **Settings → Terminal → Behaviour**.

### Risk ratings

Pasted commands, and commands the [local AI](/guide/local-ai) suggests, are rated by a deterministic risk checker that recognizes destructive patterns (recursive deletes, disk writes and formatting, permission changes, firewall flushes, SQL drops, force pushes, `curl … | sh`, fork bombs and more) including inside `sudo`, `sh -c '…'` and `ssh host '…'`. The rating is a hint for you, not a security boundary.

## Password prompts

When a command on a saved host asks for a password (`[sudo] password for me:`, `Password:`, `doas (me@host) password:`) and the host has a saved password (its own or its identity's), Termwire offers it right under the prompt.

- <kbd>Mod</kbd>+<kbd>Enter</kbd> (or **Fill**) types it, followed by Enter.
- <kbd>Esc</kbd> dismisses the offer, and typing answers the prompt yourself as usual.

The password goes from the vault straight to the session: it never reaches the app's interface. Before typing it, the core checks again that the terminal's last line is a password prompt and, with [shell integration](/guide/shell-integration), that a command is running, so it never lands on your command line or in your history. Termwire then asks in a system dialog, naming the host, the prompt and the command running: the prompt is only text that the server can print, and the password goes to whatever reads the terminal (another server after `ssh`, for example). Prompts for a new password, a key passphrase or a PIN are not offered.

Turn the offer off with **Offer saved passwords at password prompts** in **Settings → Terminal → Behaviour**.

## Detected ports

When a program in the terminal says it listens on a port (`http://localhost:5173/`, `listening on port 3000`), a notice offers to forward it through the session's connection and open it in your browser, in one click; a local terminal's port is just opened. The **Ports** view of the side panel lists every port found, and on Linux SSH hosts the ports the host listens on, read from `/proc/net/tcp` over SFTP. See [Ports detected in a terminal](/guide/port-forwarding#ports-detected-in-a-terminal).

## Triggers

A trigger watches the output of your terminals for a regular expression and acts on a matching line. Add them under **Settings → Terminal → Triggers**, with one of these actions:

- **Notify** shows the line, with a link back to the tab;
- **Ring the bell** rings the tab's bell (a flash or a tone, as set under **Bell**);
- **Offer a snippet** shows the line with a button that puts the snippet on the prompt, for example, offer a restart snippet when `Connection refused` appears. It is never run on its own.

**Hosts** limits a trigger to hosts whose name or a tag contains the text (`prod`); leaving it empty applies it everywhere, local shells included.

Only complete lines of output are checked (with [shell integration](/guide/shell-integration), never the prompt or the command you typed) and not inside full-screen programs. A trigger fires at most once every five seconds per terminal, so a log scrolling past cannot flood the screen. A tab you are not looking at gets a bell when one fires.

## Notifications and the bell

- **Tab activity**: a tab shows a spinner while a command runs in it, and a check, a cross or a bell when a command finished, failed or the bell rang while you were elsewhere.
- **Long commands**: when a command that ran 10 seconds or longer finishes while you are in another tab or app, Termwire tells you. Change the threshold, or turn it off with `0`, with **Notify when long commands finish** in **Settings → General → Notifications**.
- **The bell**: **Bell** in **Settings → General → Notifications** chooses **Flash**, **Sound** or **Off**. Bells that only answer a key at the prompt are left out: bash, zsh and fish ring when a key has nothing to do (<kbd>Backspace</kbd> on an empty line, <kbd>Tab</kbd> with no completion, an arrow at the end of the line), and Termwire does not flash or beep for those. Bells from programs (`printf '\a'`, a finished build) ring as set.
- **Notifications from programs**: a program can raise a notification with `OSC 9` or `OSC 777`, for example `make && printf '\e]9;Build done\a'` or `printf '\e]777;notify;deploy;finished\a'`. It appears with a link back to the tab, and a tab you are not looking at gets a bell. The text is shown as plain text, and a program printing many of them in a row is limited to a few. Turn them off with **Notifications from programs** in **Settings → General → Notifications**.
- **Program status**: coding agents, builds and test runners can report whether they are working, need you, are done or failed (`OSC 7501`, or `OSC 9;4` progress). Tabs and pane headers show it, and the terminals that need you are listed in the title bar. See [Program status](/guide/program-status).

## tmux

Run `tmux -CC` (or `tmux -CC attach` to get back to a running session) and Termwire draws tmux natively: its **windows become tabs** in a strip above the terminal and the **panes of a window become terminals of their own**, laid out exactly as tmux lays them out, each with its own scrollback and selection. Everything you type goes to the pane you are in.

- Click a tab to switch windows, **+** for a new window, × to close one; the buttons on the right split the current pane to the right or downwards. tmux's own key bindings and commands work too; Termwire follows what tmux reports.
- The panes' size follows the terminal's: resize the window or the split and tmux re-lays them out.
- **Detach** leaves tmux running on the server; so does a dropped connection. `tmux -CC attach` brings everything back, with each pane's recent history.

This needs tmux 3.2 or newer on the server. Turn it off with **tmux integration** in **Settings → Terminal → Behaviour**; `tmux -CC` then prints tmux's raw protocol instead.

## Inline images

Programs can draw images with Sixel or the iTerm2 image protocol: `imgcat`, `chafa`, `timg`, `img2sixel`, plots from Python and Jupyter console. Images use up to 64 MB per terminal; when that is used up the oldest are dropped. Turn them off with **Inline images** in **Settings → Terminal → Behaviour**.

## Screen readers

Turn on **Screen reader support** in **Settings → Terminal → Behaviour** so NVDA, JAWS, VoiceOver and Orca can read the output and announce new lines. It is off by default because it keeps an extra copy of the screen.

## Drop files to upload

Drag files or folders from your file manager onto an SSH terminal to upload them into the shell's working directory (known with [shell integration](/guide/shell-integration); otherwise the home directory). They go over the session's own connection (no second login) through the same transfers as [file explorer tabs](/guide/sftp), and a file with the same name is kept next to it, not overwritten.

## AI in the terminal

With [Local AI](/guide/local-ai) turned on:

- type `# what you want` at the prompt and press <kbd>Enter</kbd> (with [shell integration](/guide/shell-integration), so that `#` lines elsewhere (in a heredoc or a REPL) are left alone). <kbd>Ctrl</kbd>+<kbd>&#96;</kbd> puts the `# ` in front of the line for you, and selected terminal text goes to the model as context;
- after a command fails, **Fix with AI** in its [block menu](/guide/command-blocks#block-menu) suggests a corrected command from the command and its output.

Everything happens right in the terminal:

- while the model works, a line under your question says so; <kbd>Esc</kbd> cancels (the model stops) and leaves the question to edit, and typing does the same;
- the answer is **pasted onto the prompt** in place of the question, with a line under it giving its risk rating and what it does. Press <kbd>Enter</kbd> to run it, edit it first, or press <kbd>Esc</kbd> to get your question back;
- a **high** or **critical** risk command holds back the first <kbd>Enter</kbd> and asks you to check it and press <kbd>Enter</kbd> again;
- if generating fails, <kbd>Enter</kbd> tries again.

The model gets the terminal's operating system, working directory and recent commands as context. Nothing runs until you press <kbd>Enter</kbd> on the pasted command. AI agents connected over MCP can also [read your open terminals and type into them](/guide/ai-agents#terminals) with your approval.

To have `#` lines run as ordinary comments, turn off **Ask AI with #** in **Settings → Terminal → Suggestions**; <kbd>Ctrl</kbd>+<kbd>&#96;</kbd> still asks the AI.

## Shell integration

Many features on this page and the next ones (command blocks, background jobs, the history list, the best suggestions) need **shell integration**: a few lines of script that tell Termwire where prompts, commands and output start. It is on by default, loads by itself into local shells, and is offered once per host over SSH. See [Shell integration](/guide/shell-integration).

## Opening files

File names in the output (`ls` listings, `src/main.rs:12:5` in a compiler error, a Python traceback) open in Termwire's [editor](/guide/editor) with <kbd>Ctrl</kbd>+click (<kbd>⌘</kbd>+click on macOS), at the line they name. With [shell integration](/guide/shell-integration), `tw open FILE[:LINE]`, `tw folder`, `tw files` and `tw diff A B` do the same from the prompt, also over SSH: the files are opened on the server. See [Opening files](/guide/opening-files).

## Default terminal

On desktop, other programs can open Termwire like any terminal: `termwire -e htop`, `termwire --working-directory ~/src`, `termwire ssh://me@server`, a second launch that opens a tab in the running app, "Open in Termwire" for folders on Windows, `xdg-terminal-exec` on Linux and shell scripts on macOS. Turn these on in **Settings → Terminal → Default terminal**; [Default terminal](/guide/default-terminal) describes each OS, including why Windows' own "Default terminal application" list cannot show Termwire.

## Quick terminal

On desktop, the quick terminal appears when you press a shortcut, over whatever app you are in, and hides again when you press it once more. Its shell keeps running while it is hidden, so you come back to the same prompt, output and working directory. It is on from the start, on <kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>`</kbd> (<kbd>⌃</kbd>+<kbd>⌥</kbd>+<kbd>`</kbd> on macOS), the key below <kbd>Esc</kbd> whatever your keyboard layout. Change or turn it off in **Settings → Terminal → Quick terminal**:

- **Shortcut**: press **Record shortcut**, then the keys. A shortcut that works in every app needs <kbd>Ctrl</kbd>, <kbd>Alt</kbd> or <kbd>⌘</kbd> / <kbd>Win</kbd> / <kbd>Super</kbd> with a key, such as <kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>`</kbd>; a function key such as <kbd>F12</kbd> also works on its own. Keys every app needs (copy, paste, switching apps, quitting) are refused, and if another app or the system already has the shortcut, Termwire says so and keeps nothing registered. The default is <kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>`</kbd>, which no system or common app uses; if one of yours does, the setting says so and you can pick another. If Termwire uses the same keys for one of its own actions, the setting tells you; while the quick terminal has them, they show and hide it instead.
- **Screen**: the one you last moved it to (the default), the one with the mouse pointer, or the main screen.
- **Position and size**: **Reset to centre** forgets where you moved it and how you sized it.
- **Hide when it loses focus**: clicking another window hides it, as the shortcut does.
- **Profile**: the [terminal profile](#terminal-profiles) it starts. A change applies the next time its shell starts.

It first appears centred on the screen. Drag the bar along its top to move it, and its edges or corners to resize it; it comes back there the next time, also after a restart. It always stays wholly on a screen: it cannot be dragged or resized past the edge of the screen, the taskbar, the dock or the menu bar, and when a screen is unplugged or changes its resolution or scaling, it moves back onto one (at the same size, unless the screen is too small for it), so its bar is always within reach. On another screen it keeps the same size and appears at the same spot relative to that screen.

When the shell exits (`exit` or <kbd>Ctrl</kbd>+<kbd>D</kbd>), the quick terminal hides; the next time it opens, a new shell starts. When it hides, the app you were in gets the focus back. On macOS it also appears over apps in full screen.

These settings belong to this device and are kept outside the vault, so the shortcut works while Termwire is locked: the quick terminal then shows **Unlock**, which opens the main window to unlock, and the shell starts once the vault is open. Locking the vault, by hand or with auto-lock, ends the quick terminal's shell like every other session. Typing in the quick terminal counts as activity for auto-lock.

### Wayland and other launchers

Wayland does not let an app listen for keys in other apps, so on a Wayland session Termwire cannot register the shortcut itself. Instead, add a custom shortcut in your desktop's settings that runs:

```sh
termwire --toggle-quick
```

In GNOME this is **Settings → Keyboard → View and Customize Shortcuts → Custom Shortcuts**; in KDE Plasma **System Settings → Shortcuts → Add New → Command or Script**. The settings card shows this command with a copy button. The same command works everywhere else too, for example from a launcher or a window manager's key bindings (on macOS: `open -n -a Termwire --args --toggle-quick`). It shows or hides the quick terminal in the running app, and starts Termwire if it is not running; the quick terminal must be turned on.

Wayland also does not let apps choose where their windows go: your desktop places the quick terminal, and keeps it on screen. You still move it by its bar and resize it from its edges, and it keeps its size.

## Learn more

- [Command blocks](/guide/command-blocks): every command and its output as a block, with its exit status, duration and menu.
- [Background jobs](/guide/background-jobs): commands started with `&`, pinned with their output and a stop button.
- [Prompt, history and context](/guide/prompt-and-history): the Termwire prompt and its chips, the history list at the prompt, mistyped commands and the context bar.
- [Autocomplete and the command line](/guide/autocomplete): suggestions, syntax highlighting, editing the command like text and the command editor.
- [Shell integration](/guide/shell-integration): what it is, how it loads, and how to turn it off.
- [Split panes](/guide/workspaces), [Snippets](/guide/snippets) and [Runbooks](/guide/runbooks).
- **Themes, fonts, truecolor and more** are described under [Hosts & groups](/guide/hosts-and-groups#in-the-terminal) and [Appearance](/guide/appearance); the full list of shortcuts is under [Keyboard shortcuts](/guide/keyboard-shortcuts).
