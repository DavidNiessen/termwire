---
title: Shell integration
description: 'The few lines of shell script that let Termwire tell prompts, commands and output apart: what it enables, how it loads into local shells and SSH sessions without changing your dotfiles, how to see exactly what runs, and how to turn it off.'
---

# Shell integration

**Shell integration** is a few lines of shell script that tell Termwire where each prompt, command and output starts, and which folder the shell is in. Most of what makes Termwire's terminal more than a plain terminal builds on it: command blocks, exit codes, background blocks, the history list at the prompt and the best suggestions.

It is on by default. Local shells load it by themselves; over SSH, Termwire asks once per host. Nothing is installed or changed on the server, and your dotfiles are left alone.

## What it gives you

- [Command blocks](/guide/command-blocks), with each command's **exit status** and **duration**, and notifications when long commands finish.
- [Background blocks](/guide/background-jobs): commands started with `&` run in hidden shells, pinned with their output and a stop button, and background output is kept out of your prompt.
- The [Termwire prompt](/guide/prompt-and-history#prompt) with its chips, the [command history](/guide/prompt-and-history#command-history) list at the prompt, [fixes for mistyped commands](/guide/prompt-and-history#mistyped-commands) and the context bar.
- The best [autocomplete](/guide/autocomplete): where your input starts, which folder you are in, and when a command is running. Also [syntax highlighting](/guide/autocomplete#syntax-highlighting) of the command line and [editing the command like text](/guide/autocomplete#edit-the-command-like-text).
- The **working directory**: new tabs and splits open in it, [dropped files](/guide/terminal#drop-files-to-upload) upload to it, and the [tab title](/guide/terminal#tabs) can show it.
- The `tw` command for [opening files](/guide/opening-files) from the prompt, also over SSH.
- Safety checks: [saved passwords](/guide/terminal#password-prompts) are only typed while a command runs, [triggers](/guide/terminal#triggers) never match the prompt or your command line, `#` questions for the [AI](/guide/terminal#ai-in-the-terminal) only count at a real prompt, and closing a tab in which a command still runs asks first.

## Local shells

On desktop, local shells load it automatically when they start, whichever [terminal profile](/guide/terminal#terminal-profiles) starts them: PowerShell (5.1 and 7), cmd, bash (Git Bash included), zsh and fish. Termwire passes the script when it starts the shell (bash's `--rcfile`, a temporary `ZDOTDIR` for zsh that reads your own startup files, fish's `--init-command`), so your dotfiles are not changed.

- A profile whose arguments already run a script or command (e.g. `bash -c …` or `pwsh -File …`) starts without it. A PowerShell `-Command` (like Developer PowerShell's) is kept, and the integration runs after it.
- **WSL** shells run inside Linux, so Termwire types the loader at the first prompt instead, as it does over SSH, and completes paths in the distribution (`/mnt/c/…` and `\\wsl.localhost\<name>\…`).
- **cmd** has no script: Termwire adds the marks to its `PROMPT`, which gives the working directory and prompt marks. cmd reports neither command lines nor exit codes, so it has no command blocks.

## SSH sessions

SSH sessions follow the host's **Shell integration** setting, in the host's SSH settings (also on a group, so hosts can inherit it):

| Setting                                     | What happens                                      |
| ------------------------------------------- | ------------------------------------------------- |
| **Default (ask)** / **Ask when connecting** | Termwire asks once the shell's first prompt shows |
| **On**                                      | Loaded on every connection, without asking        |
| **Off**                                     | Never loaded                                      |

### The question

With **Ask**, a dialog **Enable shell integration for _host_?** appears once the shell's first prompt shows:

- **Enable** keeps **On** for the host and loads it right away.
- **Not for this host** keeps **Off**.
- Closing the dialog keeps asking on the next connection.
- A quick connection (`ssh user@host` without a saved host) asks every time, and the answer (**Enable** or **Not now**) applies to that session only.
- Nothing is asked when the shell has integration already, from your own dotfiles.

### See exactly what runs

Click **Show what runs** in the dialog to see, before you agree, everything Termwire would send to the shell. Choose the shell (bash, zsh, fish or PowerShell) at the top; for each you see:

1. **the line typed at the prompt** (its echo is hidden): it turns echo off, reports which shell is running and reads the script for that shell;
2. **the integration script** it then reads (sent as base64 lines, shown decoded) and runs in the same shell.

Each has a copy button, so you can read the script in an editor or keep it for your own dotfiles.

## Load it into one session

Whatever the settings say, the command palette (<kbd>Mod</kbd>+<kbd>K</kbd>; <kbd>Mod</kbd> is <kbd>⌘</kbd> on macOS, <kbd>Ctrl</kbd> elsewhere) loads it into the session you are in: **Enable command blocks in this session**. Run it at a shell prompt, while no command runs and the command line is empty. It works with bash, zsh, fish, PowerShell and cmd.

## Turn it off

- **Everywhere**: turn off **Shell integration** in **Settings → Terminal → Command blocks**. New local shells start without it, and nothing is loaded over SSH or into WSL.
- **For one host or group**: set its **Shell integration** to **Off**.

## Load it from your dotfiles

To have it permanently on a server, source the [script for your shell](https://github.com/DavidNiessen/termwire/tree/main/crates/term-intel/scripts) from your remote dotfile (in PowerShell, dot-source it from `$PROFILE`). It only activates when `TERMWIRE_SHELL_INTEGRATION` is set, which Termwire sends with every SSH session, so it does nothing in other terminals. Termwire then sees that the shell has integration already and does not ask.

This is also the way for a PowerShell with a prompt of your own, which Termwire cannot recognize (see below).

## How loading works

At the shell's prompt Termwire types a one-line loader that turns echo off, asks the shell which one it is (bash, zsh, fish or PowerShell), reads the script for that shell and runs it in the shell you are in.

- The shell is not restarted, the login message stays, and nothing on the server is installed or changed.
- Its echo is hidden, what you type meanwhile waits until the integration's prompt appears, and it is never typed into a line you have started.
- At a PowerShell prompt (`PS …>`, Windows PowerShell or `pwsh` on any system) it types a PowerShell loader instead, and at a cmd prompt (`C:\…>`) it adds the marks to the prompt with `prompt`. PowerShell is recognised by that default prompt; with a prompt of your own, load the script from your profile.
- PowerShell keeps the loader line in its history.

## The command line at the prompt

At a bash, zsh, fish or PowerShell prompt, with block rendering on, Termwire edits the command line itself, and the shell gets the command only when you press <kbd>Enter</kbd>. While you type, Termwire draws the prompt and the command itself, in the terminal's font, colours and cursor: Termwire's prompt from its chips, or the shell's own prompt as the shell drew it. The terminal stays under it, unseen, so nothing that happens to its screen (a screen cleared or painted again) can make the prompt or the command disappear. Text that lands where the command goes or below it and is not output from the background (see below) shows the terminal again, as it is. The shell then runs it as if you had typed it, and it goes into the shell's history as usual. This keeps the prompt and the line you type in one piece, whatever else writes to the terminal meanwhile: a command started with `&` runs as a [background block](/guide/background-jobs) and writes nothing into the terminal, and other output from the background becomes a [block of its own](/guide/background-jobs#background-output) above the prompt instead of running through your line.

- The keys are the ones you know from the shell: <kbd>Ctrl</kbd>+<kbd>A</kbd> / <kbd>Ctrl</kbd>+<kbd>E</kbd>, <kbd>Alt</kbd>+<kbd>B</kbd> / <kbd>Alt</kbd>+<kbd>F</kbd>, <kbd>Ctrl</kbd>+<kbd>W</kbd>, <kbd>Ctrl</kbd>+<kbd>U</kbd>, <kbd>Ctrl</kbd>+<kbd>K</kbd> and <kbd>Ctrl</kbd>+<kbd>Y</kbd>, <kbd>Ctrl</kbd>+<kbd>T</kbd>, <kbd>Ctrl</kbd>+<kbd>\_</kbd> to undo, <kbd>Ctrl</kbd>+<kbd>L</kbd> to clear the screen, and <kbd>Ctrl</kbd>+<kbd>D</kbd> on an empty line to end the shell. Clicking in the line moves the cursor there; dragging selects, a double click selects a word and a triple click the whole command (<kbd>Shift</kbd>+click extends the selection).
- <kbd>Ctrl</kbd>+<kbd>C</kbd> drops the line without bothering the shell. <kbd>Enter</kbd> on an empty line goes to the shell as in a terminal: its prompt comes again, and in block rendering the empty line is a card of its own.
- A command that is not complete yet (a quote or, in PowerShell, a brace left open) does not run: you go on typing it on a new line.
- <kbd>Tab</kbd> opens Termwire's [completions](/guide/autocomplete) (with Autocomplete on) instead of the shell's.
- What you type while a command finishes is not lost: it is taken over into the line once the prompt is back.
- The shell runs only what Termwire sends it with <kbd>Enter</kbd>. A line you typed into the shell itself (while a command was finishing) is handed over to Termwire when you press <kbd>Enter</kbd> there, and Termwire runs it, so lines typed ahead run one after another in the order you typed them.
- The shell's vi mode, its own key bindings (PSReadLine's too) and a right-hand prompt (`RPROMPT`, fish's `fish_right_prompt`) do not apply while Termwire edits the line.
- Termwire edits the line only when the shell says so with the session's nonce, so a program's output cannot switch it on and catch what you type. Every text that comes into the line (a paste, a history entry, what you typed ahead) is stripped of control characters, so it cannot carry escape sequences into the terminal or out of the command.
- In a local terminal on Windows and in PowerShell on a Windows machine (over SSH too), another program paints the screen (Windows' console). Termwire then writes nothing into the terminal: it only draws the command over it, so what that program paints never differs from what you see. Output from the background that shows after the prompt there has the shell draw its prompt again under it (see [Background output](/guide/background-jobs#background-output)).
- Over [Mosh](/guide/mosh) there is no shell integration: `mosh-server` passes on only window titles and the clipboard of the escape sequences programs write, not the marks the scripts write, so Mosh sessions have no command blocks, jobs or command line edited by Termwire.
- It does not with block rendering off, without PSReadLine in PowerShell, or in cmd. There the shell edits the line, as in any terminal.

## Supported shells

| Shell      | Versions                             | Notes                                                                                    |
| ---------- | ------------------------------------ | ---------------------------------------------------------------------------------------- |
| bash       | 4.4 and later                        | Git Bash included. [Background blocks](/guide/background-jobs#where-it-works) need 5.1.  |
| zsh        | 5.1 and later                        |                                                                                          |
| fish       | 3.1 and later                        | fish 4 marks its prompts itself.                                                         |
| PowerShell | Windows PowerShell 5.1, PowerShell 7 | In a console window (not the ISE); several features need PSReadLine (loaded by default). |
| cmd        | any                                  | Prompt marks and working directory only; no command blocks.                              |

## Details

What the scripts do:

- They mark prompts, command lines and output with `OSC 133` and `OSC 633` sequences, and report the working directory with `OSC 7`. Each command line carries the session's nonce (the value of `TERMWIRE_SHELL_INTEGRATION`), so other output cannot fake one.
- With the Termwire prompt (`TERMWIRE_PROMPT`), they replace the shell's prompt with two empty lines and report what the chips show.
- A prompt always starts on a line of its own, also after output that did not end its line (cmd's "Terminate batch job (Y/N)?" after <kbd>Ctrl</kbd>+<kbd>C</kbd>, `printf foo`): the terminal moves the cursor to a new line at the prompt mark, as other terminals that know the marks do. Where Windows' console paints the screen, the terminal cannot, so PowerShell's script does it, and bash's does with `TERMWIRE_PAINTS` (Git Bash and WSL in a local terminal); zsh and fish do it on their own. With the Termwire prompt, a line a progress bar left with the cursor at its start gets a new line too, so the chips never cover it.
- Over SSH (`TERMWIRE_LIST`), they report the names in the working directory at a prompt (at most 500), for completing file names where the server has no SFTP.
- They hand commands started with `&` to Termwire, which runs them as [background blocks](/guide/background-jobs) in hidden shells with the shell's context, and bind a key for adding a line with <kbd>Shift</kbd>+<kbd>Enter</kbd>.
- When Termwire edits the command line, they mark each time the prompt is drawn, tell Termwire with the nonce that it may edit the line, and bind keys for handing over what was typed ahead, for emptying the shell's line before a command is sent and for running it. <kbd>Enter</kbd> in the shell's own line hands the line over instead of running it. Another key has the shell draw its prompt again where the cursor is, under output from the background where Windows' console paints the screen. bash, zsh and fish 3 use keys that no keyboard sends; fish 4 and PowerShell only read keys a keyboard has, so there they are <kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>Shift</kbd>+<kbd>F7</kbd>, <kbd>F9</kbd>, <kbd>F10</kbd> and <kbd>F12</kbd>.
- Data Termwire sends with a key (the id of a job to stop, and in PowerShell, which has no bracketed paste, the command to run) goes as data keys, one for each half byte, which the shell's own line editor hands to the script in the order they came. No script reads from the terminal itself, so nothing Termwire sends can end up typed into your command. A data key that comes on its own does nothing. A command for PowerShell starts with its length, and PowerShell runs it only if all of it came; otherwise it gives the command back to Termwire, where you can run it again. A long command goes in parts of 128 keys, each once PowerShell has acknowledged the part before (`OSC 633;P;Got=…`, with the nonce): on Linux and macOS, .NET reads keys 1024 bytes at a time and would take a key cut off there for other keys. If an acknowledgement does not come, Termwire empties PowerShell's line and gives you the command back to edit; nothing runs. What PowerShell's script reports escapes characters past ASCII (`\uHHHH`), because the console writes in its code page, which may not have them. The scripts report the keys they bound at each prompt (`OSC 633;P;Keys=…`, with the nonce); Termwire sends only those. On Windows, PowerShell's script also tells Termwire that the console paints the screen.
- In PowerShell they turn PSReadLine's own predictions off for the session (Termwire shows its own inline suggestion), bind <kbd>Alt</kbd>+<kbd>Enter</kbd> to `AddLine` unless you bound it yourself, and run a trailing `&` as `Start-Job` in Windows PowerShell 5.1.
- They define `termwire-open`, and `tw` as a short name for it unless a `tw` command exists already, for [opening files](/guide/opening-files) and [links](/guide/scripting-terminals#open-links-in-your-browser) in Termwire.
- Over SSH, bash, zsh and fish set `$BROWSER` to `termwire-browser` unless it is set already (`TERMWIRE_BROWSER`), so programs on the server open links in your browser; see [Programs that open a browser](/guide/scripting-terminals#programs-that-open-a-browser-browser).
- With [Resume programs](/guide/resume-programs) on, the script Termwire loads into a running shell (over SSH and in WSL) first sets `OSC7577_TOKEN` to the terminal's random token, with which programs register how to resume them. Termwire sends that script itself, so the token is not part of what **Show what runs** shows; it never leaves the terminal's session.
- They are safe to load twice, and do nothing unless `TERMWIRE_SHELL_INTEGRATION` is set.

The [local AI](/guide/local-ai) is told which shell a tab's profile runs.

See also: [Command blocks](/guide/command-blocks) · [Hosts & groups](/guide/hosts-and-groups) · [The terminal](/guide/terminal)
