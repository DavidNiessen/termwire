---
title: Resume programs
description: 'When a terminal is reopened, on start or with Reopen closed, Termwire starts the program that ran in it again: your editor, REPL or coding agent comes back instead of a bare prompt. Settings per host, and the OSC 7577 protocol for program authors.'
---

# Resume programs

Programs that support it tell Termwire the command that brings them back, such as `vim notes.md` or `my-agent --resume 4f2c`. When a terminal is [reopened](/guide/terminal#close-and-reopen-tabs), on start or after you closed it, Termwire runs that command again, so you are back in your editor, REPL or agent session instead of at a bare prompt.

## How it works

- The program is started in the directory it named, as the program itself: a shell function or alias with the same name is not used. If it was the terminal's first process (a [terminal profile](/guide/terminal#terminal-profiles) that runs it instead of a shell), it starts in place of the shell again; otherwise Termwire types the command at the shell's first prompt, where it runs as a job of your shell, after your startup files.
- A note at the top of the terminal says what was resumed (**Resumed: vim notes.md**), with a link to the settings. Close it with **×**; it also goes away by itself.
- If a program cannot be resumed (the shell's prompt never comes, or it is cmd), the note says so. A program that fails to start is not tried again.
- Only one program is resumed per terminal: the one that started the others (an agent rather than the editor it opened), else the first one that registered.
- Programs that end on purpose (`:q`) say so, and are not resumed. One that was stopped (killed, crashed) is forgotten when the shell reports that its command ended or, in local terminals, when its process is gone.

## Settings

- **Resume programs** (**Settings → General**, under **Reopen tabs on start**; on by default) turns it on or off. It applies to terminals opened after turning it on: only those offer their programs to register.
- **Ask before resuming** (off by default) shows the command in the terminal with **Resume** and **Don't resume** first. A program you don't resume is forgotten.
- Each host and group has its own **Resume programs** in its **Integration** settings (inherited like the other host settings): **Default (from Settings)**, **Resume**, **Ask first** or **Don't resume**. With **Don't resume**, its shells are not offered to register at all.
- Commands are saved with the open tabs, encrypted in this device's vault, and never synced.

## Where it works

| Terminal                                        | Resume programs                                                                          |
| ----------------------------------------------- | ---------------------------------------------------------------------------------------- |
| Local shells (bash, zsh, fish, PowerShell, WSL) | Yes, with [shell integration](/guide/shell-integration) for programs typed at the prompt |
| SSH sessions, on desktop, tablets and phones    | Yes, with shell integration loaded (it carries the token to the shell)                   |
| cmd                                             | Only a program that was the terminal's first process                                     |
| Mosh, Telnet, serial, containers                | No: these sessions have no shell integration to carry the token, or no shell of yours    |

When Termwire itself runs as root, its terminals do not offer programs to register.

## For program authors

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

## Related

- [Background terminals](/guide/background-terminals): on desktop, local terminals keep running while Termwire is closed, so there is nothing to resume.
- [Close and reopen tabs](/guide/terminal#close-and-reopen-tabs): **Undo**, **Reopen closed** and **Reopen tabs on start**.
- [Shell integration](/guide/shell-integration): carries the token to shells over SSH.
