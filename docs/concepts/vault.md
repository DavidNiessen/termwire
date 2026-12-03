---
title: The vault
description: How the encrypted vault stores hosts, keys and secrets, how it is unlocked, when it locks, and how it makes serverless sync possible.
---

# The vault

Everything you configure in Termwire — hosts, groups, identities, keys, passwords, known hosts, snippets, port-forwarding rules, runbooks, cloud integrations and settings — is stored in a **vault**: a single encrypted SQLite file in the app's data directory. It is locked with your master password (or another unlock method), and nobody, including the Termwire developers, can open it without one. You can have several vaults on one device (for example _work_ and _personal_) and switch between them with the vault switcher or on the lock screen.

<kbd>Mod</kbd> means <kbd>⌘</kbd> on Apple devices and <kbd>Ctrl</kbd> elsewhere.

## Common tasks

- **Lock the vault now:** <kbd>Mod</kbd>+<kbd>Shift</kbd>+<kbd>L</kbd>, or **Lock vault** in the vault switcher. See [Locking](#locking).
- **Add a faster way to unlock** (Touch ID, Windows Hello, a PIN, a security key): **Settings → Security**. See [Unlocking](#unlocking).
- **Use the vault on another device:** pair the device or restore a backup — see [Sync, backup & pairing](/guide/sync).
- **Make a backup:** **Settings → Sync & backup → Export**. See [Backups](#backups).
- **Switch to or create another vault:** click the vault card at the top of the sidebar. See [Several vaults](#several-vaults).

## Unlocking

The lock screen shows the methods set up for the selected vault on this device, the most convenient first. Add, remove and change them in **Settings → Security**.

| Method                        | How it works                                                                                                                                                                                                                                                                                                                                                   |
| ----------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Master password               | Derives the key with Argon2id. Works on every device.                                                                                                                                                                                                                                                                                                          |
| Windows Hello                 | Windows: face, fingerprint or Hello PIN. The key comes from a Windows Hello key in the TPM, so nothing in Credential Manager can open the vault.                                                                                                                                                                                                               |
| Touch ID                      | macOS: Touch ID or your Mac password, through a key in the Secure Enclave. Needs a signed release; unsigned and development builds do not offer it.                                                                                                                                                                                                            |
| Unlock with this device       | Linux, iPhone/iPad and Android: a key in the system key store (Secret Service, Keychain "this device only", Android Keystore).                                                                                                                                                                                                                                 |
| PIN                           | A short PIN for this device. By default it works only after you unlocked with the master password or a security key since Termwire started, and only while it runs; after 5 wrong PINs it needs the master password again. With the setting below off, it is combined with a secret in the system key store and works after a restart; 5 wrong PINs remove it. |
| Security key / passkey        | A FIDO2 security key or passkey with `hmac-secret` (PRF). Add several, e.g. a backup key. Desktop only.                                                                                                                                                                                                                                                        |
| Password + security key (2FA) | With two-factor unlock on, the master password works only together with a security key — neither alone opens the vault, not even a copied file.                                                                                                                                                                                                                |
| Auto-unlock on this device    | Off by default. Opens the vault without any prompt at startup. **Anyone who can use your OS account — on Windows any program running as you — can open the vault without a password.**                                                                                                                                                                         |
| Recovery codes                | Eight single-use codes from **Settings → Security**. Each opens the vault once without the password or a security key, for when you forget the one or lose the other; then you set a new master password. Keep them offline.                                                                                                                                   |

**Ask for the master password after Termwire starts** (Settings → Security, on by default) ties the PIN and Windows Hello, Touch ID or _Unlock with this device_ to Termwire's session: after Termwire starts, unlock once with the master password or a security key, and they work until Termwire exits. The PIN is then kept only in memory, so nobody can guess it from a copy of the vault. A vault without a master password or security key keeps device unlock usable after a restart.

At least one method other than the PIN, auto-unlock and recovery codes always remains. On Linux, iPhone/iPad and Android, _Unlock with this device_ does not count either: its key sits in the system key store and opens the vault without a prompt, so a master password or a security key stays next to it. Unlock methods belong to this device's copy of the vault: removing the master password here does not change your other devices. Losing every method on a device is recoverable only with a recovery code, the master password on another device, another paired device, or an encrypted backup — see [Backups](#backups).

Changing the master password or the PIN, adding a security key, turning on device unlock or auto-unlock, changing two-factor unlock, letting PIN and device unlock work right after a restart, creating recovery codes, exporting a backup and pairing a device ask you first to confirm with one of the vault's unlock methods (a recovery code is used up; auto-unlock does not count), as deleting the vault does: someone at an unlocked, unattended computer cannot add their own way in or take the vault key with them. Recovery codes are saved through the system save dialog, which asks before it replaces a file.

Removing a method or changing the master password stops it from opening this vault file from now on, but not an **old copy** of the file: whoever knew the old secret and has such a copy (a backup, a synced copy) can still decrypt it, also later data if they get the new file. **Settings → Security → Vault key → Rotate vault key** re-encrypts everything with a new key, so nothing that held the old one can read the vault any more; Termwire suggests it after you remove a password, security key, device unlock or recovery codes. It keeps the master password, auto-unlock, the PIN and (a new set of) recovery codes, removes device unlock and security keys, and gives the vault a new identity: pair your other devices again afterwards.

Termwire also notices unlock methods and settings that were put into the vault file behind its back, undoes them and warns you after unlocking.

What each method protects against, and how, is in [Vault cryptography](/security/vault-crypto#key-slots).

::: info Android
On Android, the device key is encrypted with an AES-256-GCM key that is generated inside the Android Keystore (StrongBox-backed when the phone has a StrongBox chip) and never leaves it; only the ciphertext is kept in the app's private storage. This support is new and has not yet been verified on a wide range of devices — keep a master password or another unlock method as a fallback.
:::

## Locking

When the vault locks, decrypted data is wiped from memory and open sessions are closed. Termwire locks the vault:

- after a period of inactivity (15 minutes by default, configurable or _never_),
- when the computer wakes from sleep (desktop, on by default; **Settings → Security → Lock when the computer sleeps**) — Termwire notices the suspend as soon as it runs again, before you can use it,
- when the operating system locks the screen (desktop, on by default; **Settings → Security → Lock when the screen locks**): Windows' session lock, macOS' screen lock, and on Linux the screen locker's `LockedHint` in logind (GNOME, KDE and most others set it), checked every few seconds,
- when the app moves to the background (phones and tablets, on by default),
- when you press <kbd>Mod</kbd>+<kbd>Shift</kbd>+<kbd>L</kbd> or choose **Lock vault**.

A vault with auto-unlock opens by itself when Termwire starts and when you switch to it. After an **automatic** lock (inactivity, sleep, the screen locking, the app going to the background) the lock screen offers it as a one-click **Unlock** button: anyone who can use your OS account could open the vault by restarting Termwire anyway, so asking for a password there would add friction without protection. The lock still hides the vault and closes sessions.

A vault you lock **by hand** (<kbd>Mod</kbd>+<kbd>Shift</kbd>+<kbd>L</kbd> or **Lock vault**) stays locked, also across restarts of Termwire, until you unlock it with another method; until then neither the button nor the startup opens it. This is a barrier for someone at your keyboard, not for programs running as you, which can read the auto-unlock key from the system key store.

## Several vaults

Click the vault card at the top of the sidebar to open the **vault switcher**: it lists the vaults on this device, switches between them, and offers **Create vault**, **Restore from backup**, **Pair with another device** and **Lock vault**. Switching locks and closes the current vault first — its sessions, port forwards and connections end, and nothing of it stays in memory or on screen — then shows the other vault's lock screen, or opens it directly if it has auto-unlock and you have not locked it since Termwire started. Termwire remembers the last selected vault and shows it first when it starts.

**Delete this vault…** in the vault switcher (also **Settings → Security → Delete vault**) removes the open vault from this device: its file, its session logs, its local Git sync copies, and its keys in the system key store, Windows Hello and the Secure Enclave. You type the vault's name and confirm with one of its unlock methods (the master password, a security key, Windows Hello, the PIN or a recovery code); Termwire checks it before anything is deleted. Other devices that have the vault keep their copy, and so does your sync storage.

## Backups

Because the vault is end-to-end encrypted, losing every device _and_ the master password means losing the data. Protect yourself with at least one of:

- a second device that holds the same vault — [paired](/guide/sync#pair-a-new-device) or restored from a backup (a vault you create separately on another device does not count: it is a different vault),
- an [encrypted `.termwire` export](/guide/sync#encrypted-backups) kept somewhere safe,
- [recovery codes](#unlocking), for when you forget the master password.

## Encryption at a glance

- A random 256-bit **vault key** encrypts every record with **XChaCha20-Poly1305**. The vault id and the record id are bound into each ciphertext, so records cannot be swapped between entries or vaults.
- The vault key itself is only ever stored **wrapped**, once per **unlock method** (a _key slot_): your **master password** (Argon2id, 256 MiB of memory and 3 passes on desktop, 64 MiB on phones and tablets), **Windows Hello** or **Touch ID**, a **PIN**, **security keys / passkeys**, and optionally **auto-unlock**. Unlock methods are stored on each device separately; they are not synced.
- **Secrets** (passwords, private keys, API tokens) are separate records that are only decrypted when the Rust core needs them, held in memory that is wiped after use, and never sent to the UI.

The details are in [Vault cryptography](/security/vault-crypto).

## Why an operation log?

Internally the vault is not a set of rows that get overwritten. It is an append-only **log of operations** — "set field `/config/ssh/port` of host X to 2222 at time T" — that is materialized into documents. Each field is a _last-writer-wins register_ ordered by a hybrid logical clock, and deletions are tombstones.

This is a [CRDT](https://crdt.tech/): any two devices that have seen the same set of operations hold exactly the same data, no matter in which order the operations arrived. That property is what lets Termwire sync through plain, untrusted storage — a folder, WebDAV, an S3 bucket or a Git repository — without a server to resolve conflicts. See [Sync, backup & pairing](/guide/sync) and the [sync protocol](/security/sync).
