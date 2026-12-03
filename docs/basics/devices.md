---
title: Using several devices
description: How to get your Termwire vault onto a second computer, phone or tablet — by pairing or with a backup — and how to keep your devices in step with a sync target and Sync now.
---

# Using several devices

Termwire has **no account and no cloud**. That keeps your data private, but it changes how a second device works: there is nothing to sign in to. Instead, you **bring your vault over** from a device that already has it, and then — if you like — give your devices a place of your own to keep each other up to date.

In short:

1. **Get the vault onto the new device** — by pairing (easiest) or with a backup file.
2. **Keep them in step** — with a sync target, and **Sync now**.

## Getting the vault onto the new device

### Pair the devices (same Wi-Fi)

Pairing sends your vault straight from one device to the other over your local network. Both must be on the **same Wi-Fi or network**.

**On the device that has your vault:**

1. Open **Settings → Sync & backup → Pair a device**, and confirm it's you (password, fingerprint…).
2. A **QR code** and a **pairing code** such as `K7QM-2XPA` appear. Leave this window open.

**On the new device:**

1. Install Termwire and open it. On the start screen, choose **Pair with another device** (or **Pair this device instead** under the create form).
2. Scan the QR code with the camera, or copy the **pairing text** under it across.
3. Enter the pairing code, a name for the vault and a master password for this device.

Both screens show the progress; when it's done, the new device has a full copy of your vault.

::: warning Don't create a new vault on the second device
It's tempting to just create a vault on the phone and point it at the same sync storage. That doesn't work: **two vaults always stay separate**, even when they sync to the same place. Only copies of the _same_ vault — made by pairing or from a backup — share their changes.
:::

### Not on the same network? Use a backup

On the device that has your vault, **Settings → Sync & backup → Export** saves an encrypted `.termwire` file with a passphrase of its own. Move that file to the new device (a USB stick, a cloud drive, a message to yourself), then choose **Restore from backup** on its start screen.

Pairing doesn't work across networks, through guest Wi-Fi that keeps devices apart, or with a VPN switched on — see [If the devices cannot reach each other](/guide/sync#if-the-devices-cannot-reach-each-other).

## Keeping devices in step

Pairing and backups copy your vault **once**. Something you change afterwards on your laptop does not appear on your phone by itself. For that, your devices need a place to exchange changes: a **sync target**, which is storage you already have.

| Storage                                                           | Good for                          |
| ----------------------------------------------------------------- | --------------------------------- |
| A **synced folder** — iCloud Drive, Dropbox, Syncthing, Nextcloud | the easiest choice if you use one |
| **WebDAV** — Nextcloud, ownCloud, many NAS boxes                  | your own server or NAS            |
| **S3-compatible** — AWS S3, Cloudflare R2, Backblaze B2, MinIO    | cloud storage you already pay for |
| A **Git repository** over SSH — GitHub, GitLab, Gitea             | works everywhere, phones included |

Add one in **Settings → Sync & backup → Add sync target**.

- **Set it up before you pair**, and the new device receives it automatically and keeps syncing through it.
- Otherwise, add the **same** storage on each device.

### Sync now

Changes are exchanged when you press **Sync now** next to the target: Termwire fetches what your other devices changed and sends what this one changed. Press it on each device whenever you want them to catch up — for example after adding hosts on your laptop, before you pick up your phone.

### Why it's safe — and why there are no conflicts

- Everything is **encrypted before it leaves your device**. Your storage provider only sees scrambled files and can't read, change or quietly drop anything without Termwire noticing.
- You can change things on several devices, even offline. When they sync, the changes **merge by themselves**: there are no "which version do you want to keep?" questions.

## Things that stay on each device

Each device keeps its own **unlock methods** (its own master password, fingerprint, PIN) and the passwords of its own sync targets. Changing the master password on your laptop doesn't change it on your phone.

## Learn more

- [Sync, backup & pairing](/guide/sync): every option and how to fix pairing problems
- [Phones & tablets](/guide/mobile): Termwire on iPhone, iPad and Android
- [Sync protocol](/security/sync): what the storage sees, in detail
