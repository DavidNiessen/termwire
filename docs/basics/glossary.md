---
title: Glossary
description: 'Plain-language explanations of the words you meet in Termwire and its docs: terminal, shell, prompt, SSH, host, key, fingerprint, vault, sync target, pairing and more.'
---

# Glossary

The words you'll meet in Termwire, explained without jargon.

- **Terminal**: A window where you type commands and see what they print. Termwire is a terminal app.
- **Shell**: The program inside the terminal that reads your commands and runs them, for example _bash_, _zsh_, _fish_ or _PowerShell_. You usually don't choose it; the computer has one set up.
- **Prompt**: The line where the shell waits for your next command, often ending in `$`, `%` or `>`.
- **Command**: A line you type and run with <kbd>Enter</kbd>, such as `ls` (list files) or `cd photos` (go into the photos folder).
- **Block**: In Termwire, one command together with what it printed. See [command blocks](/guide/command-blocks).
- **Background block**: A command started with `&` at the end. Termwire runs it in a hidden shell of its own and pins it with its output and a stop button while you type other commands. See [Background blocks](/guide/background-jobs).
- **Server**: A computer you work on from a distance, over the network.
- **Host**: A server saved in Termwire, with its address, user name and how to log in. See [Hosts & groups](/guide/hosts-and-groups).
- **SSH**: _Secure Shell_, the standard, encrypted way to log in to another computer and run commands there.
- **SFTP**: File transfer over an SSH connection. Termwire uses it for its file explorer and to open files on servers.
- **Port**: A number that says which service on a server you want to reach. SSH normally uses port `22`.
- **SSH key**: A safer alternative to a password: a pair of files. The private half stays in your vault; the public half is put on the server. See [SSH keys](/guide/keys).
- **Fingerprint (host key)**: A server's unique identity. Termwire remembers it the first time you connect and warns you if it ever changes. See [Known hosts](/guide/known-hosts).
- **Vault**: The encrypted safe on your device where Termwire keeps your hosts, passwords, keys and settings. See [Your vault](/basics/vault).
- **Master password**: The password that opens your vault. Nobody can reset it for you.
- **Unlock method**: A way to open the vault: the master password, Windows Hello, Touch ID, a PIN, a security key or a recovery code.
- **Pairing**: Copying your vault directly from one device to another on the same network, with a QR code and a pairing code. See [Using several devices](/basics/devices).
- **Sync target**: Storage you own (a synced folder, WebDAV, S3 or a Git repository) through which your devices exchange their changes, encrypted.
- **Backup**: A single encrypted `.termwire` file containing your whole vault, protected by its own passphrase.
- **Snippet**: A saved command you can run again, optionally with blanks to fill in. See [Snippets](/guide/snippets).
- **Shell integration**: A small script Termwire loads into the shell so it knows where each command starts and ends. It powers blocks, background blocks and the `tw` command. See [Shell integration](/guide/shell-integration).
- **`tw`**: Termwire's command for opening files in its editor from the terminal: `tw notes.txt`. See [Opening files](/guide/opening-files).
- **Command palette**: The search box that opens with <kbd>Mod</kbd>+<kbd>K</kbd> and finds hosts, tabs, snippets and actions.
- **Pane**: One part of a tab that is split into several terminals, editors or file explorers. See [Split panes](/guide/workspaces).
