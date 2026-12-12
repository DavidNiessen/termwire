---
title: Background terminals
description: 'Keep local terminals running when you quit Termwire, lock the vault or install an update: builds, servers and coding agents go on, and reopened tabs attach to the same shell with its screen and scrollback. List, open and end them in Settings.'
---

# Background terminals

On Windows, macOS and Linux, local terminals can keep running when you quit Termwire, lock the vault or install an update: a build, a server or a coding agent goes on, and the reopened tab shows the terminal as it is now, with its screen and scrollback, instead of a new shell.

::: tip Not the same as background blocks
This page is about whole terminals that outlive the app. To run one command in the background while you keep typing in the same terminal, end it with `&`: see [Background blocks](/guide/background-jobs). Background blocks of a background terminal keep running with it.
:::

## Turn it on or off

It is on when both **Reopen tabs on start** and **Keep local terminals running when Termwire closes** (**Settings → General**, on by default) are on. It applies to local terminals opened after turning it on; SSH, Mosh, Telnet, serial and container sessions always end with the app.

## What happens to a terminal

- Closing a tab ends its terminal, as before. Quitting, locking and updates only let go of it. **Reopen closed**, **Duplicate** and a new split start a new shell (a reopened one [resumes its program](/guide/resume-programs)).
- The [quick terminal](/guide/quick-terminal) always ends with the app: it starts a new shell each time Termwire starts.
- A terminal attached to again is the same terminal for [`tw`](/guide/scripting-terminals): its id (`$TERMWIRE_TERMINAL`) and `tw` in it keep working. [Program status](/guide/program-status), [detected ports](/guide/port-forwarding#ports-detected-in-a-terminal), triggers and notifications come from what it prints after you attach: the screen drawn again does not report ports or ring anything a second time.
- A terminal belongs to the vault it was opened in: other vaults neither list nor attach to it. While the vault is locked, nothing is shown, and its terminals keep running.
- Background terminals end when you sign out or restart the computer. A reopened tab whose terminal has ended says so and starts a new shell, which then [resumes the program](/guide/resume-programs) that ran in it, if the program supports it.

## See and end them

**Settings → General → Background terminals** lists the local terminals of the open vault that run in the background: what runs in them (with [shell integration](/guide/shell-integration)) or their title, their directory, shell and when they started. **Show** goes to the tab that shows one, **Open** attaches a new tab to it, and **End** stops it and everything running in it (after asking).

## How it works

The first local terminal starts a small background process, `termwire session-host` (the same program, started on demand, never at login). It runs the shells and keeps each terminal's screen and its newest 1,000 lines of scrollback, and the app connects to it over a private local connection that only your user account can use (see [Session host](/security/#session-host)). It exits by itself a few seconds after its last terminal ends and the app has gone. After an update, terminals that were started by the previous version keep running in its host until they end, marked **Earlier version** in the list, and new terminals start in the new version's host.

## What is kept while no tab is attached

Some things are kept only while a tab is attached:

- What the terminal printed while no tab showed it is part of its scrollback, but [session logs](/guide/session-logs) and the saved output of **Keep their output** have a gap for that time.
- The [command blocks](/guide/command-blocks) of earlier commands come back as the terminal's scrollback, without their separators, exit status and duration (in block rendering, as one block); the prompt the shell waits at and the commands after it are blocks as usual.
- Questions programs ask the terminal (such as where the cursor is) are answered by the host while no tab is attached; images and other things the host does not keep come back only when the program draws them again.
- A status a program reported (progress, waiting for you) shows again when the program next reports it; `tw` requests made while no tab was attached are not answered.

## Related

- [Resume programs](/guide/resume-programs): when a terminal does start anew (after a restart, or for SSH), the program that ran in it starts again.
- [Close and reopen tabs](/guide/terminal#close-and-reopen-tabs): **Undo**, **Reopen closed** and **Reopen tabs on start**.
- [Session host](/security/#session-host): how the background process is secured.
