---
title: FAQ
description: 'Frequently asked questions about Termwire: cost, accounts, privacy, sync, recovery, security keys, the editor, platforms and contributing.'
---

# Frequently asked questions

## Is Termwire free?

Yes. It is free and open source under the GNU GPL v3.0 or later. There are no paid tiers, no accounts and no feature gates.

## Do I need an account?

No. There is nothing to sign up for. Install the app, create a vault, connect.

## Does Termwire collect any data?

No. There is no telemetry, analytics or crash reporting, and no server operated by the project. The app only connects to the hosts you configure, the sync storage and cloud APIs you set up, GitHub Releases when you click _Check for updates_, Hugging Face if you choose to download the local AI model, and, when you enable language support in the editor, GitHub releases, `releases.hashicorp.com`, `download.jetbrains.com`, `nodejs.org` and `registry.npmjs.org` for the language servers Termwire installs.

## Where is my data stored?

In an encrypted vault file in the app's data directory on each device. If you set up sync, encrypted copies of your changes are stored in the folder, WebDAV server or S3 bucket you chose. See [The vault](/concepts/vault).

## I forgot my master password. Can you reset it?

No, nobody can. The vault is end-to-end encrypted and the project has no copy of your keys. What still works:

- A **recovery code**, if you created them in **Settings → Security → Recovery codes**: on the lock screen choose **Forgot your password or lost your security key? Use a recovery code**. Each code works once; Termwire then asks for a new master password (it also replaces two-factor unlock, in case the security key is what you lost).
- **Another unlock method on this device**: Windows Hello, Touch ID, a security key / passkey, a PIN or auto-unlock. Unlock with it and set a new password in **Settings → Security**. (With two-factor unlock on, the security key alone is not enough; it only works together with the password.)
- **Another device** that has the same vault: unlock it there and [pair this device](/guide/sync#pair-a-new-device) again.
- An **[encrypted backup](/guide/sync#encrypted-backups)**, if you still know its passphrase.

If none of these is available, the data cannot be recovered. Unlock methods are stored per device, so set up a second one on each device you use, and create recovery codes.

## How does sync work without a server?

Your vault is a CRDT: every change is a small encrypted operation, and devices exchange these through storage you own. Because operations merge deterministically, there are no conflicts and no central server is needed. See [Sync, backup & pairing](/guide/sync) and the [sync protocol](/security/sync).

## I installed Termwire on a second device. Where are my hosts?

On the new device, choose **Pair with another device** on the start screen instead of creating a vault, and pair it with a device that has your vault. A newly created vault starts empty and never merges with your other vault, even when both sync to the same storage. See [Using several devices](/basics/devices).

## Does sync run automatically?

Changes are exchanged when you press **Sync now** next to a sync target in **Settings → Sync & backup**: Termwire downloads your other devices' changes and uploads this device's. Press it on each device you want to bring up to date. See [Sync, backup & pairing](/guide/sync).

## Is there a guide for beginners?

Yes. Termwire shows a short tour the first time you unlock a new vault, and you can open it again in **Settings → Guide**. In these docs, [The basics](/basics/) explains Termwire in plain language.

## Do I need sync storage to set up a second device?

No. [Pairing](/guide/sync#pair-a-new-device) copies the vault directly from one device to the other over your local network, end-to-end encrypted and authenticated with a one-time code. Without sync storage this is a one-time copy; to keep both devices up to date afterwards, add the same sync storage on both. Devices on different networks can use sync storage or an [encrypted backup](/guide/sync#encrypted-backups) instead.

## Can my sync provider read my data?

No. It only stores encrypted segment files. It also cannot forge, reorder or roll back your data unnoticed; Termwire detects and reports such tampering.

## Can I use iCloud Drive, Dropbox, Google Drive or OneDrive?

Yes, through the **synced folder** target: choose a folder that the provider's app keeps in sync. Termwire ignores conflict copies those tools sometimes create.

## Is Git sync supported?

Yes. Add a **Git repository over SSH** target (for example `git@github.com:me/vault.git`), choose the key to sign in with (on GitHub a deploy key with write access) and press **Sync now**. Termwire speaks Git over its own SSH connection, so it also works on phones, and it only writes the dedicated `termwire-sync` branch. See [Git over SSH](/guide/sync#git-over-ssh).

## Does it support post-quantum cryptography?

Yes. The hybrid `mlkem768x25519-sha256` key exchange (the OpenSSH 9.9+ default) is preferred by default and falls back automatically for servers that do not support it.

## Can I use my YubiKey?

Yes, in the desktop apps on Windows, macOS and Linux. FIDO2 security keys work as `sk-ssh-ed25519@openssh.com` or `sk-ecdsa-sha2-nistp256@openssh.com` keys (servers need OpenSSH 8.4+). Termwire creates Ed25519 keys, which need YubiKey firmware 5.2.3 or later. Older YubiKeys only support ECDSA: create the key with `ssh-keygen -t ecdsa-sk` and import the file, or import it as a resident key. You can also import resident keys already stored on the YubiKey.

On Windows, Termwire uses the Windows security key dialog, so Windows asks for the touch and PIN itself, and no administrator rights are needed. Importing resident keys from the YubiKey is the exception: it needs Termwire to run as administrator once. See [SSH keys & hardware keys](/guide/keys#windows).

## Does Termwire use my existing `~/.ssh/config` and keys?

It does not read them live, but you can [import](/guide/importing) your config (including `Include` files, `ProxyJump`, forwards and `IdentityFile` keys) and your `known_hosts` in one step. On desktop, if a host has no keys configured, your system SSH agent is used.

## Is the AI feature sending my terminal to the cloud?

No. Local AI is off by default, and when enabled it runs a small model entirely on your device. Nothing you type is sent anywhere, and generated commands are never run automatically. See [Local AI](/guide/local-ai).

## Can Claude Code, Cursor or other AI agents use Termwire?

Yes, on desktop, if you allow it. Turn on **Settings → AI agents** and add Termwire as an MCP server to your tool. Agents can list hosts and read files, and, after you approve each change in the app, run commands, write files and start tunnels. They never see your passwords or keys. Keep in mind that whatever the agent reads from your servers goes to the AI tool's model. See [AI agents (MCP)](/guide/ai-agents).

## Is there a drop-down terminal on a hotkey?

Yes, on Windows, macOS and Linux: the [quick terminal](/guide/quick-terminal) appears over any app when you press a shortcut and hides when you press it again, with its shell still running. It is on by default, on <kbd>Ctrl</kbd>+<kbd>Space</kbd> on Windows, <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>Space</kbd> on Linux and <kbd>⌃</kbd>+<kbd>⇧</kbd>+<kbd>Space</kbd> on macOS; change the shortcut in **Settings → Shortcuts** and turn it off in **Settings → Terminal → Quick terminal**. On Wayland, bind `termwire --toggle-quick` to a key in your desktop's settings.

## Do my terminals keep running when I close Termwire?

Local ones do, on desktop: a build, a server or a coding agent goes on while Termwire is closed, locked or updating, and the tab comes back with the same shell when you start it again. SSH and other connections end with the app. See [Background terminals](/guide/background-terminals). Terminals that do start anew can [resume the program](/guide/resume-programs) that ran in them, such as your editor or agent.

## I closed a tab by mistake. Can I get it back?

Yes: click **Undo** in the message that appears, or press <kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>Shift</kbd>+<kbd>T</kbd> (<kbd>⌘</kbd>+<kbd>⇧</kbd>+<kbd>T</kbd> on macOS) to reopen the last of up to 20 closed tabs and panes, where they were. See [Close and reopen tabs](/guide/terminal#close-and-reopen-tabs).

## Is autocomplete AI-based?

No. Autocomplete is a deterministic engine based on your history, snippets, the commands installed on the machine, paths, values such as git branches and npm scripts, and about 600 built-in command specs. It never uses the AI model. The AI is only used when you ask it for a command; see [The terminal](/guide/terminal#ai-in-the-terminal).

## Can I edit code and use git in Termwire?

Yes. A file you open from the terminal (<kbd>Ctrl</kbd>/<kbd>⌘</kbd>+click its name, or `tw open FILE`) opens in a code editor beside it, on this device or on the server over the same SSH connection. The [project explorer](/guide/files) shows the folder, its git changes, the problems of open files and an outline, and you can stage, commit and switch branches without leaving the tab. On desktop, language servers add completion, go to definition and diagnostics for files on this device; Termwire installs most of them with one click, into its own folder. See [The editor](/guide/editor).

## Which platforms are supported?

Windows 10 and 11 (x64, ARM64), macOS 13+ (Apple silicon and Intel), Linux (x86_64 and aarch64; AppImage, deb, rpm), iOS and iPadOS 16+, and Android 8.0+. See [Installation](/guide/installation).

## Why isn't Termwire in the App Store or Play Store?

Releases are published on GitHub. On iOS you can sideload the IPA or use TestFlight when a beta is offered; on Android you install the APK directly.

## Can I run it without installing anything system-wide?

On Windows, the default installer installs for your user only, without administrator rights. On Linux, the AppImage runs without installation.

## How do I verify a download?

Every release has SHA-256 checksums, Sigstore signatures and GitHub build-provenance attestations. See [Verify your download](/download#verify-your-download).

## Can I use this documentation with an AI assistant?

Yes. The site publishes [`llms.txt`](/llms.txt) and [`llms-full.txt`](/llms-full.txt), and every page is also available as Markdown: append `.md` to its URL (for example `/guide/sftp.md`).

## How can I contribute?

See [Contributing](/development/contributing). Bug reports, translations, documentation and code are all welcome; security issues go through [private reporting](/security/disclosure).
