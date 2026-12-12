---
title: Program status
description: See at a glance which terminal has a coding agent waiting for your permission, a build still running or a test run that finished or failed, on tabs, pane headers and a Needs you list, with notifications. Programs report it with OSC 7501 or OSC 9;4.
---

# Program status

Programs that run for a while (coding agents, builds, test runners, deploy scripts) can tell Termwire what they are doing. Termwire shows it on the terminal's tab, so you see from any other tab whether a program is still **working**, **needs you** (it waits for a permission, an answer or a sign-in), is **done** or has **failed**.

## What you see

- **On tabs**: a tab you are not looking at shows a mark for the most urgent program in it: a progress ring (or a spinner when there is no percentage) while it works, a raised hand while it needs you (a shield when it asks for permission, a speech bubble for a question, a key for a sign-in), a check when it is done and a cross when it failed. The tab you are in shows only that a program works or needs you. Hover a mark to read what the program reported: its name, its state, its progress and its message, and which terminal it is in.
- **On split panes**: each terminal pane's header shows its own mark, and the split's tab shows the most urgent of its panes. Needs you comes first, then failed, done, working and idle.
- **Needs you**: while a terminal needs you, a raised hand with a count appears at the right of the title bar. It lists the terminals that need you, the ones waiting for you first, then the newest; choose one to go to it. The [command palette](/guide/keyboard-shortcuts) lists them at the top as well. On a phone, they are listed at the top of **Connections**, and the Connections button gets a dot.

A program's result (done or failed) stays until you have seen it: it goes when you are in that terminal (its tab, or its pane of a split) with the window in front. When the program ends (a new shell prompt starts, or the session closes), what it reported while it ran goes with it.

## Notifications

When a program needs you, or is done or failed, while you are in another tab or another app, Termwire tells you with a notification that takes you to the terminal. A program reporting in a loop is limited to a few notifications.

Turn them off in **Settings → General → Notifications** with **Notify when a program needs you** and **Notify when a program is done**. **Program status on tabs** in **Settings → General** hides the marks and the Needs you list (AI agents still see the status, see below).

## For program authors: OSC 7501

A program reports its status with an escape sequence written to the terminal:

```text
ESC ] 7501 ; key=value:key=value… ST
```

`ST` is `ESC \` or `BEL`. Keys:

| Key        | Value                                                                                                                                                                              |
| ---------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `state`    | Required. `idle`, `working`, `blocked` (needs the user), `done` (a result the user has not seen), `error`, or `clear` (removes the record and its children; without an `id`, all). |
| `id`       | Which record: a path like `build/test` for a child of `build`. Without it, the terminal's root record. At most 128 bytes, 8 segments of up to 32 visible ASCII characters.         |
| `kind`     | With `blocked`: `permission`, `question` or `auth`.                                                                                                                                |
| `progress` | With `working` or `blocked`: a whole number from 0 to 100.                                                                                                                         |
| `app`      | A stable id of the program, such as `my-agent` (letters, digits, `.`, `_`, `-`). Child records take it from their parent.                                                          |
| `title`    | A short label, base64-encoded UTF-8, at most 192 bytes.                                                                                                                            |
| `msg`      | One line, base64-encoded UTF-8, at most 2048 bytes.                                                                                                                                |

Each report replaces its record entirely: keys you leave out are gone. Unknown keys are ignored, malformed pairs are skipped, and of a repeated key the last counts. A report with an unknown state or an invalid `id`, or whose `title` or `msg` holds control characters or invalid UTF-8 or is too long, is ignored whole, and so is a sequence longer than 4096 bytes. A terminal keeps up to 256 records; the one updated longest ago makes room for a new one.

```bash
b64() { printf %s "$1" | base64 | tr -d '\n'; }

printf '\e]7501;state=working:app=deploy:progress=40:title=%s\a' "$(b64 'Deploy')"
printf '\e]7501;state=blocked:kind=question:msg=%s\a' "$(b64 'Roll out to production?')"
printf '\e]7501;state=done:msg=%s\a' "$(b64 'Deployed v2.3.1')"
printf '\e]7501;id=tests/unit:state=error:msg=%s\a' "$(b64 '3 tests failed')"
printf '\e]7501;state=clear\a'
```

To find out whether the terminal supports it, send `ESC ] 7501 ; ? ST`. Termwire answers on the program's input with `ESC ] 7501 ; ?states=idle,working,blocked,done,error,clear:kinds=permission,question,auth ESC \`.

Records of `working`, `blocked` and `idle` programs end when the next shell prompt starts (this needs [shell integration](/guide/shell-integration)) or the session closes. Without shell integration they stay until the program reports again or clears them, so clear your records before you exit.

Everything a program reports is shown as plain text, never as markup: invisible characters that change the direction of text are removed, and nothing is ever sent back to the program but the answer above.

## OSC 9;4 progress

Programs that show their progress with the ConEmu and Windows Terminal sequence `ESC ] 9 ; 4 ; state ; percent ST` (`winget`, some build tools) get a mark too: state `1` is working with its percentage, `3` working without one, `4` (paused) working, `2` failed, and `0` clears it.

```bash
printf '\e]9;4;1;60\a'
```

As soon as a program in the terminal sends an `OSC 7501` report, `OSC 9;4` is ignored there.

## AI agents

The `list_terminals` tool of [AI agents](/guide/ai-agents) lists each terminal's program status (state, kind, progress, program, title and message, the most urgent first), so an agent can see whether another agent in another terminal is waiting for you. Secrets in the texts are redacted as in command lines.
