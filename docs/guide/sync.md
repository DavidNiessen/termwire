---
title: Sync, backup & pairing
description: Sync your encrypted vault between devices through a folder, WebDAV, S3 or a Git repository you own, pair new devices with a QR code, and make encrypted backups.
---

# Sync, backup & pairing

Vaultport has no cloud of its own. To use the same vault on several devices, you point it at **storage you already control**. That storage only ever receives encrypted, integrity-protected files.

Open **Settings → Sync & backup**.

## Sync targets

Choose **Add sync target** and a storage type:

| Storage type                                                                               | Settings                                                                                       |
| ------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------- |
| **Synced folder** (iCloud Drive, Dropbox, Syncthing, Nextcloud desktop, a network share …) | The folder. Any folder that another app keeps in sync works                                    |
| **WebDAV** (Nextcloud, ownCloud, many NAS)                                                 | URL, username, password                                                                        |
| **S3-compatible** (AWS S3, MinIO, Cloudflare R2, Backblaze B2 …)                           | Endpoint (empty for AWS), bucket, region, optional prefix, access key ID and secret access key |
| **Git repository over SSH** (GitHub, GitLab, Gitea, any SSH server with Git)               | Repository, key or identity to sign in with, branch — see [Git over SSH](#git-over-ssh)        |

Credentials for the storage are stored as vault secrets that stay on this device. S3 endpoints must use HTTPS.

Press **Sync now** to sync a target. Each sync downloads the changes of your other devices, merges them, and uploads this device's new changes. The list shows when each target last synced and any problem it found.

## Git over SSH

A Git repository works as sync storage on every platform, phones included: Vaultport speaks the Git protocol itself over its own SSH connection, so no `git` program is needed.

1. **Create a repository** for the vault, e.g. a private GitHub repository `me/vault`. It can be empty.
2. **Choose a key.** Create or import one under **Keys** (a key stored in the vault; see below for security keys). Copy its public key and add it to the repository **with write access** — on GitHub: _Settings → Deploy keys → Add deploy key_, tick **Allow write access**. A deploy key only grants access to this one repository, which makes it a good fit. An account-wide key or an [identity](/guide/keys) works too.
3. **Add the target:** storage type **Git repository over SSH**, then
   - **Repository**: the SSH address, `git@github.com:me/vault.git` or `ssh://user@host:2222/srv/vault.git`. HTTPS addresses are not supported.
   - **Sign in with**: the key or identity from step 2. Without one, desktop builds use the system SSH agent.
   - **Branch**: `vaultport-sync` by default. Sync data lives only on this branch; your other branches are never read or written, so the repository can hold other things too.
4. **Sync now.** On the first connection Vaultport shows the server's **host key** like for any new host. Compare the fingerprint with the one your provider publishes (GitHub lists them in its documentation) and trust it. The key is saved in [Known hosts](/guide/known-hosts); if it ever changes, syncing stops with a warning instead of connecting.

Each sync fetches the branch, merges it with this device's copy, and pushes. If another device pushed in the meantime, Vaultport fetches and merges again. The repository's history only ever contains encrypted segment files and commits by "Vaultport".

A local copy of the branch is kept in the app's data folder; removing the target deletes it. Security keys (FIDO2) work on the device they are plugged into; for [pairing](#pair-a-new-device), use a key stored in the vault.

## Conflict-free by design

The vault is a CRDT: every change is an operation with a timestamp from a hybrid logical clock, and every field is resolved last-writer-wins. Two devices that have seen the same operations always end up with identical data, whatever order the operations arrived in. You can edit on your laptop and phone while offline and sync later — there are no merge dialogs and no "conflicted copy" files.

## What the storage sees

Only immutable **segment files**, one series per device, named by vault id, device id and counter. Each segment is encrypted with XChaCha20-Poly1305 under a key derived from your vault key, and chained to the device's previous segment by a SHA-256 hash.

The storage provider therefore cannot read your data, and it cannot forge, reorder or silently drop changes either: Vaultport detects and reports missing segments (gaps), rollbacks to an older state, tampered files and forks, and stops applying that device's changes until the problem is resolved. Details are in the [sync protocol](/security/sync).

Conflict copies made by sync tools and unexpected files are ignored.

## Pair a new device

Pairing transfers the vault to a new phone, tablet or computer without the vault key ever touching a server.

**On the device that has the vault:**

1. **Settings → Sync & backup → Pair a device.**
2. A **QR code** and, separately, an 8-character **pairing code** such as `K7QM-2XPA` appear. They are valid for 10 minutes.

**On the new device:**

1. On the lock screen choose **I already have a vault → Pair with another device**.
2. Scan the QR code with the camera and paste the **pairing text**, or copy the text under the QR code across.
3. Enter the pairing code, a name for the vault on this device and a master password.

The new device receives the vault key and — if you have one — your **first sync target with its credentials**, then joins the sync like any other replica. For a Git target this includes a copy of its key (or identity password) for the first sync, and the server's trusted host keys, so the new device does not have to ask about them.

::: warning Pair in private
Someone who sees _both_ the QR code and the pairing code can obtain your vault key. The QR code alone is useless without the code: guessing it costs one Argon2id evaluation (64 MiB) per attempt over 40 bits of randomness. Do not share screenshots or screen recordings of the pairing screen.
:::

## Encrypted backups

**Export** writes the whole vault to one `.vaultport` file, protected by a passphrase of its own (at least 8 characters). The file is encrypted with Argon2id and XChaCha20-Poly1305, and any modification is detected.

To restore, choose **Restore from backup** on the lock screen (or **Import** in Sync & backup) and pick the file. It becomes a new vault on this device, protected by the backup passphrase, which you can change afterwards. Because the file contains the vault's own operations, a restored vault is the same replica and can keep syncing with your other devices.

Keep at least one backup somewhere safe: without your master password, a backup passphrase or another device, nobody can recover your vault.
