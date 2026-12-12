---
title: App isolation
description: 'How the Tauri shell isolates the web UI from secrets: typed IPC with opaque ids, the isolation pattern, a strict content security policy and least-privilege capabilities.'
---

# App isolation

Termwire's UI is a web application (React) running in the system webview through [Tauri 2](https://v2.tauri.app/). Web UIs pull in many dependencies, so the design assumes a UI dependency _could_ be compromised and limits what it could do.

## Secrets stay in the core

The most important rule: **secrets never cross the IPC boundary**. The UI works with opaque identifiers ("connect host `0190…`", "use key `0191…`") and the Rust core resolves them, decrypts what it needs, and wipes it after use. Passwords you type into a prompt are handed to the core and not kept by the UI. Even a fully compromised UI cannot read your private keys or saved passwords out of the vault through IPC, because no command returns them.

Files that hold secrets are handled the same way. When you import a key file, the core opens the native file dialog, reads and parses the file and stores the key in the vault; the UI only learns the file name and whether the key is encrypted. A vault export is written to a destination you choose in a native save dialog opened by the core, so the UI cannot direct it elsewhere. Text you type or paste yourself (a password prompt, a pasted private key) necessarily passes through the UI once on its way to the core.

All IPC commands are typed: TypeScript bindings are generated from the Rust command signatures, so the UI and core agree on every payload.

## Isolation pattern

The app uses Tauri's [isolation pattern](https://v2.tauri.app/concept/inter-process-communication/isolation/). Every IPC message from the UI first passes through a sandboxed iframe that runs a small hook before the message is encrypted and handed to the core. The hook rejects:

- payloads that are not objects,
- command names that do not match `^(plugin:[a-z0-9-]+\|)?[a-z0-9_]+$`,
- JSON payloads larger than 8 MiB.

## Content Security Policy

The production webview runs with a strict CSP:

```text
default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline';
img-src 'self' data: blob: asset: http://asset.localhost; font-src 'self' data:;
connect-src ipc: http://ipc.localhost; object-src 'none'; base-uri 'none';
form-action 'none'; frame-ancestors 'none'; worker-src 'self' blob:
```

Notably, `connect-src` only allows IPC: **the UI cannot talk to the internet at all**. Every network connection (SSH, sync, cloud APIs, the model and language server downloads) is made by the Rust core. Scripts can only come from the app bundle; there is no remote code.

`freezePrototype` is enabled, which freezes JavaScript built-in prototypes against prototype-pollution attacks.

## Least-privilege capabilities

The main window is granted only the Tauri permissions it needs: window controls (minimize, maximize, close, drag, fullscreen), OS information, opening URLs, open/save/message dialogs, clipboard text read and write, and restarting the app after an update. Desktop builds additionally get the updater and window-state permissions. The UI has no direct file-system or process access of its own: everything goes through the core's typed commands.

The quick terminal's window (desktop) gets less: events, opening URLs and clipboard text. Its global shortcut is registered by the core alone; no window is granted the global-shortcut plugin's permissions, so the UI cannot register or listen for system-wide keys. It only saves a validated shortcut through a typed command, and the core checks it again before registering it. It gets no window permissions either: to move or resize it, the window only says that a drag started, that the pointer moved and that it was released; the core reads the pointer itself and places the window, always wholly on a screen.

## What a compromised UI can still do

Some features exist precisely to act on your behalf on this device, and the UI drives them. A compromised UI can therefore **act as you** through them:

- **run local commands**, by opening a local terminal (desktop) and typing into it, or by attaching to one of the open vault's [background terminals](/guide/terminal#background-terminals) (or ending one),
- **use the local file browser**: list, read, write, rename and delete your local files with your permissions,
- **open URLs** in your browser and use the clipboard,
- start connections and transfers to hosts saved in your vault, and type into those sessions.

What it still cannot do is read **vault secrets, private keys or saved passwords**: they never cross IPC, so a compromised UI cannot copy them off the device through Termwire. It cannot get them sent elsewhere by editing hosts either:

- A host, group or identity can only use a password typed for it in this session, or one already used as a password. Private keys, passphrases and cloud or sync credentials are never sent as a password.
- This device remembers which saved password went to which server (address and port). Before a saved password goes to a server it was not sent to before (a changed address, or another host using the same identity or password), Termwire asks in a **native dialog** that the UI cannot answer. Passwords typed for a host go to that host without asking. The first time the list is needed, every pairing in use then is taken as approved.
- The settings documents that hold sync targets, sync state and this list belong to the core; the UI cannot read or write them.

(Through a local shell it could, of course, run any program you could run, so treat a compromised UI like a compromised application running as your user.)

## Other safeguards

- **Links** printed in the terminal open only after confirmation.
- **OSC 52** clipboard writes from remote programs are _Ask_ by default.
- The **local terminal** is only available on desktop and runs your own shell.
- On macOS, the app is built with the **hardened runtime**.
