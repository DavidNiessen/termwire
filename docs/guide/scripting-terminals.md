---
title: Scripting terminals with tw
description: Run a command in a new tab or split, type into a terminal, read its output, wait for a command and follow what happens, and open links in your browser, from the command line with tw, locally and over SSH, with the same approvals as AI agents.
---

# Scripting terminals with tw

Besides [opening files](/guide/opening-files), `tw` controls terminals from the command line: run a command in a new tab or split, type text and keys into a terminal, read what it shows, wait for its command to finish, and follow what happens in it. It works in local shells and over SSH, with nothing to install on the server.

```bash
tw run --split right --label tests -- npm test --watch
```

Termwire asks you before `tw` does anything, exactly as it asks [AI agents](/guide/ai-agents): the dialog says **A command in a terminal wants to act** and names the terminal `tw` was typed in (and its host). Your answer, the [read-only mode](/guide/ai-agents#read-only-mode-and-host-scope) and the activity list work as for agents, with `tw` as the agent's name.

## Commands

| Command                                  | What it does                                                                                                                   |
| ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| `tw run [OPTIONS] -- COMMAND…`           | Opens a terminal like this one (the same host, or a local shell with the same profile), runs `COMMAND` in it and prints its id |
| `tw send [-t TARGET] [--submit] [TEXT…]` | Types `TEXT` (or what is piped in) into a terminal; `--submit` presses Enter after it                                          |
| `tw key [-t TARGET] KEY…`                | Presses keys in a terminal, such as `enter`, `ctrl+c` or `q`                                                                   |
| `tw capture [-t TARGET] [--lines N]`     | Prints the last lines a terminal shows (50 by default, at most 1000)                                                           |
| `tw capture [-t TARGET] --blocks N`      | Prints its last commands (at most 20), each with its output and exit status                                                    |
| `tw wait -t TARGET [--timeout T]`        | Waits for the command running in a terminal and exits with its exit status                                                     |
| `tw events [-t TARGET]`                  | Prints what happens in a terminal as it happens, until it closes or you press <kbd>Ctrl</kbd>+<kbd>C</kbd>                     |
| `tw ls`                                  | Lists the terminals `tw` can reach                                                                                             |
| `tw close -t TARGET`                     | Closes a terminal                                                                                                              |
| `tw open URL…`                           | Opens links in the browser of the device Termwire runs on (see [below](#open-links-in-your-browser))                           |
| `tw help`                                | Shows a summary of the commands                                                                                                |

`TARGET` is a terminal's id (or its first characters, at least four), or its label: the name you gave it with `--label`, or its tab's name. Without `-t`, a command acts on the terminal you typed it in. Each terminal's id is in the environment variable `TERMWIRE_TERMINAL`, so a script can hand it on. `T` is a duration such as `90` (seconds), `30s`, `10m` or `1h`.

`--json` prints the result as JSON (one object per line for `tw events`), for scripts and tools such as `jq`.

### Run a command in a new terminal

```bash
tw run -- make watch
tw run --split down --label logs --no-focus -- journalctl -f
tw run --wait --timeout 20m -- ./deploy.sh staging
```

| Option                          | What it does                                                                           |
| ------------------------------- | -------------------------------------------------------------------------------------- |
| `--split right\|left\|up\|down` | Opens a pane on that side of this terminal instead of a new tab                        |
| `--label L`                     | Names the tab or pane (and makes `-t L` find it)                                       |
| `--cwd DIR`                     | Runs in `DIR` (default: the folder you are in)                                         |
| `--no-focus`                    | Leaves the keyboard where it is: the new terminal opens in the background              |
| `--keep-open`                   | Keeps the terminal open after the command ends (by default it closes when it succeeds) |
| `--wait`                        | Waits for the command and exits with its exit status (`--timeout T` limits the wait)   |

The new shell starts with [shell integration](/guide/shell-integration), and the command is typed at its first prompt, so you see it run as if you had typed it, and Termwire knows when it ends. On a server, `--cwd` changes to the folder first (`cd 'DIR' && COMMAND`).

A terminal that `tw run` opened can be closed with `tw close` without asking again; closing any other terminal asks.

### Type into a terminal

```bash
tw send -t logs --submit 'grep -i error app.log'
printf 'y\n' | tw send -t setup
tw key -t server ctrl+c
tw key -t pager q
```

Keys are `enter`, `tab`, `esc`, `space`, `backspace`, `delete`, `insert`, `home`, `end`, `pgup`, `pgdn`, the arrows `up`, `down`, `left`, `right`, `f1` to `f12`, `shift+tab`, `ctrl+KEY` (also `^C` or `C-c`), `alt+KEY` (also `M-x`), or a single character as itself. `tw send` takes up to 64 KiB; line breaks are typed as Enter. Text is never typed into a terminal that shows a password prompt.

### Read a terminal and wait for it

```bash
tw capture -t tests --lines 20
tw capture -t tests --blocks 1 --json | jq .commands[0].exit_status
tw wait -t build --timeout 10m && notify-send 'Build done'
```

[Secrets are masked](/guide/ai-agents#terminals) in what `tw capture` and `tw events` print, as for agents, unless you turned **Mask secrets in terminal and editor text** off.

`tw wait` needs `-t` and another terminal than the one it runs in. Without a running command, it returns the exit status of that terminal's last command. Right after `tw run`, it waits for the command `tw run` is about to type.

### Follow a terminal

`tw events -t build` prints one line per event: `started COMMAND`, `finished STATUS COMMAND`, `cwd PATH` (the folder changed), `bell` (at most one a second) and `closed`. With `--json`, each line is an object with `type`, `terminal`, `at` (Unix milliseconds) and, as fits, `command`, `block`, `exit_status` or `path`.

```bash
tw events -t build --json | jq -r 'select(.type == "command_finished") | .exit_status'
```

## Open links in your browser

`tw open URL` opens a link in the browser of the device Termwire runs on, also from a server you are connected to: a sign-in page of `gh auth login`, an OAuth device code, a dashboard a tool printed. `tw URL` does the same.

```bash
tw open https://github.com/login/device
tw https://grafana.example.com/d/abc mailto:ops@example.com
```

- Only `http`, `https` and `mailto` links open, up to 8 at a time and 8 KiB each. Other schemes (`file:`, `javascript:`, `ssh:`, an app's own scheme) are refused with a message, and so are links with spaces, control or invisible characters (write them as `%20` and the like) and links with a user name or password in them.
- The link is shown as the browser gets it: an international host name in punycode (`xn--…`), other characters percent-encoded, so letters that look alike and invisible characters cannot hide where it goes.
- Files among the links still open in the editor (see [Opening files](/guide/opening-files)).

### Who is asked

A program on a server chooses the link, so the first link from a host asks: **_host_ wants to open a link**, with the site and the whole link. Choose:

- **Cancel**: nothing opens; `tw` says so and exits with 1.
- **Open**: this link only.
- **Open and allow for this host**: further links from that host, in any of its terminals, open without asking until Termwire locks (for a connection that is not a saved host: links from that terminal, until it closes).
- **Always allow links from _host_ on this device**, then **Open and always allow**: links from that saved host never ask on this device. The hosts you chose are listed in **Settings → AI agents → Links from terminals**; remove one there to be asked again.

The dialog also notes when a link is not encrypted (`http`), when its host name has international letters, and when it goes to `localhost`, which on your device is not the server (forward the port first, see [Port forwarding](/guide/port-forwarding)).

Links from a local shell open without asking: programs on this device can open your browser themselves. Even where a host may open links without asking, it asks again when it opens more than a few in a short time (about one every 5 seconds after the first 4). Every link is listed in the activity list in **Settings → AI agents**.

### Programs that open a browser (`$BROWSER`)

Many programs open a browser through the `BROWSER` environment variable: `gh`, `git web--browse`, Python's `webbrowser`, and `xdg-open` on a server without a desktop. In an SSH session with shell integration, bash, zsh and fish set `$BROWSER` to `termwire-browser`, unless it is set already, so these programs open links on your device the same way, with the same questions. PowerShell does not get `$BROWSER`; `tw open` works there.

`termwire-browser` is a small script that shell integration writes into a folder only you can read, `termwire-browser-UID` in `$XDG_RUNTIME_DIR` (or `$TMPDIR`, or `/tmp`), once for all your shells on that server. It needs the terminal it was started from: in a program started elsewhere (cron, or a `tmux` session attached from another terminal) it says _Termwire did not answer_.

To keep your own browser, set `BROWSER` in your shell's startup file; Termwire leaves it alone. **Settings → AI agents → Set $BROWSER on servers** turns it off for terminals opened from then on, and **Open links from terminals** turns opening links off altogether.

## Exit status

| Status | Meaning                                                                                                 |
| ------ | ------------------------------------------------------------------------------------------------------- |
| 0      | Done                                                                                                    |
| 1      | An error: the terminal was not found, you denied it, Termwire did not answer, …                         |
| 2      | Wrong usage (an unknown option, a missing value), or this shell cannot reach Termwire                   |
| 0–255  | `tw wait` and `tw run --wait`: the command's own exit status                                            |
| 124    | `tw wait` and `tw run --wait`: the timeout passed while the command was still running                   |
| 125    | `tw wait` and `tw run --wait`: `tw` could not wait (for example, the terminal has no shell integration) |

Messages go to standard error, starting with `tw:`, so the output of `tw capture` stays clean.

## What `tw` needs

- **Shell integration** in the terminal you type `tw` in, with bash, zsh, fish or PowerShell. See [What `tw` needs](/guide/opening-files#what-tw-needs) for opening files; the same applies.
- **A file channel to that terminal's machine**: this device for a local shell, the session's SFTP channel for SSH. Telnet and serial sessions, SSH sessions with SFTP turned off, and WSL shells cannot use these commands (`tw` says _Termwire did not answer_).
- **Shell integration in the terminal `tw run` opens**, so the command can be typed at its prompt. For a server whose shell integration is set to **Ask**, answer the question in the new terminal.
- **Allow tw in terminals** in **Settings → AI agents**. It is on by default and does not need **Allow AI agents**; turned off, `tw` still opens files, but every other command fails with _terminal control with tw was turned off_.

With **Hosts → Selected** in Settings → AI agents, `tw` reaches only terminals of the selected hosts, like agents.

## Approvals

`tw run`, `tw send`, `tw key` and `tw close` change something, so they always ask; `tw capture`, `tw wait`, `tw events` and `tw ls` follow **Ask before**, except that reading a local shell, an ad-hoc connection or a serial console always asks. The dialog shows exactly what will run or be typed.

**Allow for this session** lets `tw` in that one terminal use the same command on the same host (or terminal) without asking, until the terminal closes or the vault locks. It never covers `tw` in other terminals. In read-only mode, only the reading commands work.

## Security

`tw` cannot be imitated by other output in the terminal, such as a `cat` of a crafted file or a page fetched with `curl`:

- **A key per terminal.** Each terminal gets a random key when it starts. The shell integration keeps it in a shell variable and takes it out of the environment, so programs you start do not inherit it. It is never shown, typed into the terminal or passed to the app's interface; over SSH, Termwire sends it to the shell together with the integration script, with echo off.
- **Requests stay out of the output.** `tw` writes its request (with the key) into a new private folder in the machine's temp folder (only you can read it) and names only that folder in an `OSC 633` sequence. Termwire reads the request over the terminal's own file channel, checks the key, and deletes the request at once, so it can be used once. A request with a wrong key, or a folder that does not hold one, is ignored without a word.
- **A key for links.** `termwire-browser` runs as an ordinary program, so it cannot have the terminal's key. Over SSH, the shell gets a second key for it, kept in the environment variable `TERMWIRE_LINK_KEY`: a request with that key can only open links (with the questions above), nothing else.
- **Limits.** A terminal can have at most 8 requests at a time and about 5 a second (in bursts of up to 20); requests, text and labels have size limits. Termwire answers into the same folder, which `tw` removes when it is done, also after <kbd>Ctrl</kbd>+<kbd>C</kbd>.

Anything that runs as your user on that machine and can read the shell's memory or its private folder could also make requests, as it could type into your terminal. Your approval is the control: read the dialog before you allow something.

---

**Related:** [Opening files](/guide/opening-files) · [AI agents (MCP)](/guide/ai-agents) · [Shell integration](/guide/shell-integration) · [Split panes](/guide/workspaces)
