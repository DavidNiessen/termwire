---
title: Telnet
description: Connect to network equipment and legacy systems over Telnet (RFC 854) with proper option negotiation and window-size reporting.
---

# Telnet

Some switches, routers, embedded devices and legacy systems still only speak Telnet. Termwire includes a Telnet client for them.

::: danger Telnet is unencrypted
Everything — including your username and password — travels in clear text. Only use Telnet on trusted networks, for example a dedicated management VLAN, or through an SSH tunnel.
:::

## Add a Telnet host

Telnet hosts are created by [importing](/guide/importing): CSV (`protocol` column `telnet`), MobaXterm, PuTTY and SecureCRT imports create Telnet hosts automatically where the source says so. Such a host connects over Telnet instead of SSH.

For a quick start, a CSV file with one line per device is enough:

```text
label,address,port,username,protocol
switch-core,10.0.0.2,23,admin,telnet
```

## Telnet settings

The **Telnet** card in the host (or group) editor has:

- **Enable Telnet**, with a warning that Telnet is unencrypted,
- **Port** — 23 by default.

A host connects over Telnet only when SSH is turned off for it, which is what an import as a Telnet host does; the editor has no switch for that. Turning on **Enable Telnet** for a host that was created in Termwire does not change how it connects.

An imported **username** is sent to the server (as `USER`, see below). An imported **password** is stored encrypted in the vault, but Termwire does not type it for you: enter it at the device's login prompt.

## What is supported

Termwire implements RFC 854 with RFC 1143 "Q method" option negotiation, which cannot get stuck in negotiation loops. Supported options:

| Option            | RFC  | Purpose                             |
| ----------------- | ---- | ----------------------------------- |
| ECHO              | 857  | Server-side echo                    |
| SUPPRESS-GO-AHEAD | 858  | Full-duplex operation               |
| BINARY            | 856  | 8-bit clean transmission            |
| TERMINAL-TYPE     | 1091 | Reports `xterm-256color` by default |
| NAWS              | 1073 | Window size, sent on every resize   |
| NEW-ENVIRON       | 1572 | Sends `USER`                        |

Everything else is refused. Line endings follow the NVT rules: a carriage return you type is sent as `CR LF`.

## Logging

Telnet sessions are recorded to [encrypted session logs](/guide/session-logs) like SSH sessions.

**See also:** [Importing](/guide/importing#csv) · [Serial consoles](/guide/serial) · [Port forwarding](/guide/port-forwarding)
