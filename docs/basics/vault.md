---
title: Your vault
description: What the vault is, how you open and lock it, why nobody can reset a forgotten master password, and how to make sure you never lose access.
---

# Your vault

Everything you save in Termwire — your servers, passwords, keys, saved commands and settings — is kept in your **vault**. Think of it as a locked safe that lives on this device.

- It is **encrypted**: without your master password (or another way to unlock it), the file is unreadable.
- It is **on your device**, not in a cloud. Termwire has no servers, and nobody else has a copy.
- It is **yours**: there is no account, no sign-up and no tracking.

## Creating your vault

The first time you start Termwire it asks you to **Create your vault**:

1. Give it a name, such as `personal` or `work`.
2. Choose a **master password**. A long sentence that you can remember is better than a short, complicated word.
3. If your device offers it, turn on **Unlock with Windows Hello**, **Touch ID** or **this device**, so you can open the vault with your face, fingerprint or device PIN instead of typing the password.

::: warning Already using Termwire on another device?
Don't create a new vault — choose **Pair this device instead**. A new vault starts empty and never merges with the one you already have. See [Using several devices](/basics/devices).
:::

## Opening and locking

When you start Termwire, it shows the lock screen. Unlock with your password, fingerprint, face or whichever method you set up.

The vault **locks itself** after 15 minutes without use, when your computer goes to sleep and when you lock your screen. Locking closes open connections and wipes your data from memory, so someone who sits down at your computer later can't get in. Lock it yourself at any time with <kbd>Mod</kbd>+<kbd>Shift</kbd>+<kbd>L</kbd>, or **Lock vault** at the bottom of the sidebar. Change the timeout in **Settings → Security**.

## Never lose access

::: danger Nobody can reset your master password
Not the Termwire developers, not anyone. That is what keeps your data private — but it also means a forgotten password can't be "recovered" by email.
:::

Do at least one of these, today:

- **Add a second way to unlock** in **Settings → Security**: Windows Hello / Touch ID, a security key, or a PIN.
- **Create recovery codes** in **Settings → Security → Recovery codes**, and keep them somewhere safe and offline (printed, or in another password manager). Each code opens the vault once.
- **Keep an encrypted backup**: **Settings → Sync & backup → Export** saves the whole vault in one file protected by a passphrase of its own.
- **Pair a second device.** If you forget the password on one device, you can unlock on the other and pair again.

## Several vaults

You can keep more than one vault — for example one for work and one for home. Click the vault card at the top of the sidebar to switch between them or create another. Vaults are completely separate: nothing in one is visible from the other.

## Learn more

- [The vault](/concepts/vault): every unlock method, locking rules, deleting a vault
- [Vault cryptography](/security/vault-crypto): how the encryption works
