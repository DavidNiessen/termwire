---
title: Hosts & groups
description: Add, organize, search and connect to hosts; tags, favorites, per-host terminal appearance, SSH options and the local terminal.
---

# Hosts & groups

The **Hosts** section of the vault is where you manage the machines you connect to.

## Adding a host

Choose **New host** and fill in what you need; everything is saved automatically.

**General**

- **Label** (shown in lists and tabs), **address** and **port**.
- **Parent group**, **tags** and **notes**. Mark frequently used hosts as **favorites**.

**Credentials**

- **Use an identity** from the keychain, or **Custom credentials…** with a username, a password (stored encrypted) and keys. See [Identities & keychain](/concepts/identities-and-keychain).

**SSH options**

| Option                    | What it does                                                                                                                                           |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Jump hosts                | Connect through other saved hosts, in order (ProxyJump). See [Jump hosts & proxies](/guide/jump-hosts-and-proxies)                                     |
| Proxy                     | HTTP CONNECT or SOCKS5 proxy for the first hop                                                                                                         |
| Agent forwarding          | Lets the server use your keys for onward connections (with optional per-use confirmation)                                                              |
| X11 forwarding            | Shows graphical programs started on the server on your screen. See [X11 forwarding](#x11-forwarding)                                                   |
| Shell integration         | Command blocks, exit codes and more in the shell: ask when connecting (default), on or off. See [Shell integration](/guide/terminal#shell-integration) |
| Environment variables     | Sent on connect; the server must allow them with `AcceptEnv`                                                                                           |
| Startup snippet           | A [snippet](/guide/snippets) run right after login                                                                                                     |
| Keepalive interval        | Seconds between keepalive messages (default 30)                                                                                                        |
| Compression               | Enables `zlib@openssh.com` / `zlib`                                                                                                                    |
| Post-quantum key exchange | Prefers `mlkem768x25519-sha256`, falling back automatically (on by default)                                                                            |
| Allow legacy algorithms   | Adds SHA-1, `ssh-rsa` and CBC ciphers for very old servers — always after the secure choices                                                           |
| Strict host key checking  | Refuse unknown hosts instead of asking. See [Known hosts](/guide/known-hosts)                                                                          |

**Other protocols** — enable [Mosh](/guide/mosh) or [Telnet](/guide/telnet) for the host.

**Terminal** — theme, font family and size, backspace key, terminal type, encoding and scrollback can be set per host or per group.

Any of these can instead be set on a group and [inherited](/concepts/groups-and-inheritance).

### X11 forwarding

With **X11 forwarding** on, graphical programs you start on the server (`xclock`, `xeyes`, a GUI editor, …) open as windows on this computer. You need an X server here:

- **Linux**: the X server of your desktop (or XWayland); Termwire uses `$DISPLAY`.
- **macOS**: [XQuartz](https://www.xquartz.org/); without `$DISPLAY` Termwire uses display `:0`.
- **Windows**: VcXsrv or X410; without `%DISPLAY%` Termwire uses `localhost:0`.

The server needs `X11Forwarding yes` in its `sshd_config` and the `xauth` program installed. If it refuses, the terminal says so and the session continues without X11.

Termwire forwards like `ssh -Y`, with the same cookie spoofing as OpenSSH: the server only ever gets a random fake cookie, and Termwire swaps it for your display's real cookie (from `$XAUTHORITY` or `~/.Xauthority`) only for connections that present the fake one. Forwarded programs still get full access to your display: they can read your keystrokes and see your other windows, so enable X11 forwarding only for servers you trust. Mosh sessions do not forward X11.

## Groups

Create a group with **New group**, nest it under another group, and move hosts into it by choosing their parent group. Opening a group shows its hosts and subgroups, and its own settings editor. Deleting a group never deletes hosts: its hosts and subgroups move up to the parent group.

## Finding hosts

- The search field filters by label, address and tags (every word must match); **Filter by tags** narrows the list further. Favorites are listed first.
- Switch between **grid view** and **list view**.
- <kbd>Mod</kbd>+<kbd>J</kbd> jumps to any host or open tab from anywhere, and <kbd>Mod</kbd>+<kbd>K</kbd> opens the command palette with hosts, tabs, snippets and actions.
- Type a connection string such as `ssh -p 2222 alice@example.com` into the search field and press <kbd>Enter</kbd> to [quick-connect](/guide/quick-start#_2-add-a-host) without saving a host.

## Connecting

Double-click a host, press <kbd>Enter</kbd> on it, or use **Connect**. Select several hosts and choose **Connect all**, or tick several hosts in the new-tab dialog to open them as [panes of one tab](/guide/workspaces#splitting). Use **Open in file explorer** to browse its files in a [file explorer tab](/guide/sftp) instead.

While connected, the tab's status dot shows the state: connecting, connected (with an indicator for unread output in background tabs), error or disconnected. If the network drops, Termwire reconnects automatically (Settings → Terminal → _Reconnect automatically after network loss_), and **Reconnect** is always one click away.

## The local terminal

On desktop, <kbd>Mod</kbd>+<kbd>T</kbd> opens a local shell in a new tab, and the **▾** next to the title bar's **+** lists all your [terminal profiles](/guide/terminal#terminal-profiles): Windows PowerShell, PowerShell 7, Command Prompt, Git Bash and WSL distributions on Windows, your login shell and the other installed shells on macOS and Linux, plus any program you add under **Settings → Terminal → Terminal profiles**.

With **Shell integration** on, local bash, zsh, fish, PowerShell and cmd shells load Termwire's integration script automatically, without changes to your dotfiles. Your usual startup files are still read.

## Terminal features

- **Tabs, autocomplete, syntax highlighting, command blocks, command history and AI**: see [The terminal](/guide/terminal).
- **Search** the output with <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>F</kbd> (<kbd>⌘</kbd>+<kbd>F</kbd> on macOS).
- **Colour schemes**: the original Midnight, Daylight, Ember (production) and Glacier, plus Dracula, Nord, Gruvbox, Catppuccin, Tokyo Night, Solarized, One Dark and more; per host, per group, or for every terminal in **Settings → Appearance → Terminal**, where the active [theme](/guide/appearance)'s own palette is the default.
- **Output highlighting** for errors, warnings, IP and MAC addresses, dates, UUIDs and hashes, plus your own patterns (optional).
- **OSC 52** clipboard writes from tmux or vim: _Ask_ (default), _Allow_ or _Deny_.
- **Tab title**: tabs show the host's label by default; the working directory, the title programs set or the program running instead — see [Tabs](/guide/terminal#tabs).
- Copy on select, right-click to paste, Option as Meta key (macOS), cursor style (a bar by default; block and underline too) and blink (in **Settings → Appearance → Terminal**), scrollback size (10 000 lines by default).
- **Shell integration**: if the shell emits the common shell-integration escape sequences (OSC 133 or OSC 633 prompt and command marks, OSC 7 working directory), Termwire records each command in the host's [history](/guide/snippets#command-history). Password prompts are detected so that what you type there is never recorded.

## Shell integration, OS detection and history import

These switches are under **Settings → Terminal**.

- **Shell integration** (on by default) loads Termwire's integration script into [local shells](#the-local-terminal); it powers [command blocks](/guide/terminal#command-blocks). For SSH sessions it sends the variable `TERMWIRE_SHELL_INTEGRATION` with the shell request, set to a random value for each session that the script adds to the command lines it reports, so commands printed by anything else (a file you `cat`, a server banner) never end up in your history, and you can load it into a running bash, zsh, fish, PowerShell or cmd from the command palette (**Enable command blocks in this session**) or automatically — see [The terminal](/guide/terminal#shell-integration). The scripts for bash, zsh, fish and PowerShell are in [`crates/term-intel/scripts`](https://github.com/DavidNiessen/termwire/tree/main/crates/term-intel/scripts). They do nothing unless that variable is set, so you can source one from your remote dotfile (for example `~/.bashrc`, or `$PROFILE` for PowerShell). The server must accept the variable (`AcceptEnv TERMWIRE_SHELL_INTEGRATION` in `sshd_config`); otherwise export it yourself (to any value) before sourcing the script: you then get command blocks, but the commands are not added to your history.
- **Detect remote operating system** (on by default) checks `/etc/os-release` or `uname` after you log in to a saved host whose operating system is not set, and fills it in so the host shows the right icon. An operating system you picked yourself is never changed.
- **Import remote shell history** (off by default) reads the end of `~/.bash_history`, `~/.zsh_history` and `~/.local/share/fish/fish_history` once per saved host and adds the commands to the host's [history](/guide/snippets#command-history).

Detection and import each open a short-lived extra SSH channel in the background after the terminal is up. Turn them off for servers that allow only one session per connection (`MaxSessions 1`). They are not used for Mosh sessions.
