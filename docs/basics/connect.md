---
title: Connecting to a server
description: Add a server to Termwire and connect to it, check its fingerprint the first time, switch from a password to a key, and open a terminal on your own computer.
---

# Connecting to a server

A **server** is simply another computer you work on from a distance: a web server, a cloud machine, a NAS or a Raspberry Pi. Termwire talks to it with **SSH**, the standard, encrypted way to log in to a computer over the network. In Termwire, a saved server is called a **host**.

## Add a host

1. Open **Hosts** in the sidebar and choose **New host**.
2. Fill in:
   - **Address** — the server's name or IP address, such as `example.com` or `192.168.1.10`;
   - **Port** — leave it at `22` unless you were told otherwise;
   - **Username** — the account on the server;
   - **Password**, if you log in with one. It is stored encrypted in your [vault](/basics/vault).
3. That's it — changes are saved as you type. **Double-click** the host to connect (on a phone, tap it).

Have a lot of servers already set up in another app? **Import** brings them in — see [Importing](/guide/importing).

## Or just type where you want to go

You don't have to save a server first. Type an SSH command into the search field at the top of **Hosts**, or into a new tab (the **+** in the tab bar), and press <kbd>Enter</kbd>:

```text
ssh alice@example.com
```

The new-tab dialog also lists your **recent connections**: press <kbd>Enter</kbd> on an empty search to reconnect to the last one.

## The first time you connect: the fingerprint

Every server has a unique **fingerprint**. The first time you connect, Termwire shows it and asks **Verify host key**:

- **Trust and connect** — remember this server and connect. Choose this when you trust the server (ideally after comparing the fingerprint with the one your server provider or administrator shows you).
- **Connect once** — connect without remembering it.
- **Disconnect** — stop.

If a server you trusted ever shows a **different** fingerprint, Termwire stops with **Host key changed!**. That can mean the server was reinstalled — or that someone is intercepting your connection. Ask whoever runs the server before you continue.

## "Enable shell integration?"

Right after you connect to a host for the first time, Termwire asks whether to **enable shell integration** for it. Choose **Enable**: it is what makes [command blocks, background jobs and the `tw` command](/basics/terminal) work. Nothing is installed on the server; Termwire loads a small script into your session each time you connect. **Show what runs** shows that script. On your own computer it is always on.

## Passwords and keys

A password works, but an **SSH key** is safer and more convenient: a pair of files where the private half stays in your vault and the public half goes on the server. Termwire can do all of it for you:

1. **Keychain → New key → Generate key** (keep the suggested type, Ed25519).
2. **Install on host…** and pick your server. Termwire adds the key to the server for you.
3. Edit the host and choose the key under **Keys**. You can now remove the password.

## A terminal on your own computer

On Windows, macOS and Linux, Termwire is also a terminal for the computer you are using. Press <kbd>Mod</kbd>+<kbd>T</kbd> (or the **+** in the tab bar) for a new local terminal tab.

## Learn more

- [Quick start](/guide/quick-start): the same steps, more briefly
- [Hosts & groups](/guide/hosts-and-groups): groups, tags, and settings for many hosts at once
- [SSH keys & hardware keys](/guide/keys) and [Known hosts](/guide/known-hosts)
