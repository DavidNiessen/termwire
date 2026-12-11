---
title: Hosts & groups
description: Add, organize, search and connect to hosts; tags, favorites, groups, per-host terminal appearance, SSH options and the local terminal.
---

# Hosts & groups

The **Hosts** section of the vault is where you keep the machines you connect to. Save a server once (its address, user name, key and options) and you can connect with a double-click from then on. **Groups** keep long lists tidy and let many hosts share the same settings.

<kbd>Mod</kbd> means <kbd>⌘</kbd> on macOS, iPhone and iPad and <kbd>Ctrl</kbd> elsewhere.

## Add a host

1. Choose **New host**.
2. Enter the **address** and, under **General**, a **label** (shown in lists and tabs).
3. Under **SSH**, enter the **username** and, if needed, the **port**, a **password** or **keys**, or pick an identity (see [Credentials](#credentials)).

Changes are saved automatically as you type. On phones, press **Save** instead.

To make a similar host quickly, right-click an existing one and choose **Duplicate**: the copy is named "… (copy)" and has the same settings.

## Connect

- **Double-click** a host, select it and press <kbd>Enter</kbd>, or choose **Connect** in the host's details or its right-click menu. On phones, tap the host.
- Type in the search field and press <kbd>Enter</kbd> to connect to the first host that matches.
- Type a connection string such as `ssh -p 2222 alice@example.com` into the search field and press <kbd>Enter</kbd> to [quick-connect](/guide/quick-start#_2-add-a-host) without saving a host.
- Right-click a group and choose **Connect all** to open every host in the group and its subgroups.
- Choose **Open in file explorer** to browse a host's files in a [file explorer tab](/guide/sftp) instead.
- Choose **Containers…** to open a shell in, the logs of or the files of a Docker or Podman container or Kubernetes pod running on the host; see [Containers](/guide/containers).

### From the new-tab dialog

The **New tab** dialog opens from the **+** in the title bar, or with <kbd>⌘</kbd>+<kbd>O</kbd> / <kbd>⌘</kbd>+<kbd>Shift</kbd>+<kbd>N</kbd> on macOS and <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>N</kbd> elsewhere. (On devices without a local terminal, <kbd>Mod</kbd>+<kbd>T</kbd> opens it too.)

- **Recent connections** lists up to twelve saved hosts, the one you connected to most recently first. Typing filters it by label, address and tags.
- <kbd>Enter</kbd> connects to the first entry. With an empty search, that is the host you connected to last, so <kbd>Enter</kbd> right after opening the dialog reconnects it. A connection string such as `alice@example.com` quick-connects instead.
- Tick several hosts and choose **Create workspace** to open them as [panes of one tab](/guide/workspaces#splitting).
- The dialog also opens a local terminal (one entry per [terminal profile](/guide/terminal#terminal-profiles)) and a **File explorer** on this device or on a host.

### While connected

The tab's status dot shows the state: connecting, connected (with an indicator for unread output in background tabs), error or disconnected. If the network drops, Termwire reconnects automatically (**Settings → Terminal → Reconnect automatically after network loss**), and **Reconnect** is always one click away.

## Organize with groups

- **Create a group** with **New group**. Nest it under another group by choosing its **Parent group**.
- **Move hosts into a group** by dragging them onto the group's card, or onto a group in the path at the top of the list (**All hosts** takes them out of every group). To move several at once, select them with <kbd>Mod</kbd>-click or <kbd>Shift</kbd>-click and drag one of them: the label next to the pointer says **Move N hosts to …**, or **Already in …** if there is nothing to move. You can also choose a host's **Parent group** in its details. Dragging works with a mouse or pen; on touch screens, use **Parent group**.
- **Open a group** (double-click it) to see its hosts and subgroups. Click it once to open its settings.
- **Delete a group**: its hosts and subgroups move up to the parent group. Deleting a group never deletes hosts.

Settings you put on a group apply to every host below it unless a host sets its own value. See [Groups & inheritance](/concepts/groups-and-inheritance).

## Find hosts

- The search field filters by label, address and tags (every word must match); **Filter by tags** narrows the list further. Favorites are listed first.
- Mark hosts you use often with **Add to favorites** in their right-click menu.
- Switch between **Grid view** and **List view**.
- <kbd>Mod</kbd>+<kbd>J</kbd> jumps to any host or open tab from anywhere, and <kbd>Mod</kbd>+<kbd>K</kbd> opens the command palette with hosts, tabs, snippets and actions.

## Host settings

A host's details have these sections. Everything except **Address**, **General** and **Notes** can also be set on a group and [inherited](/concepts/groups-and-inheritance).

### General

- **Label**, **address** (in its own **Address** card) and **port** (under **SSH**).
- **Parent group**, **tags** and **notes**.

### Credentials

In the **SSH** card, type a **Username** and, if needed, a **Password** (stored encrypted) and **Keys**, or press **+** next to the username to **use an identity** from the keychain instead. With an identity selected, **Custom credentials…** switches back. See [Identities & keychain](/concepts/identities-and-keychain).

### SSH options

Press **Show more** in the **SSH** card for:

| Option                    | What it does                                                                                                                                      |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| Jump hosts                | Connect through other saved hosts, in order (ProxyJump). See [Jump hosts & proxies](/guide/jump-hosts-and-proxies)                                |
| Proxy                     | HTTP CONNECT or SOCKS5 proxy for the first hop                                                                                                    |
| Agent forwarding          | Lets the server use your keys for onward connections. Termwire asks you to confirm each use. See [Agent forwarding](/guide/keys#agent-forwarding) |
| X11 forwarding            | Shows graphical programs started on the server on your screen. See [X11 forwarding](#x11-forwarding)                                              |
| Post-quantum key exchange | Prefers `mlkem768x25519-sha256`, falling back automatically (on by default)                                                                       |
| Allow legacy algorithms   | Adds SHA-1, `ssh-rsa` and CBC ciphers for very old servers, always after the secure choices                                                       |
| Compression               | Enables `zlib@openssh.com` / `zlib`                                                                                                               |
| Strict host key checking  | Refuse unknown hosts instead of asking. See [Known hosts](/guide/known-hosts)                                                                     |
| Keepalive interval        | Seconds between keepalive messages (default 30)                                                                                                   |
| Startup snippet           | A [snippet](/guide/snippets) run right after login                                                                                                |
| Environment variables     | Sent on connect; the server must allow them with `AcceptEnv`                                                                                      |

### Integration

**Shell integration**: command blocks, exit codes, the working directory and file completion in the shell: **Ask when connecting** (default), **On** or **Off**. See [Shell integration](/guide/shell-integration).

**Resume programs**: whether this host's terminals, [reopened](/guide/terminal#close-and-reopen-tabs) on start or after you closed them, run the program that was running in them again: **Default (from Settings)**, **Resume**, **Ask first** or **Don't resume**. See [Resume programs](/guide/terminal#resume-programs).

### Other protocols

Turn on [Mosh](/guide/mosh) (**Use Mosh**, with its **Server command**) for the host. The **Telnet** card holds the settings of [Telnet](/guide/telnet) hosts.

### Appearance

**Terminal theme** and **Font size** for this host's terminals. Set on a group, they apply to all its hosts that do not set their own. Empty everywhere means your settings in **Settings → Appearance → Terminal**. You can also change both while connected, from the **Themes** side panel of the terminal.

### X11 forwarding

With **X11 forwarding** on, graphical programs you start on the server (`xclock`, `xeyes`, a GUI editor, …) open as windows on this computer. You need an X server here:

- **Linux**: the X server of your desktop (or XWayland); Termwire uses `$DISPLAY`.
- **macOS**: [XQuartz](https://www.xquartz.org/); without `$DISPLAY` Termwire uses display `:0`.
- **Windows**: VcXsrv or X410; without `%DISPLAY%` Termwire uses `localhost:0`.

The server needs `X11Forwarding yes` in its `sshd_config` and the `xauth` program installed. If it refuses, the terminal says so and the session continues without X11.

Termwire forwards like `ssh -Y`, with the same cookie spoofing as OpenSSH: the server only ever gets a random fake cookie, and Termwire swaps it for your display's real cookie (from `$XAUTHORITY` or `~/.Xauthority`) only for connections that present the fake one. Forwarded programs still get full access to your display: they can read your keystrokes and see your other windows, so enable X11 forwarding only for servers you trust. Mosh sessions do not forward X11.

## The local terminal

On desktop, <kbd>Mod</kbd>+<kbd>T</kbd> opens a local shell in a new tab, and the **▾** next to the title bar's **+** lists all your [terminal profiles](/guide/terminal#terminal-profiles): Windows PowerShell, PowerShell 7, Command Prompt, Git Bash and WSL distributions on Windows, your login shell and the other installed shells on macOS and Linux, plus any program you add under **Settings → Terminal → Terminal profiles**.

With **Shell integration** on, local bash, zsh, fish, PowerShell and cmd shells load Termwire's integration script automatically, without changes to your dotfiles. Your usual startup files are still read.

## In the terminal

What you can do once connected is described in the terminal pages:

- **Tabs, profiles, search, zoom and links**: [The terminal](/guide/terminal). Search the output with <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>F</kbd> (<kbd>⌘</kbd>+<kbd>F</kbd> on macOS).
- **Command blocks**: [Command blocks](/guide/command-blocks). **Autocomplete and syntax highlighting**: [Autocomplete](/guide/autocomplete). **Command history**: [Prompt & history](/guide/prompt-and-history). **AI**: [Local AI](/guide/local-ai).
- **Colour schemes**: the original Midnight, Daylight, Ember (production) and Glacier, plus Dracula, Nord, Gruvbox, Catppuccin, Tokyo Night, Solarized, One Dark and more; per host (see [Appearance](#appearance)) or for every terminal in **Settings → Appearance → Terminal**, where the active [theme](/guide/appearance)'s own palette is the default.
- **Output highlighting** for errors, warnings, IP and MAC addresses, dates, UUIDs and hashes, plus your own patterns (optional).
- **OSC 52** clipboard writes from tmux or vim: _Ask_ (default), _Allow_ or _Deny_.
- **Tab title**: tabs show the host's label by default; the working directory, the title programs set or the program running instead. See [Tabs](/guide/terminal#tabs).
- Copy on select, right-click to paste, what the Option key does (macOS), cursor style (a bar by default; block and underline too) and blink (in **Settings → Appearance → Terminal**), scrollback size (10 000 lines by default).
- **Shell integration**: if the shell emits the common shell-integration escape sequences (OSC 133 or OSC 633 prompt and command marks, OSC 7 working directory), Termwire records each command in the host's [history](/guide/prompt-and-history). Password prompts are detected so that what you type there is never recorded.

## Shell integration, OS detection and history import

These switches are under **Settings → Terminal**.

- **Shell integration** (on by default) loads Termwire's integration script into [local shells](#the-local-terminal); it powers [command blocks](/guide/command-blocks). For SSH sessions it sends the variable `TERMWIRE_SHELL_INTEGRATION` with the shell request, set to a random value for each session that the script adds to the command lines it reports, so commands printed by anything else (a file you `cat`, a server banner) never end up in your history, and you can load it into a running bash, zsh, fish, PowerShell or cmd from the command palette (**Enable command blocks in this session**) or automatically (see [Shell integration](/guide/shell-integration)). The scripts for bash, zsh, fish and PowerShell are in [`crates/term-intel/scripts`](https://github.com/DavidNiessen/termwire/tree/main/crates/term-intel/scripts). They do nothing unless that variable is set, so you can source one from your remote dotfile (for example `~/.bashrc`, or `$PROFILE` for PowerShell). The server must accept the variable (`AcceptEnv TERMWIRE_SHELL_INTEGRATION` in `sshd_config`); otherwise export it yourself (to any value) before sourcing the script: you then get command blocks, but the commands are not added to your history.
- **Detect remote operating system** (on by default) checks `/etc/os-release` or `uname` after you log in to a saved host whose operating system is not set, and fills it in so the host shows the right icon. An operating system that is already set (for example by a [cloud integration](/guide/cloud-inventory)) is never changed.
- **Import remote shell history** (off by default) reads the end of `~/.bash_history`, `~/.zsh_history` and `~/.local/share/fish/fish_history` once per saved host and adds the commands to the host's [history](/guide/prompt-and-history).

Detection and import each open a short-lived extra SSH channel in the background after the terminal is up. Turn them off for servers that allow only one session per connection (`MaxSessions 1`). They are not used for Mosh sessions.

**See also:** [Groups & inheritance](/concepts/groups-and-inheritance) · [Identities & keychain](/concepts/identities-and-keychain) · [Importing](/guide/importing)
