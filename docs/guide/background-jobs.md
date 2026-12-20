---
title: Background blocks
description: End a command with & and it runs in a hidden shell of its own, with your folder, variables, functions and aliases. It is pinned at the top right of the pane with its running time and live output, and you can stop it at any time.
---

# Background blocks

A command that ends with `&` runs **in the background**: you get the prompt back at once, and the command keeps running while you type other commands. That is handy for a dev server, a long build or a log you want to keep an eye on.

In Termwire such a command is a **background block**. It does not run as a job of your shell: Termwire starts a **hidden shell** for it, next to your terminal and on the same machine, and runs it there with everything it needs from yours. So:

- **It is always visible.** Every running background block is pinned at the top right of the pane, with how long it has been running, and the tab shows how many run.
- **You can always stop it**, also while another command runs in the terminal, and **Force quit** ends it with every program it started, on Linux, macOS and Windows.
- **Its output is always there.** What it writes goes to its own terminal, live and in colour, never into your prompt or between your commands, unless you [ask to keep it](#when-it-ends).

::: info Needs shell integration
The shell hands such commands to Termwire, so this needs [shell integration](/guide/shell-integration) (on by default). See [where it works](#where-it-works).
:::

## Start one

Put `&` at the end of the command:

```bash
pnpm dev &
make release > build.log 2>&1 &
cd web && npm run build &
```

This works the same in bash, zsh, fish and PowerShell (also in Windows PowerShell 5.1, which has no `&` of its own). The prompt comes back right away, and the block appears at the top right of the pane.

Every command of the line that ends with `&` becomes a block of its own: `pnpm dev & pnpm test:watch &` starts two. The rest of the line runs in your shell as usual. An `&` in quotes, in `$(…)`, in a `{ … }` group, a loop or a function, or one of a redirection (`&>`, `2>&1`) does not count.

### What goes with it

The hidden shell starts as the same shell as yours, without your startup files, and takes over your shell's context as it is when that command's turn comes in the line (after a `cd web &&` before it):

- the **folder** you are in,
- **environment variables**, exported or not (also ones you set a moment ago),
- **functions**, **aliases** and the shell's **options**.

So a function or alias you defined in this terminal works in the background too. The line goes into your shell's history as you typed it.

## See what runs

Each running block has a row in the top right corner of the pane, oldest first: a pulsing dot, the **command** (without the `&`), **how long it has been running** and a **stop button**. The terminal's tab shows a mark with how many run, also while you look at another tab.

Click a block's command to **see its output** (**Show output**): what it wrote since it started, as a terminal would show it (colours, progress bars and lines it draws again), and it follows as the block writes more, until you scroll back. Long output shows its last 500 lines first: **Show earlier output** shows all of it. Links and file names in it open as in the blocks. Click again to close it (**Hide output**). Until it writes anything, it says **No output yet**. Termwire keeps as many lines of it as the terminal's scrollback.

## Stop one

1. Click the **stop button** (the square, **Interrupt (Ctrl+C)**). Termwire sends <kbd>Ctrl</kbd>+<kbd>C</kbd> to the block's hidden shell, as if it ran in the foreground there.
2. If it keeps running, the button turns into a red × (**Force quit**). Click it to kill the block with every program it started, also those that left its process group or session (such as a server that forked itself).

This works at any time: at the prompt, while you type, and while another command runs in the terminal. A block that takes a moment to shut down (a dev server closing its connections) shows **Stopping…** and its row goes away once it ended.

## When it ends

When a block ends, its row goes away. By default, what it wrote goes with it.

To keep it, turn on **Output of ended background blocks** (**Settings → Terminal → Command blocks**, off by default). Each block that ends then becomes a block above the prompt, headed with its command, with what it wrote and its exit status, as a command you ran in the foreground would. This needs [block rendering](/guide/command-blocks#block-rendering).

What happens to running blocks when the terminal ends:

- **Closing a local terminal** ends its blocks with it.
- In a **[background terminal](/guide/background-terminals)**, the blocks run in the background service too: they keep running while Termwire is closed, and are pinned again, with their output, when the terminal's tab comes back.
- **Over SSH**, the hidden shells run over the same connection, so they end when it does.

## Where it works

| Terminal                                            | Background blocks                                                     |
| --------------------------------------------------- | --------------------------------------------------------------------- |
| Local terminals on Linux, macOS and Windows         | yes                                                                   |
| [Background terminals](/guide/background-terminals) | yes, and they keep running with the terminal                          |
| SSH                                                 | yes, with **Autocomplete** on (Termwire talks to the shell over SFTP) |
| WSL, containers, serial, [Mosh](/guide/mosh)        | no                                                                    |

| Shell                                                             | Background blocks |
| ----------------------------------------------------------------- | ----------------- |
| bash 5.1 and later                                                | yes               |
| bash 4.4 and 5.0                                                  | no                |
| zsh                                                               | yes               |
| fish 3 and 4                                                      | yes               |
| PowerShell 5.1 and 7 (with PSReadLine, which it loads by default) | yes               |
| cmd                                                               | no                |

Where there are no background blocks, a command with `&` runs as a job of your shell, as in any terminal: what it writes at the prompt becomes [background output](#background-output) above it.

## Background output

At a bash, zsh, fish or PowerShell prompt, Termwire edits the command you type itself (see [Shell integration](/guide/shell-integration#the-command-line-at-the-prompt)): the shell gets it only when you press <kbd>Enter</kbd>. So anything that appears at the prompt before then was printed by something else: a process started with `nohup` or `disown`, a program that forked itself into the background, or a job of a shell without background blocks.

Such output is kept out of your line: Termwire takes it out of the terminal and draws the prompt, with whatever you had typed on it, again where it was. It becomes a block of its own, without a command (pointing at it says **Background output**), where your prompt was. Everything printed this way until you run the next command goes into the same block.

In a local terminal on Windows and in PowerShell on a Windows machine (over SSH too), another program paints the screen (Windows' console), so Termwire cannot move the prompt itself there. It has the shell draw its prompt again under the output instead, as soon as the output pauses for a moment.

## Limits

- A background block is not a job of your shell: `jobs`, `fg`, `wait`, `kill %1` and `$!` do not know it. Stop it with its row instead.
- **Changes it makes do not come back**: a `cd` or a variable it sets stays in its hidden shell.
- It has no keyboard: a command that asks for input (a password, a confirmation) waits until you stop it. Run such commands in the foreground.
- **bash**: a line with `!` (history expansion) is not split into blocks, and runs as typed. Where the line starts with something other than a plain word (such as `./run &`, a quote or `(`), the screen shows the line the integration runs in its place; the history keeps the line as you typed it.
- **zsh**: the short forms of loops (`for f in *; print $f &`) run as typed.
- **fish** shows the line again after you run it, as the integration had it run.
- **PowerShell**: `$^` and `$$` hold the line the integration ran in its place.
- **What a program prints while a command runs** in the foreground is part of that command's output: the terminal cannot tell the two apart.

## Details

When you run a line, the integration script finds its commands that end with `&` and has the shell run, in place of each, a short function that writes your shell's context (folder, variables, functions, aliases, options) to a script in a private folder of its own, and asks Termwire, with the session's secret, to start a hidden shell with it (`OSC 633;P;TermwireCtl=…`, as the [`tw` command](/guide/opening-files) does). Termwire reads the request (over SFTP on SSH), checks the secret, and starts the hidden shell: a terminal of its own on this computer, in the background service for a background terminal, or a second shell over the same SSH connection. The script loads your context and reports, with the same secret, that it is ready; then it runs the command. Termwire keeps the hidden terminal the size of yours. **Force quit** kills every process the hidden shell started: on Linux and macOS also those in its process group or session, on Windows by walking the process tree.

See also: [Command blocks](/guide/command-blocks) · [Shell integration](/guide/shell-integration) · [Background terminals](/guide/background-terminals)
