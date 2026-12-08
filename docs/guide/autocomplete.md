---
title: Autocomplete and the command line
description: Deterministic (non-AI) autocomplete with the commands installed on the machine, inline suggestions, syntax highlighting of the command line, editing the command like text, and the command editor.
---

# Autocomplete and the command line

While you type at the prompt, Termwire suggests what comes next: commands installed on the machine, subcommands and options of about 600 tools, files and folders, git branches, your snippets and your history. It also colours the command as you type, so a typo stands out before you press <kbd>Enter</kbd>, and lets you edit the command like text in an editor.

Autocomplete is deliberately **not AI**: it is a small, offline, deterministic engine that never runs anything. It works the same over SSH and in local shells.

<kbd>Mod</kbd> is <kbd>⌘</kbd> on macOS and <kbd>Ctrl</kbd> on Windows and Linux.

## Use suggestions

Suggestions appear in a list at the cursor as you type at the prompt, and the best one shows in grey after the cursor (the **inline suggestion**).

| Key                                        | Action                                          |
| ------------------------------------------ | ----------------------------------------------- |
| <kbd>↑</kbd> / <kbd>↓</kbd>                | Choose a suggestion                             |
| <kbd>Tab</kbd>                             | Insert it                                       |
| <kbd>→</kbd> or <kbd>End</kbd>             | Accept the grey inline suggestion               |
| <kbd>Ctrl</kbd>+<kbd>→</kbd> (⌥→ on macOS) | Accept its next word                            |
| <kbd>Ctrl</kbd>+<kbd>Space</kbd>           | Show suggestions now                            |
| <kbd>Esc</kbd>                             | Hide the list                                   |
| <kbd>Enter</kbd>                           | Close the list and run the line as you typed it |

- While the list is closed, <kbd>Tab</kbd> and the arrow keys go to the shell as usual.
- Inserting a directory keeps the list open for the next level.
- Each suggestion is labelled with what it is: command, subcommand, option, value, path, snippet or history.

## Change when suggestions show, or turn them off

In **Settings → Terminal → Suggestions**:

| Setting                            | What it does                                                                                                                                                                                                   |
| ---------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Autocomplete**                   | The master switch: off, there is no suggestion list and no inline suggestion.                                                                                                                                  |
| **Show suggestions**               | **While typing** (the default), or **On Tab**: the list only opens when you press <kbd>Tab</kbd> (or <kbd>Ctrl</kbd>+<kbd>Space</kbd>), and <kbd>Tab</kbd> goes to the shell when there is nothing to suggest. |
| **Inline suggestion from history** | The grey rest of the line after the cursor.                                                                                                                                                                    |
| **↑ opens history**                | <kbd>↑</kbd> at an empty prompt opens your [command history](/guide/prompt-and-history#command-history).                                                                                                       |
| **Highlight the command line**     | [Syntax highlighting](#syntax-highlighting) of the command while you type, and the underline under commands that are not installed.                                                                            |
| **Ask AI with #**                  | `# what you want` and <kbd>Enter</kbd> asks the [local AI](/guide/terminal#ai-in-the-terminal) instead of running a comment.                                                                                   |

## Where suggestions come from

- **Commands installed on the machine.** Termwire lists the directories on `PATH`, plus the usual places such as `/usr/local/bin`, Homebrew, `~/.local/bin`, `~/.cargo/bin`, and knows the shell builtins. On a server it does this over an SFTP channel of your SSH connection, in the background, once every few minutes.
- **Subcommands, options and values** of about 600 tools: `git`, `docker` and `docker compose`, `kubectl`, `systemctl`, `npm`/`pnpm`/`yarn`/`bun`, `cargo`, `go`, `gh`, `aws`, `terraform`, `brew`, macOS tools such as `defaults`, `launchctl` and `diskutil`, front-end and mobile tools such as `eslint`, `prettier`, `vite`, `ng`, `nx`, `flutter` and `react-native`, version managers such as `nvm`, `pyenv` and `rbenv`, and many more. About 280 of them come from the open-source [Fig autocomplete specs](https://github.com/withfig/autocomplete) (MIT). They are matched by prefix or fuzzily, so typos are forgiven: `git chkout` finds `checkout`, `--fwl` finds `--force-with-lease`.
- **Files and folders** in the shell's working directory, on your computer in local terminals or on the server (over SFTP; where the server has none, such as behind some SSH gateways, the shell integration reports the working directory's names at each prompt, up to 500).
- **Values from the machine**: git branches, tags and remotes of the repository you are in; `npm run` scripts, `make` and `just` targets; users and groups; SSH hosts from `~/.ssh/config`, `known_hosts`, `/etc/hosts` and your saved hosts; systemd units, init scripts and launchd jobs; network interfaces; signals; installed versions of `pyenv`, `rbenv`, `nvm`, `fnm`, `n`, `tfenv` and `fvm`; tmuxinator projects and the projects of an Angular or Nx workspace; AWS CLI profiles (`--profile`, with the SSO account and role, the role assumed or the region of each) and SSO sessions (`aws sso login --sso-session`) from `~/.aws/config` and `~/.aws/credentials`; environment variables after `$`. Values that only a tool itself can list, such as `flutter` devices or remote versions to install, are not offered.
- Your [**snippets**](/guide/snippets), and your [**command history**](/guide/prompt-and-history#command-history) for the host. History comes last: it fills the list when nothing else fits and otherwise follows everything else (the inline suggestion still uses it).

### Suggestions follow your shell

- Command Prompt is offered cmd's own commands and builtins and what is installed on `PATH` (not `pwd`, `ls` or `grep` unless they really are installed), and PowerShell its aliases and cmdlets.
- Local terminals share one history, so a command typed in another shell (`pwd` from PowerShell or WSL, `Get-ChildItem` from PowerShell) is not suggested in a shell that does not have it; your own aliases and functions always are.
- Tools of another operating system (`pbcopy` on Linux, `winget` on macOS) are left out where they are not installed.
- In Git Bash and WSL, whose `PATH` differs from Windows', Termwire does not guess which commands exist.

### When nothing is suggested

Nothing is suggested while a command runs, in full-screen programs such as `vim` or `htop`, or while a split [broadcasts](/guide/workspaces#broadcast) input to several terminals.

Suggestions work best with [shell integration](/guide/shell-integration) (on by default for local shells): Termwire then knows exactly where your input starts, which directory you are in, and when a command is running. Without it, the prompt is recognized by its usual ending (`$`, `#`, `%`, `>` or `❯`), and paths only complete from absolute or `~/` paths.

### How it works

The completion engine lives in Termwire's Rust core (`term-intel`). It uses a quote-aware shell tokenizer, ranks suggestions from the sources above, never runs anything, and works the same on every platform.

On a server, Termwire reads directories and the few small files it needs (such as `.git/HEAD`, `package.json` or `/etc/passwd`) over an SFTP channel of the terminal's own SSH connection, so no second login is needed and nothing is run on the server. Without SFTP on the server, the rest still works.

## Inline suggestions

The **inline suggestion** shows the rest of the line with the first suggestion in grey after the cursor (a subcommand, a file, a command from your history, …), like fish. <kbd>→</kbd> or <kbd>End</kbd> accepts it, <kbd>Ctrl</kbd>+<kbd>→</kbd> (<kbd>⌥</kbd>+<kbd>→</kbd> on macOS) one word of it.

In PowerShell, the shell integration turns PSReadLine's own predictions off for the session, so only one suggestion shows. Turn inline suggestions off with **Inline suggestion from history** in **Settings → Terminal → Suggestions**.

## Syntax highlighting

The command line is coloured while you type: only the parts that give a command its meaning are coloured, everything else keeps the normal text colour.

| Part                                         | Colour (from your terminal theme)   |
| -------------------------------------------- | ----------------------------------- |
| Command (and shell keywords such as `if`)    | green                               |
| Subcommand, e.g. `commit` in `git commit`    | blue                                |
| Option, e.g. `-m` or `--amend`               | magenta                             |
| Variable or assignment, e.g. `$HOME`, `FOO=` | cyan                                |
| Comment                                      | dim                                 |
| Arguments, strings, paths and operators      | normal text colour                  |
| `#` that starts a question for the AI        | magenta (the question stays normal) |

- A command that is not installed on the machine, and that you have not run there before, gets a **dashed red underline** once you finish typing it (when you type a space, move the cursor away or pause), so typos such as `gti status` stand out before you press <kbd>Enter</kbd>. On this device, commands are looked for on your shell's `PATH` (as your login shell sets it, also when Termwire was started from the Dock or a launcher), and a script you put in one of its folders, or make executable there, is known at once; on servers, the list is read again every few minutes. If you run it anyway, Termwire [offers the right command](/guide/prompt-and-history#mistyped-commands).
- The colours stay on the lines that ran.
- Highlighting needs shell integration, so the terminal can tell the command line apart from program output.
- Turn it off with **Highlight the command line** in **Settings → Terminal → Suggestions**.

Output is highlighted too; see [Highlighted output](/guide/terminal#highlighted-output).

## Edit the command like text

With [shell integration](/guide/shell-integration), the command at the prompt also edits like a text editor:

- **<kbd>Shift</kbd>+<kbd>Enter</kbd> starts a new line** in the command instead of running it; <kbd>Enter</kbd> runs all of its lines. The command's card shows every line.
- **A click** in the command moves the cursor there (Termwire presses the arrow keys for you, also across lines). A click past the end of a line goes to its end, a click under the command to the end of the command; clicks on the prompt or its chips do nothing. Dragging still selects, and a double click still selects a word.
- With Termwire's prompt, the lines after the first start at the left edge (the integration hides bash's and zsh's `PS2` and PowerShell's `>>`), as in a text editor.

This needs the **text-editor shortcuts**: always on on macOS; on Windows and Linux, **Text-editor shortcuts** in **Settings → Terminal → Behaviour** (on by default). They also give the command line the keys of a text field:

- **Windows and Linux**: <kbd>Ctrl</kbd>+<kbd>A</kbd>, or <kbd>Shift</kbd> with the arrows, <kbd>Home</kbd> and <kbd>End</kbd>, select (<kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>←</kbd>/<kbd>→</kbd> by word); typing replaces the selection, <kbd>Backspace</kbd> deletes it and <kbd>Ctrl</kbd>+<kbd>X</kbd> cuts it. <kbd>Ctrl</kbd>+<kbd>Backspace</kbd>/<kbd>Delete</kbd> delete a word, <kbd>Ctrl</kbd>+<kbd>←</kbd>/<kbd>→</kbd> move by word, and <kbd>Ctrl</kbd>+<kbd>F</kbd> finds.
- **macOS**: <kbd>⇧</kbd> with the arrows selects, <kbd>⌥</kbd>+<kbd>⇧</kbd>+<kbd>←</kbd>/<kbd>→</kbd> by word and <kbd>⌘</kbd>+<kbd>⇧</kbd>+<kbd>←</kbd>/<kbd>→</kbd> to the start or end of the line. <kbd>⌘</kbd>+<kbd>←</kbd>/<kbd>→</kbd> jump to the start or end of the line, <kbd>⌥</kbd>+<kbd>←</kbd>/<kbd>→</kbd> move by word, <kbd>⌘</kbd>+<kbd>⌫</kbd> deletes to the start of the line and <kbd>⌥</kbd>+<kbd>⌫</kbd> deletes a word.

Full-screen programs such as vim or tmux still get these keys.

### How each shell takes a new line

| Shell                               | What <kbd>Shift</kbd>+<kbd>Enter</kbd> does                                                                                                                                                                              |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **bash**                            | A key the integration binds puts a line feed into the line (readline's quoted insert). bash runs the lines one after the other, as if typed one by one, and keeps each in its history; Termwire keeps them in one block. |
| **zsh**                             | A key the integration binds (a zle widget) adds the line; the lines run and are kept in the history as one command.                                                                                                      |
| **fish**                            | <kbd>Alt</kbd>+<kbd>Enter</kbd>, fish's own key for a new line.                                                                                                                                                          |
| **PowerShell**                      | <kbd>Alt</kbd>+<kbd>Enter</kbd>, which the integration binds to PSReadLine's `AddLine` unless you bound it to something else.                                                                                            |
| **cmd**, shells without integration | <kbd>Shift</kbd>+<kbd>Enter</kbd> runs the command, as <kbd>Enter</kbd> does.                                                                                                                                            |

### Where it does not apply

None of this applies in full-screen programs (vim, tmux, less, …), while a command runs, or to a program that asked for the mouse: there <kbd>Shift</kbd>+<kbd>Enter</kbd> and clicks reach the program as before. A command of more than 12 lines (wrapped lines count too) scrolls inside the input area with block rendering, which keeps the line you type on in view (see [block rendering](/guide/command-blocks#scrolling-and-the-prompt)).

## Command editor

For long or multi-line commands, <kbd>Mod</kbd>+<kbd>Shift</kbd>+<kbd>E</kbd> opens a text editor, starting with what you typed.

- <kbd>Mod</kbd>+<kbd>Enter</kbd> runs it.
- <kbd>Mod</kbd>+<kbd>Shift</kbd>+<kbd>Enter</kbd> puts it on the prompt.

Multi-line text is sent as one bracketed paste, so the shell does not run the lines one by one.

See also: [Prompt and history](/guide/prompt-and-history) · [Snippets](/guide/snippets) · [Shell integration](/guide/shell-integration)
