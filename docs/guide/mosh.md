---
title: Mosh
description: Use the built-in Mosh client for sessions that survive network changes, roaming and sleep, bootstrapped over SSH, no mosh-client binary required.
---

# Mosh

[Mosh](https://mosh.org/) (mobile shell) keeps a session alive when your network changes: switching from Wi-Fi to mobile data, closing the laptop lid, roaming between access points. Termwire contains a **native Mosh client** written in Rust, wire-compatible with `mosh-server` 1.3 and 1.4. You do not need to install `mosh-client` locally.

## Turn on Mosh for a host

1. Make sure `mosh-server` is installed on the server and UDP is allowed (see [Requirements](#requirements)).
2. Open the host (or a group, for all its hosts) and turn on **Use Mosh** in the **Mosh** card.
3. Connect as usual. Termwire logs in over SSH, starts `mosh-server`, and switches to Mosh.

## Requirements

- `mosh-server` installed on the host (`apt install mosh`, `dnf install mosh`, `brew install mosh` …).
- UDP traffic to the server allowed, by default `mosh-server` picks a port between 60000 and 61000.
- Working SSH access: Mosh starts through SSH.

## Server command

Optionally change the **Server command** in the **Mosh** card; the default is:

```bash
mosh-server new -s -l LANG=en_US.UTF-8
```

## How a Mosh session starts

1. Termwire connects over SSH as usual: with your keys, jump hosts, proxy and host-key checks.
2. It runs the server command, which prints `MOSH CONNECT <port> <key>` and detaches.
3. The SSH connection is no longer needed; the session continues over **UDP**, encrypted and authenticated with **AES-128-OCB3** using the session key from step 2.

## Roaming and resilience

- The server always replies to the address of the newest authentic packet, so Termwire can switch networks at any time.
- Like the reference client, Termwire hops to a new local port automatically after 10 seconds without a round trip.
- Mosh synchronizes the **screen state** rather than a byte stream: after a long disconnect you see the current screen immediately, without replaying everything that happened.
- Packets that fail authentication are dropped silently; replayed and wrong-direction packets are rejected.

## Session logs

Mosh sessions are recorded to [encrypted session logs](/guide/session-logs) like SSH sessions, listed with the type **Mosh**. A log holds the screen updates Termwire received: after a disconnect it shows the screen as it was when the connection came back, not what happened in between.

## Limitations

Mosh carries an interactive terminal only. Port forwarding, agent forwarding and SFTP need an SSH connection; use a regular SSH tab or a [file explorer tab](/guide/sftp) for those. Scrollback is what Termwire's terminal has received; Mosh itself does not resend history.

`mosh-server` passes on only window titles and the clipboard of the escape sequences programs write. [Shell integration](/guide/shell-integration) reports prompts, commands and the working directory with such sequences, so it does not work over Mosh: Mosh sessions have no [command blocks](/guide/command-blocks), [background blocks](/guide/background-jobs) or command line edited by Termwire, and the shell edits the line as in any terminal.

**See also:** [Hosts & groups](/guide/hosts-and-groups) · [Jump hosts & proxies](/guide/jump-hosts-and-proxies) · [Session logs](/guide/session-logs)
