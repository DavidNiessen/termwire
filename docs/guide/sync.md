---
title: Sync, backup & pairing
description: Get your vault onto a new device by pairing or restoring a backup, keep devices in sync through a folder, WebDAV, S3 or a Git repository you own, and make encrypted backups.
---

# Sync, backup & pairing

Termwire has **no account and no cloud of its own**. Your hosts, keys and passwords live in an encrypted [vault](/concepts/vault) on your device. To use the same vault on a second device, you copy it there yourself, and to keep the devices up to date afterwards you give them **storage you already control** to exchange changes through. That storage only ever receives encrypted, integrity-protected files.

Everything on this page is in **Settings → Sync & backup**.

## Before you start: four things to know

1. **A new device first needs your vault.** Because there is no account, signing in somewhere does not bring your data along. There are exactly two ways to get an existing vault onto a new device:
   - **pair** it with a device that has the vault (both on the same network), or
   - **restore an encrypted backup** (a `.termwire` file) on it.

   On the new device, choose **I already have a vault** on the lock screen, then **Pair with another device** or **Restore from backup**.

2. **Do not create a new vault on the second device.** A new vault is a different vault, even if you give it the same name and point it at the same sync storage: sync storage keeps each vault's files apart (by the vault's id), so the two vaults never see each other's data and **never merge**. The lock screen warns about this too.

3. **Pairing is a one-time copy — unless the first device has a sync target.** If the device you pair from has a [sync target](#sync-targets), the new device gets that target with its credentials and can sync through it from then on. Without one, the new device gets a copy of the vault as it is now, and later changes stay on the device where you make them.

4. **Syncing happens when you press Sync now.** Termwire does not sync in the background or on a timer. On each device, press **Sync now** (the ↻ button next to a sync target) to send this device's changes and receive the others'. Do it after making changes on one device and before using another.

## Which should I use?

| You want to…                                                     | Use                                                                  | Needs                                                        |
| ---------------------------------------------------------------- | -------------------------------------------------------------------- | ------------------------------------------------------------ |
| Set up a phone or computer that is next to you                   | [Pairing](#pair-a-new-device)                                        | Both devices on the same Wi-Fi or LAN                        |
| Keep two or more devices up to date over time                    | A [sync target](#sync-targets), plus **Sync now** on each            | A synced folder, WebDAV, S3 or a Git repository you own      |
| Set up a device somewhere else (another network, another office) | Add a sync target on both, or [restore a backup](#encrypted-backups) | The sync storage, or the `.termwire` file and its passphrase |
| Be able to recover if you lose your devices                      | An [encrypted backup](#encrypted-backups) kept somewhere safe        | A passphrase you will remember                               |

Pairing and a sync target work well together: add the sync target first, then pair. The new device inherits the target and both can sync through it.

## Pair a new device

Pairing copies the vault to a new phone, tablet or computer **directly over your local network** — no sync storage, account or server is involved. Both devices must be on the same network (the same Wi-Fi or LAN).

**On the device that has the vault:**

1. **Settings → Sync & backup → Pair a device.** Confirm with one of the vault's unlock methods first: the new device receives the vault key.
2. A **QR code** and, separately, an 8-character **pairing code** such as `K7QM-2XPA` appear, with "Waiting for the other device…". They are valid for 10 minutes. Keep the window open: the device only accepts a connection while it is shown. The window also says whether the new device will get your sync storage or receive a one-time copy.

**On the new device:**

1. On the lock screen choose **I already have a vault → Pair with another device**. (On a device that already has a vault, **Pair with another device** is also in the vault switcher.)
2. Scan the QR code with the camera and paste the **pairing text**, or copy the text under the QR code across.
3. Enter the pairing code, a name for the vault on this device and a master password.

The new device connects to the other one, both check the code, and the vault is transferred — both screens show the progress. The new device becomes a full copy (a _replica_) of the same vault with its own master password.

### After pairing

- **With a sync target** on the device you paired from, the new device also gets the **first sync target with its credentials** and keeps syncing through it whenever you press **Sync now**. For a Git target this includes a copy of its key (or identity password) for the first sync, and the server's trusted host keys, so the new device does not have to ask about them.
- **Without a sync target** the transfer is a **one-time copy**: changes made afterwards stay on the device where they were made until you add the same sync storage on both devices (they then merge automatically, because both hold the same vault) or pair again.

Data that is marked to stay on its device — for example the credentials of each device's own sync targets — is never transferred, except the sync target credentials described above.

### If the devices cannot reach each other

- Both devices must be on the **same network**. Guest Wi-Fi and some company networks isolate devices from each other ("client isolation"); a phone on mobile data cannot reach a computer at home.
- **Windows** may ask whether Termwire may accept connections the first time you pair: allow it on **private networks**. The firewall rule only matters while the pairing window is open — Termwire does not listen at any other time.
- **iOS** asks for permission to find devices on the local network; allow it (Settings → Privacy & Security → Local Network → Termwire).
- A VPN on either device can route the connection elsewhere; turn it off while pairing.

Copying the pairing text to a device on **another network** does not work. To set up a device elsewhere, add a [sync target](#sync-targets) on the device that has the vault and pair later on the same network, or move an [encrypted backup](#encrypted-backups) across and restore it there.

::: warning Pair in private
Someone who sees _both_ the QR code and the pairing code, and is on the same network, could pair instead of your device. The QR code alone is useless: it contains no key, and every guess of the code needs a connection to your device, which stops after three wrong codes. Do not share screenshots or screen recordings of the pairing screen. See [device pairing](/security/sync#device-pairing) for the protocol.
:::

## Sync targets

A sync target is storage that your devices use to exchange changes. Choose **Add sync target** and a storage type:

| Storage type                                                                               | Settings                                                                                       |
| ------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------- |
| **Synced folder** (iCloud Drive, Dropbox, Syncthing, Nextcloud desktop, a network share …) | The folder. Any folder that another app keeps in sync works                                    |
| **WebDAV** (Nextcloud, ownCloud, many NAS)                                                 | URL, username, password                                                                        |
| **S3-compatible** (AWS S3, MinIO, Cloudflare R2, Backblaze B2 …)                           | Endpoint (empty for AWS), bucket, region, optional prefix, access key ID and secret access key |
| **Git repository over SSH** (GitHub, GitLab, Gitea, any SSH server with Git)               | Repository, key or identity to sign in with, branch — see [Git over SSH](#git-over-ssh)        |

Credentials for the storage are stored as vault secrets that stay on this device. WebDAV URLs and S3 endpoints must use HTTPS.

### Sync now

Press **Sync now** (↻) next to a target to sync with it. Each sync downloads the changes of your other devices, merges them, and uploads this device's new changes; a message says how many changes were sent and received. The list shows when each target last synced (or "Never synced") and any problem it found.

Nothing syncs on its own: there is no background or scheduled sync. Press **Sync now** on a device after you change something there, and on the other device before you use it.

To stop using a target, delete it from the list. Data already uploaded to the storage is left there; for a Git target, the local copy of the branch is deleted.

### Using the same storage on several devices

Add the same storage (the same folder, bucket and prefix, or repository and branch) as a target on every device **that holds the same vault** — a device you paired or restored from a backup. A device with a newly created vault cannot join this way: see [Before you start](#before-you-start-four-things-to-know).

## Git over SSH

A Git repository works as sync storage on every platform, phones included: Termwire speaks the Git protocol itself over its own SSH connection, so no `git` program is needed.

1. **Create a repository** for the vault, e.g. a private GitHub repository `me/vault`. It can be empty.
2. **Choose a key.** Create or import one under **Keys** (a key stored in the vault; see below for security keys). Copy its public key and add it to the repository **with write access** — on GitHub: _Settings → Deploy keys → Add deploy key_, tick **Allow write access**. A deploy key only grants access to this one repository, which makes it a good fit. An account-wide key or an [identity](/concepts/identities-and-keychain) works too.
3. **Add the target:** storage type **Git repository over SSH**, then
   - **Repository**: the SSH address, `git@github.com:me/vault.git` or `ssh://user@host:2222/srv/vault.git`. HTTPS addresses are not supported.
   - **Sign in with**: the key or identity from step 2. Without one, desktop builds use the system SSH agent.
   - **Branch**: `termwire-sync` by default. Sync data lives only on this branch; your other branches are never read or written, so the repository can hold other things too.
4. **Sync now.** On the first connection Termwire shows the server's **host key** like for any new host. Compare the fingerprint with the one your provider publishes (GitHub lists them in its documentation) and trust it. The key is saved in [Known hosts](/guide/known-hosts); if it ever changes, syncing stops with a warning instead of connecting.

Each sync fetches the branch, merges it with this device's copy, and pushes. If another device pushed in the meantime, Termwire fetches and merges again. The repository's history only ever contains encrypted segment files and commits by "Termwire".

A local copy of the branch is kept in the app's data folder; removing the target deletes it. Security keys (FIDO2) work on the device they are plugged into; for [pairing](#pair-a-new-device), use a key stored in the vault.

## Encrypted backups

**Export** (under **Encrypted backup**) writes the whole vault to one `.termwire` file, protected by a passphrase of its own (at least 8 characters). Termwire asks you to confirm with one of the vault's unlock methods first, since the file opens the vault with that passphrase. The file is encrypted with Argon2id and XChaCha20-Poly1305, and any modification is detected.

To restore, choose **Restore from backup** on the lock screen (under **I already have a vault**), in the vault switcher or under **Settings → Sync & backup**, then pick the file. From the vault switcher or Settings, Termwire first asks about unsaved files and locks the open vault. The file becomes a new, separate vault on this device, protected by the backup passphrase, which you can change afterwards. Nothing is merged into the vault that was open; it stays as it was. Because the file contains the vault's own operations, a restored vault is the same vault (a replica) and can keep syncing with your other devices: add your sync target on it and press **Sync now**.

Keep at least one backup somewhere safe: without your master password, a backup passphrase or another device, nobody can recover your vault.

## How sync works

### Conflict-free by design

The vault is a CRDT: every change is an operation with a timestamp from a hybrid logical clock, and every field is resolved last-writer-wins. Two devices that have seen the same operations always end up with identical data, whatever order the operations arrived in. You can edit on your laptop and phone while offline and sync later — there are no merge dialogs and no "conflicted copy" files.

### What the storage sees

Only immutable **segment files**, one series per device, named by vault id, device id and counter, in a folder per vault (`vault-<vault id>/segments/`). This is why two different vaults in the same storage stay separate. Each segment is encrypted with XChaCha20-Poly1305 under a key derived from your vault key, and chained to the device's previous segment by a SHA-256 hash.

The storage provider therefore cannot read your data, and it cannot forge, reorder or silently drop changes either: Termwire detects and reports missing segments (gaps), rollbacks to an older state, tampered files and forks, and stops applying that device's changes until the problem is resolved. Details are in the [sync protocol](/security/sync).

Conflict copies made by sync tools and unexpected files are ignored.

**See also:** [The vault](/concepts/vault) · [Sync protocol](/security/sync) · [Devices, in plain words](/basics/devices)
