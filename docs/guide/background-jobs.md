---
title: Background jobs
description: Run a command in the background with & (or Start-Job in PowerShell), see it pinned at the top right of the pane with its running time and output, stop it with a click, and find its output in a block once it ends.
---

# Background jobs

A command that ends with `&` runs **in the background**: the shell gives you the prompt back at once, and the command keeps running while you type other commands. That is handy for a dev server, a long build or a log you want to keep an eye on.

Termwire pins every running background job at the top right of the pane, shows how long it has been running, collects what it prints and lets you stop it with a click. When the job ends, its output becomes a [block](/guide/command-blocks) of its own.

::: info Needs shell integration
The shell tells Termwire which jobs are running, so this needs [shell integration](/guide/shell-integration) (on by default). Collecting a job's output needs [block rendering](/guide/command-blocks#block-rendering) as well (also on by default). See [which shells](#shells-and-versions) report their jobs.
:::

## Start a job

Put `&` at the end of the command:

```bash
pnpm dev &
make release > build.log 2>&1 &
```

In **PowerShell**, start a job with `Start-Job`, or end the line with `&`:

```powershell
Start-Job { Get-ChildItem -Recurse C:\src | Measure-Object }
npm run dev &
```

The prompt comes back right away, and the job appears at the top right of the pane.

## See what is running

Each running job has a row of its own in the top right corner of the pane, oldest first:

- a pulsing dot, the **command** that started it (without the `&`) and **how long it has been running**;
- a **chevron**: click the row or the chevron (**Show output**) to open what the job has printed so far, and again (**Hide output**) to close it. The open output follows new lines as they come, unless you scroll back. A job that has not printed anything shows **No output yet**;
- a **stop button** (see below).

Output that a job prints while you are at the prompt goes into its row instead of between your commands. With several jobs running, Termwire cannot tell whose output it is: it goes to the job started last.

## Stop a job

1. Click the **stop button** (the square, **Interrupt (Ctrl+C)**) in the job's row. Termwire interrupts the job, as <kbd>Ctrl</kbd>+<kbd>C</kbd> would if it ran in the foreground.
2. If the job keeps running, the button turns into a red × (**Force quit**). Click it to kill the job.

Whatever you have typed at the prompt stays where it is. A job can only be stopped while the prompt is shown: while another command runs, the button is greyed out (**Can be stopped once the prompt is back**), because the key that stops the job would go to that command.

## When a job ends

The job's row disappears, and what it printed becomes a block of its own among the others, right after the command that started it. The block is headed with the job's command and **Background job** with how long it ran. A job that printed nothing leaves no block.

When the session ends (the shell exits or the connection drops), its jobs end with it: their rows go away, and their output becomes blocks in the same way.

## Background blocks

Output can also arrive at the prompt from a process that is not one of the shell's jobs: something you started with `nohup` or `disown`, a program that forked itself into the background, or a job's own "done" message. While no command runs and you are not typing, such output becomes a **background block**: a block of its own, without a command (pointing at it says **Background output**), between the others. Output that keeps coming goes into the same block until you run a command.

Your prompt, and whatever you had typed on it, moves under that block. Termwire asks the shell to draw its line again with a key the integration script binds; zsh and fish also do this by themselves when a job finishes. Shells that cannot do this (see the table below), and output that answers a key you pressed (such as a list of completions after <kbd>Tab</kbd>), stay as they were, in the terminal.

## Shells and versions

| Shell                                                     | Pinned jobs and stop button | Background blocks |
| --------------------------------------------------------- | --------------------------- | ----------------- |
| bash 5.1 and later                                        | yes                         | yes               |
| bash 4.4 and 5.0                                          | no                          | yes               |
| zsh                                                       | yes                         | yes               |
| fish 3                                                    | yes                         | yes               |
| fish 4                                                    | no                          | no                |
| PowerShell 7 and Windows PowerShell 5.1 (with PSReadLine) | yes                         | yes               |
| cmd                                                       | no                          | no                |

- **bash, zsh and fish** report their processes started with `&` (by process group). Stopping a job signals its whole process group, so the programs it started stop with it.
- **bash** before 5.1 can draw its line again, but cannot run Termwire's job report from a key, so its jobs are not pinned.
- **fish 4** marks its prompts by itself, and Termwire's script leaves that to it, without the keys these features need.
- **PowerShell** reports its jobs (those `Get-Job` lists as running). Both the stop button and **Force quit** run `Stop-Job` on the job. Both features need PSReadLine, which PowerShell loads by default.

## PowerShell

- `Start-Job { … }` starts a job in every PowerShell version.
- `command &` starts a job in PowerShell 7.
- **Windows PowerShell 5.1** does not know a trailing `&` and would reject the line. The integration runs such a line as `Start-Job` in the current folder instead, so `npm run dev &` works there too. The history keeps the line as you typed it.
- PowerShell prints the new job's details (its id, name and state) when it starts. What the job itself writes, PowerShell keeps until you fetch it with `Receive-Job` (for example `Receive-Job -Id 3 -Keep`), so the job's row usually says **No output yet**.

## Limits

- **bash notices that a job ended at its next prompt**: a job that ends quietly stays pinned until you press <kbd>Enter</kbd> (or something else is printed at the prompt). zsh and fish notice at once.
- **A job can be stopped only while the prompt is shown**, not while another command runs.
- Only the shell's own jobs are pinned. Processes started with `nohup` or `disown`, or by another program, are not jobs: their output still becomes background blocks.
- **Without block rendering**, jobs are still pinned and can be stopped, but their output stays in the terminal where it appears, and no block is made when they end.
- With a zsh `TRAPCHLD` function of your own, the integration does not add its own, so zsh then notices a job's end at the next prompt, as bash does.

## Details

The integration scripts report the running jobs to Termwire at each prompt (`OSC 633;P;Jobs=…`). Stopping and redrawing use keys that no keyboard sends, which the scripts bind: `ESC [2425~` (draw the line again) and `ESC [2428~` (stop a job) in bash, zsh and fish, and <kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>Shift</kbd>+<kbd>F12</kbd> and <kbd>F11</kbd> in PowerShell (Windows' console only passes on function keys up to F12). If you bound those keys yourself, the integration's bindings replace them in Termwire's sessions.

See also: [Command blocks](/guide/command-blocks) · [Shell integration](/guide/shell-integration) · [The terminal](/guide/terminal)
