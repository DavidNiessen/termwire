---
title: Background jobs
description: Run a command in the background with & (or Start-Job in PowerShell), see it pinned at the top right of the pane with its running time and output, stop it with a click, and keep what it printed as a block once it ends if you want to.
---

# Background jobs

A command that ends with `&` runs **in the background**: the shell gives you the prompt back at once, and the command keeps running while you type other commands. That is handy for a dev server, a long build or a log you want to keep an eye on.

Termwire pins every running background job at the top right of the pane, shows how long it has been running and what it printed, and lets you stop it with a click. What a job prints stays with the job: in bash, zsh, fish and PowerShell, on Linux, macOS and Windows, it never runs through the line you are typing, and it is not put between your commands unless you [ask for it](#when-a-job-ends).

::: info Needs shell integration
The shell tells Termwire which jobs are running, so this needs [shell integration](/guide/shell-integration) (on by default). Background blocks need [block rendering](/guide/command-blocks#block-rendering) as well (also on by default). See [which shells](#shells-and-versions) support what.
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

Each running job has a row of its own in the top right corner of the pane, oldest first: a pulsing dot, the **command** that started it (without the `&`), **how long it has been running**, and a **stop button** (see below). The row goes away when the job ends.

Click a job's command to **see what it wrote** (**Show output**): everything it printed while you were at the prompt, also across the commands you ran meanwhile (in PowerShell, what it has written so far; see [below](#powershell)), following as it writes more, until you scroll back. Click again to close it (**Hide output**). Until the job writes anything, it says **No output yet**. Termwire keeps as many lines of it as the terminal's scrollback.

## Stop a job

1. Click the **stop button** (the square, **Interrupt (Ctrl+C)**) in the job's row. Termwire interrupts the job, as <kbd>Ctrl</kbd>+<kbd>C</kbd> would if it ran in the foreground.
2. If the job keeps running, the button turns into a red × (**Force quit**). Click it to kill the job.

A job that takes a moment to shut down (a dev server closing its connections) stays pinned until it has, and its row goes away then: you do not need to click again. The shell does not wait for the job meanwhile: you can type, run commands or force quit it right away.

Whatever you have typed at the prompt stays where it is. A job can only be stopped while the prompt is shown: while another command runs, the button is greyed out (**Can be stopped once the prompt is back**), because the key that stops the job would go to that command.

When the session ends (the shell exits or the connection drops), its jobs end with it and their rows go away.

## When a job ends

When a job ends, its row goes away. By default, what it wrote goes with it: none of it is put between your commands (in PowerShell, `Receive-Job` still gets it).

To keep it, turn on **Output of ended background jobs** (**Settings → Terminal → Command blocks**, off by default). When a job ends, everything it wrote then becomes one [background block](#background-blocks) above the prompt, headed with its command, with [block rendering](/guide/command-blocks#block-rendering) on. In bash, zsh and fish this includes the shell's own message that the job ended (such as `[1]+  Done  pnpm dev` or `fish: Job 1, 'pnpm dev &' has ended`); with the setting off, that message is left out too. Jobs that end because the session ends get their block too, except in PowerShell, which keeps what a job wrote in the session.

## Background blocks

At a bash, zsh, fish or PowerShell prompt, Termwire edits the command you type itself (see [Shell integration](/guide/shell-integration#the-command-line-at-the-prompt)): the shell gets it only when you press <kbd>Enter</kbd>. So anything that appears at the prompt before then, from the moment the prompt starts, was printed by something else: a job started with `&`, a process started with `nohup` or `disown`, a program that forked itself into the background, or the shell's own "done" message when a job ends.

Such output is kept out of your line: Termwire takes it out of the terminal and draws the prompt, with whatever you had typed on it, again where it was. Termwire tells this output from the prompt by what the shell writes, not by timing, so it does not matter how fast or slow the output comes.

- **While jobs run** (in bash, zsh and fish), it is taken to be the job started last's: it stays with that job, and the job's row shows it when opened. Once the job ended, it is shown only with [Output of ended background jobs](#when-a-job-ends) on.
- **Otherwise** (no job runs, or in PowerShell, which keeps what its jobs write itself), it becomes a **background block**: a block of its own, without a command (pointing at it says **Background output**), where your prompt was. Everything printed this way until you run the next command goes into the same block; output after that command starts a new one.

In a local terminal on Windows and in PowerShell on a Windows machine (over SSH too), another program paints the screen (Windows' console), so Termwire cannot move the prompt itself there. It has the shell draw its prompt again under the output instead (with a key the integration binds, see [Details](#details)), as soon as the output pauses for a moment, and the output goes to its job or becomes a background block in the same way. Until then, Termwire keeps showing your prompt and what you type as they were. In cmd the shell edits the line itself, and over [Mosh](/guide/mosh) there is no shell integration (see [Shell integration](/guide/shell-integration#the-command-line-at-the-prompt)).

## Shells and versions

| Shell                        | Pinned jobs and stop button | Background blocks |
| ---------------------------- | --------------------------- | ----------------- |
| bash 5.1 and later           | yes                         | yes               |
| bash 4.4 and 5.0             | no                          | yes               |
| zsh                          | yes                         | yes               |
| fish 3 and 4                 | yes                         | yes               |
| PowerShell (with PSReadLine) | yes                         | yes               |
| cmd                          | no                          | no                |

- **bash, zsh and fish** report their processes started with `&` (by process group). Stopping a job signals its whole process group, so the programs it started stop with it. In **Git Bash** (and Cygwin), a signal does not reach a Windows program in the job (such as `node` under `npm run dev &`), and Windows turns <kbd>Ctrl</kbd>+<kbd>C</kbd> off for programs started in the background: the stop button sends it <kbd>Ctrl</kbd>+<kbd>Break</kbd> instead (which ends `node`; some programs, such as `ping`, go on and need **Force quit**), and **Force quit** ends it with the programs it started.
- **bash** before 5.1 cannot run Termwire's job report from a key, so its jobs are not pinned.
- **PowerShell** reports its jobs (those `Get-Job` lists as running, waiting for input or stopping). The stop button asks the job to stop, as `Stop-Job` does, without making the prompt wait for it. **Force quit** ends the programs the job started and, if the job still runs then (for example in a .NET call that cannot be stopped), the PowerShell process a `Start-Job` or `&` job runs in, with everything it started. A job of another kind (such as `Start-ThreadJob`) runs inside the shell's own process, so **Force quit** can only ask it to stop. This needs PSReadLine, which PowerShell loads by default.
- Background blocks need Termwire to edit the command line, which it does in every shell but cmd. Where Windows' console paints the screen (a local terminal on Windows, PowerShell on a Windows machine), the shell draws the prompt under the output when Termwire asks it to.
- Over [Mosh](/guide/mosh) there is no shell integration, so no jobs are pinned and no background blocks are made.

## PowerShell

- `Start-Job { … }` starts a job in every PowerShell version.
- `command &` starts a job in PowerShell 7.
- **Windows PowerShell 5.1** does not know a trailing `&` and would reject the line. The integration runs such a line as `Start-Job` in the current folder instead, so `npm run dev &` works there too. The history keeps the line as you typed it.
- PowerShell prints the new job's details (its id, name and state) when it starts. What the job itself writes, PowerShell keeps instead of printing it, until it is fetched. While a job's row is open, Termwire fetches it every two seconds while the prompt is shown, and shows the last 16 KB of it:
  - in its colours, and what programs wrote to stderr as they wrote it;
  - PowerShell's errors in red and warnings in yellow, each by its message, and `Write-Host` lines in their colours;
  - on Windows, text that programs wrote as UTF-8 (such as `➜`) as they wrote it, where PowerShell read it with the console's code page.

  The job keeps what it wrote: `Receive-Job` still gets all of it. Fetching it writes nothing to the terminal, and shows what the job wrote in the order it wrote it (`Receive-Job` would print its warnings, `Write-Host` lines and progress into the terminal each time, so a job started with `&` or `Start-Job` is read without it). Verbose and debug lines come at the end. Links in it open with <kbd>Ctrl</kbd>/<kbd>⌘</kbd>+click, as in the blocks.

- With **Output of ended background jobs** on (see [When a job ends](#when-a-job-ends)), Termwire fetches what a job wrote once it ended, in the same way.

## Limits

- **bash notices that a job ended at its next prompt**: a job that ends quietly stays pinned until a command runs (a job you stopped is the exception: its row goes away once it ended). zsh and fish notice at once.
- **PowerShell on Linux and macOS** does not notice when the process of a job it runs ends without being asked to. After **Force quit** killed one, Termwire marks the job stopped itself, but closing that PowerShell with `exit` can then hang: close the tab instead.
- **A job can be stopped only while the prompt is shown**, not while another command runs.
- Only the shell's own jobs are pinned. Processes started with `nohup` or `disown`, or by another program, are not jobs, but their output still becomes background blocks.
- **Without block rendering**, jobs are still pinned and can be stopped, and their output stays in the terminal where it appears.
- **What a job prints while a command runs** is part of that command's output: the terminal cannot tell the two apart.
- With a zsh `TRAPCHLD` function of your own, the integration does not add its own, so zsh then notices a job's end at the next prompt, as bash does.

## Details

The integration scripts report the running jobs to Termwire at each prompt (`OSC 633;P;Jobs=…`): zsh also when a job ends, fish each time it draws the prompt (it draws it again when a job ends), and bash and PowerShell when a job that was asked to stop ended (from a process or thread of their own, as neither runs anything while its line editor waits for a key). Termwire tells the shell's message that a job ended by the job's command in it, as the shells print it at different times: bash at its next prompt, after it reported the job gone. Stopping a job uses a key the scripts bind, followed by the job's id and the signal, sent as **data keys**: one key for each half byte. The shell's own line editor hands each of these keys to the script in the order they came, so nothing of them is ever typed into your command, also when you click several times or type while Termwire sends them. In bash, zsh and fish 3 these are keys that no keyboard sends (`ESC [2428~`, and `ESC [2440~` to `ESC [2455~`). fish 4 and PowerShell read only keys a keyboard has (Windows' console only passes on function keys up to F12): <kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>Shift</kbd>+<kbd>F11</kbd>, then <kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>F5</kbd> to <kbd>F12</kbd> and <kbd>Alt</kbd>+<kbd>Shift</kbd>+<kbd>F5</kbd> to <kbd>F12</kbd>. Where Windows' console paints the screen, the key that has the shell draw its prompt again where the cursor is (under the output) is `ESC [2431~` in bash, zsh and fish 3, and <kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>Shift</kbd>+<kbd>F7</kbd> in fish 4 and PowerShell; Termwire sends it once the output paused (for longer while its last line is not through), and only once until the shell did. In PowerShell, <kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>Shift</kbd>+<kbd>F8</kbd> and the job's id ask for what the job wrote: the script reports it with the session's secret (`OSC 633;P;JobOutput=…`), and Termwire ignores such a report from anything else. The scripts report which keys they bound at each prompt, with the session's secret. If you bound those keys yourself, the integration's bindings replace them in Termwire's sessions.

See also: [Command blocks](/guide/command-blocks) · [Shell integration](/guide/shell-integration) · [The terminal](/guide/terminal)
