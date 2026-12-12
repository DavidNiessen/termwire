---
title: Troubleshooting
description: 'Fixes for the problems people run into most: tw or command blocks not working, a second device without your hosts, pairing that cannot connect, host-key warnings, shortcuts that go to the terminal, and more.'
---

# Troubleshooting

The problems people run into most, and what to do about them. Can't find yours? Search these docs with <kbd>/</kbd> or <kbd>Mod</kbd>+<kbd>K</kbd>, see the [FAQ](/faq), or [open an issue](https://github.com/DavidNiessen/termwire/issues).

## `tw` says "command not found", or commands don't turn into blocks

Both need [shell integration](/guide/shell-integration), and it isn't running in this terminal.

- **On a server**, Termwire asks once per host whether to enable it. If you chose **Not for this host**, change the host's **Shell integration** setting to **On** (in the host's SSH settings, or on its group). To try it in the current session only, run **Enable command blocks in this session** from the command palette.
- **The shell isn't supported.** Integration works with bash, zsh, fish and PowerShell. Plain `sh`, `dash` or a router's shell has no blocks and no `tw`; Command Prompt (cmd) gets the working directory but no blocks.
- **You switched shells** (for example ran `sudo -i` or `bash` inside the session). The new shell starts without integration; leave it with `exit`, or run **Enable command blocks in this session** again.
- **A command called `tw` already exists** on that machine: use the long name, `termwire-open`.

## My second device doesn't have my hosts

You probably created a **new vault** on it. A new vault starts empty and never merges with another one, even if both sync to the same storage. Delete it (vault switcher → **Delete this vault…**) and [pair the device](/basics/devices) with one that has your vault, or restore an [encrypted backup](/guide/sync#encrypted-backups).

## Changes from one device don't show up on the other

- Pairing and backups copy the vault **once**. To keep devices in step you need a [sync target](/guide/sync#sync-targets) on both.
- Changes are exchanged when you press **Sync now** in **Settings → Sync & backup**. Press it on the device where you made the change, then on the other one.
- A synced folder (iCloud Drive, Dropbox…) needs its own app to have finished copying the files before the other device can see them.
- If the target shows a problem (a missing segment, a rollback, a tampered file), Termwire stops applying that device's changes on purpose; see [What the storage sees](/guide/sync#what-the-storage-sees).

## Pairing can't reach the other device

- Both devices must be on the **same network**. Guest Wi-Fi and many company networks keep devices apart; a phone on mobile data can't reach a computer at home.
- Turn off **VPNs** on both devices while pairing.
- **Windows** may ask whether Termwire may accept connections: allow it on private networks.
- **iOS** needs permission for the local network: Settings → Privacy & Security → Local Network → Termwire.
- Keep the pairing window open on the first device; the code is valid for 10 minutes, and three wrong codes end the attempt.

Not on the same network at all? Use an [encrypted backup](/guide/sync#encrypted-backups) or a sync target instead.

## "Host key changed!"

The server presents a different fingerprint than the one you trusted. Usually the server was reinstalled or its keys were replaced, but it can also mean someone is intercepting the connection. Ask whoever runs the server for the new fingerprint, compare it, and only then choose **Replace and connect**. See [Known hosts](/guide/known-hosts).

## I forgot my master password

Nobody can reset it, but you may still get in with a recovery code, another unlock method, another device or a backup. The [FAQ](/faq#i-forgot-my-master-password-can-you-reset-it) lists them.

## <kbd>Ctrl</kbd>+<kbd>T</kbd>, <kbd>Ctrl</kbd>+<kbd>W</kbd> or <kbd>Ctrl</kbd>+<kbd>K</kbd> do something in the terminal instead

On Windows and Linux these keys also mean something to shells and programs, so they go to the terminal while it has focus. Add <kbd>Shift</kbd> (<kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>T</kbd>, <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>W</kbd>, <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>P</kbd>) or change them in **Settings → Shortcuts**. See [Keyboard shortcuts](/guide/keyboard-shortcuts).

## A command with `&` isn't pinned

- Background blocks need shell integration, and bash 5.1 or later, zsh, fish or PowerShell with PSReadLine. cmd, WSL, containers and Mosh run `&` as the shell always did.
- Over SSH they need **Autocomplete** on: Termwire reads the shell's request over SFTP.
- Only an `&` that ends a command of the line itself counts: not one in quotes, `$(…)`, a group, a loop or a function. In bash, a line with `!` runs as typed.

See [Background blocks](/guide/background-jobs#where-it-works).

## The vault locks too often

It locks after 15 minutes without use, when the computer sleeps or the screen locks, and on phones when you switch apps. Change any of these in **Settings → Security**.

## Touch ID or Windows Hello isn't offered

- **macOS**: Touch ID needs a signed release; builds you made yourself don't offer it.
- **Windows**: Windows Hello must be set up in Windows first (Settings → Accounts → Sign-in options).
- Device unlock is set up per device: turn it on in **Settings → Security** on each one.
