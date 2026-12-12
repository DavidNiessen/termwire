---
title: Introduction
description: 'What Termwire is (an SSH client, terminal and code editor), what it does, and the principles behind it: serverless, private and open source.'
---

# Introduction

**Termwire** is a free, open-source **SSH client, terminal and code editor**. It connects over SSH, SFTP, Mosh, Telnet and serial consoles, and the files you work on open in an editor beside the terminal, on this device or on the server. It runs on Windows, macOS, Linux, iOS, iPadOS and Android from one code base: a Rust core for everything security-relevant and a React UI, packaged with [Tauri 2](https://v2.tauri.app/).

::: tip New to terminals or SSH?
Start with [The basics](/basics/): the same ideas in plain language, without jargon, and the handy features that are easy to miss.
:::

It is built around three promises:

- **Serverless.** There is no account, no backend and no cloud operated by this project. Every feature works without a server of ours.
- **Private.** Hosts, keys, passwords, snippets and settings live in a local vault encrypted with XChaCha20-Poly1305. There is no telemetry. Data only leaves your device when you connect to a server, call a provider API you configured, or sync to storage you own.
- **Open.** The whole application is licensed GPL-3.0-or-later, and releases are signed and attested so you can check that a download was built from this repository.

## What you can do with it

| Area            | Highlights                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Connections     | SSH with jump hosts, HTTP CONNECT and SOCKS5 proxies, agent forwarding, environment variables and [detected ports](/guide/port-forwarding#ports-detected-in-a-terminal) forwarded in one click; Mosh; Telnet; serial consoles; a local terminal on desktop; shells, logs and files of [Docker, Podman and Kubernetes containers](/guide/containers) on this device or a host                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| Terminal        | A full [terminal](/guide/terminal) for SSH and local shells: tabs with Ctrl/⌘+T and W, [autocomplete](/guide/autocomplete) from the commands installed on the machine, inline suggestions, syntax highlighting, [command blocks](/guide/command-blocks), [background jobs](/guide/background-jobs) pinned with a stop button, your [history at the prompt](/guide/prompt-and-history), [program status](/guide/program-status) of coding agents and builds on their tabs, undo and reopen for closed tabs, [background terminals](/guide/background-terminals) that keep running when you quit, [resumed programs](/guide/resume-programs), a [quick terminal](/guide/quick-terminal) on a hotkey, and rebindable shortcuts with [key sequences](/guide/keyboard-shortcuts#key-sequences-and-the-leader-key) |
| Editor          | A [code editor](/guide/editor) (Monaco) that opens beside the terminal, for local and remote files. Type [`tw FILE`](/guide/opening-files) to open one: language servers installed with one click, git (changes in the gutter, inline blame, staging, commits, branches, pull, push and clone), Markdown with live preview, and viewers for images, video, audio, PDF, tables, archives and binary files                                                                                                                                                                                                                                                                                                                                                                                                     |
| Files           | A [project explorer](/guide/files) beside the terminal that follows its folder, with search and replace, source control, problems and an outline; [file explorer](/guide/sftp) tabs for this device and your hosts (over SFTP), with drag and drop, resumable transfers and edit-and-upload                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| Security        | Strict host-key verification, `@cert-authority` and `@revoked` support, post-quantum `mlkem768x25519-sha256` key exchange, FIDO2 and biometric hardware keys                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| Productivity    | Groups with inherited settings, tags and favorites, split panes with broadcast input, snippets with variables, runbooks with checks and confirmations, deterministic autocomplete, a command palette                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| Your data       | Importers for OpenSSH, PuTTY, MobaXterm, SecureCRT and CSV; read-only cloud inventory for AWS, DigitalOcean and Azure; encrypted session logs; encrypted backups                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| Sync            | End-to-end encrypted, conflict-free sync through a synced folder, WebDAV or S3-compatible storage, plus QR-code device pairing                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| Optional extras | Local AI that turns plain language into a shell command or a change to your code, running entirely on your device; and an MCP server that lets AI agents such as Claude Code work with your hosts under your approval. Both are off by default. Scripts can drive terminals and open links with [`tw`](/guide/scripting-terminals) under the same approvals                                                                                                                                                                                                                                                                                                                                                                                                                                                  |

## How it fits together

```text
┌───────────────────────── your device ──────────────────────────┐
│  React UI (webview)  ── typed IPC, opaque ids ──▶  Rust core   │
│  strict CSP · isolation             vault · ssh · sftp · sync  │
└────────────────────────────────────────────────────────────────┘
         │ SSH · Mosh · Telnet · serial      │ ciphertext only
         ▼                                   ▼
    your servers          storage you own (folder, WebDAV, S3)
```

Secrets never cross into the web UI: it handles opaque identifiers and asks the core to act on them. See the [architecture overview](/architecture) and the [security model](/security/) for the details.

## A native feel on every platform

Termwire draws its own title bar with tabs, but follows the conventions of each system: macOS keeps its traffic-light buttons, Windows gets Fluent-style caption buttons, and Linux honours your GNOME `button-layout` setting (order and side). On phones and tablets the layout switches to a touch-first design with a terminal key bar. See [Phones & tablets](/guide/mobile).

## Next steps

1. [Install Termwire](/guide/installation) for your platform.
2. Follow the [quick start](/guide/quick-start) to create your vault and connect to your first server, or read [The basics](/basics/) first if terminals are new to you.
3. Using several devices? [Pair them](/basics/devices) instead of creating a vault on each.
4. Open a file from the terminal with [`tw`](/guide/opening-files), and see what the [project explorer](/guide/files) shows.
5. Learn how the [vault](/concepts/vault) and [groups & inheritance](/concepts/groups-and-inheritance) work.

Stuck? See [Troubleshooting](/guide/troubleshooting) and the [FAQ](/faq).
