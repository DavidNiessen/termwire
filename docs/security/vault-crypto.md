---
title: Vault cryptography
description: Envelope encryption with XChaCha20-Poly1305, key slots (password, two-factor, Windows Hello, Touch ID, PIN, passkeys, auto-unlock, recovery codes), associated data, subkeys and the operation log of the Termwire vault.
---

# Vault cryptography

This page describes the `vault` crate. For a user-level introduction see [The vault](/concepts/vault).

## Primitives

| Purpose           | Algorithm                                               |
| ----------------- | ------------------------------------------------------- |
| Record encryption | XChaCha20-Poly1305, random 192-bit nonce per encryption |
| Password KDF      | Argon2id v1.3                                           |
| Subkeys           | HKDF-SHA256 (salt = vault id)                           |
| Randomness        | Operating-system CSPRNG                                 |

Ciphertext blobs have the layout `version (1 byte) ‖ nonce (24) ‖ ciphertext ‖ tag (16)`. All key material lives in zeroizing buffers.

## Key hierarchy

```text
master password ─Argon2id─┐
PIN ─────────────Argon2id─┤
key-store secret ─────────┤
passkey PRF output ───────┼─HKDF─▶ KEK (per slot) ──wraps──▶ vault key (random, 256-bit)
Windows Hello signature ──┤                                       │
Secure Enclave secret ────┘                                       ├──▶ encrypts records and ops
                                                                  └──HKDF──▶ subkeys: session logs,
                                                                             sync segments, exports
```

- The **vault key** (VK) is generated randomly when the vault is created and never stored in the clear.
- It is stored **wrapped** (encrypted) once per **key slot**. Every slot wraps the same VK, so adding, removing or changing an unlock method re-wraps the VK; it never re-encrypts the data.
- Slots live in the vault header on **this device only**. They are not synced: another device of the same vault (paired or restored) has its own header and its own slots.

## Key slots

Each slot has an id, a kind, a label, a creation time, optional Argon2id parameters, public metadata and the wrapped VK:

```text
ikm  = Argon2id(password or PIN, slot salt)       kinds with a password
     ‖ factor                                     kinds with a factor
KEK  = HKDF-SHA256(salt = "termwire/kek/v2", ikm, info = "<vault id>|<slot id>|<kind>")
blob = XChaCha20-Poly1305(KEK, VK,
       aad = "termwire/vk-wrap/v3|<vault id>|<slot id>|<kind>|"
             ‖ hex(SHA-256(json(kdf, meta, label, created at))))
```

The AAD authenticates the slot's kind, KDF parameters, metadata (credential ids, PRF inputs, public keys, challenges), label and creation time, so none of them can be swapped or edited without the unwrap failing. Slots sealed by earlier versions use `termwire/vk-wrap/v2|…` with `hex(SHA-256(json(kdf, meta)))`, which leaves their label and creation time unauthenticated; they keep working, and a changed slot (new password, PIN or key) is sealed with the new AAD. Older versions of Termwire cannot open slots sealed with the new AAD. A PIN slot's failure counter is not authenticated: it is state, not key material.

| Kind               | Password input  | Factor                                                                       | Where it can be set up                |
| ------------------ | --------------- | ---------------------------------------------------------------------------- | ------------------------------------- |
| `password`         | master password | —                                                                            | everywhere                            |
| `password-passkey` | master password | FIDO2 `hmac-secret` / WebAuthn PRF output (two-factor unlock)                | desktop                               |
| `device`           | —               | Windows Hello signature · Secure Enclave-unwrapped secret · OS key-store key | Windows · macOS · Linux, iOS, Android |
| `pin`              | PIN             | 32 random bytes in the OS key store                                          | everywhere                            |
| `passkey`          | —               | FIDO2 `hmac-secret` / WebAuthn PRF output                                    | desktop                               |
| `auto-unlock`      | —               | 32 random bytes in the OS key store, opened without a prompt (opt-in)        | everywhere                            |
| `recovery-code`    | —               | a single-use recovery code (100 random bits)                                 | everywhere                            |

Rules enforced by the core:

- At least one slot that can **stand alone** always remains. A PIN slot deletes itself after too many wrong PINs, and a recovery code when it is used, so they never count. Neither does auto-unlock: alone, the vault would depend on one key-store entry that every program of the user can read, and be lost with it. The same goes for device unlock on Linux, iOS and Android, whose factor is a plain key in the OS key store opened without a prompt of its own (`meta.type = "keyStore"`). You cannot remove the last other method, and a vault cannot be created with only these.
- Slot changes need the unlocked vault (the VK). Removing a slot also deletes its key-store entry and its Windows Hello or Secure Enclave key.
- Every change that adds a way in — setting or changing the master password or the PIN, adding a security key, turning two-factor unlock on with an existing key set or off, turning on device unlock or auto-unlock, letting PIN and device unlock work right after a restart, creating recovery codes — and everything that hands out the VK — exporting a `.termwire` backup, offering the vault to a new device — also needs **fresh proof** that you can open the vault (any of its unlock methods except auto-unlock and device unlock through the system key store, which ask nothing; a recovery code is used up), like deleting the vault. An unlocked vault left alone does not let someone at the keyboard add their own way in. Right after unlocking with a recovery code, the code counts as that proof for the new master password. Removing a method needs no proof.
- Header changes run in one SQLite write transaction that re-reads the stored header, so two handles of the same file (the app and the delete dialog's check, for example) neither lose nor undo each other's changes.
- With two-factor unlock on, the password-only slot is **replaced** by a `password-passkey` slot, so the password alone no longer opens the vault. Several security keys can be added for two-factor unlock (each its own combined slot).

### Header integrity

The AAD binds each slot on its own; the header as a whole is plain JSON. Since this version it carries an integrity record, written with every header change made while the vault is unlocked:

```text
integrity = { slots: [hex(SHA-256(json(slot without its failure counter)))],
              quickPin: hex(SHA-256(json(session PIN))) | null, sessionBound, mac }
mac = HMAC-SHA256(HKDF-SHA256(salt = vault id, VK, info = "termwire/header-mac/v1"),
                  json(vault id, slots, quickPin, sessionBound))
```

On every unlock, and whenever another handle changed the header, Termwire checks it: a slot that is present but not listed (for example an old password slot copied in from a backup), a session PIN other than the listed one and a changed setting are **removed or restored and reported** (a warning after unlocking, details in **Settings → Security**). Listed slots that are missing are normal: a PIN slot removed after 5 wrong PINs and a recovery code used while the vault was locked leave without the vault key.

A record whose MAC does not verify is reported as a whole, and Termwire suggests rotating the vault key, since it can no longer tell which slots are foreign.

What it does not protect against, because nothing in the file is out of reach of someone who can **write** it:

- deleting the integrity record together with the change: a header without one, as written by versions before this check, is sealed on its next unlock without a warning,
- a changed setting during the one unlock before the check runs (it is read while the vault is still locked),

- deleting slots, or resetting a PIN slot's failure counter (with that much access they can usually also copy the file and, unless a TPM holds it, the PIN's device secret, see [PIN](#pin-pin)),
- putting back an **older copy of the whole header**, which carries its own valid integrity record: an old password, a removed security key or a used recovery code then opens the vault again.

### Rotating the vault key

Changing the password or removing a method re-wraps the VK but does not re-encrypt the data, so anyone who ever held the VK (an old slot and its secret, a former paired device, an export and its passphrase) can decrypt this vault's data, also data written later if they get the file or the sync storage. **Settings → Security → Vault key → Rotate vault key** ends that. After checking the master password, Termwire in one SQLite transaction:

1. generates a new random VK and a new vault id,
2. re-encrypts every document and every op under the new VK, with the new vault id in their associated data, and marks all ops as this device's own so they are uploaded again,
3. writes a new header: the master password (fresh salt), auto-unlock (a new key-store key), the session PIN (`P` re-encrypted) and, if there were any, a new set of recovery codes. Device unlock, security keys, two-factor unlock and a stored PIN cannot be re-wrapped without their secrets and are removed, together with their key-store entries, TPM, Windows Hello and Secure Enclave keys,
4. drops this device's sync state for the old id,

then checkpoints SQLite's write-ahead log, so the old ciphertexts do not linger there (`secure_delete` wipes freed pages in the file), and re-encrypts the session logs under the new log subkey (chunk by chunk, same layout).

Afterwards the old VK opens nothing in the file, and an old header put back unwraps only the old VK, which fails to load the data. Because the vault id changes, sync writes to a fresh `vault-<id>/` folder in the storage. The old folder stays until you delete it, and other devices keep the old key and id until they are paired again. Backups made before keep the old key. Open sessions must be closed first, since their logs are written with the current key. With two-factor unlock on, turn it off first: the password alone must open the vault to rotate it.

Removing or replacing a password, security key, device credential or recovery codes sets a flag in the header, and **Settings → Security** then suggests rotating the key. If an unlock method or a copy of the file may be compromised, rotate the key and change the secrets stored in the vault.

### Windows Hello (`device`, Windows)

A per-vault Windows Hello key is created with `KeyCredentialManager` (RSA-2048, in the TPM when one exists). The slot stores the credential name, its public key (`BCRYPT_RSAPUBLIC_BLOB`) and a random 32-byte challenge. The factor is the key's RSASSA-PKCS1-v1_5/SHA-256 signature over `"termwire/vault-unlock/windows-hello/v1|" ‖ challenge`:

- PKCS#1 v1.5 signatures are **deterministic**, so the same challenge always gives the same signature; every signature is verified with Windows CNG against the stored public key before use.
- Producing the signature needs the TPM-held private key **and** a Windows Hello gesture (face, fingerprint or Hello PIN). Nothing that opens the vault is stored in Credential Manager.
- Why a signature rather than decryption: `KeyCredentialManager` (the public, safe WinRT API for Hello) can only sign. NCrypt's Passport key storage provider could decrypt, but only through undocumented UI policies and raw FFI.
- Setting it up shows two Hello prompts (create the key, then sign once to derive the factor).

Threat model: protects against copying the vault file and against other programs reading Credential Manager. Malware running as you can still ask for a Hello signature (Windows then shows the prompt, which you would have to approve) or wait for you to unlock and read memory. If Windows Hello is reset or the TPM is cleared, the key is gone — keep another method.

### Touch ID (`device`, macOS)

A Secure Enclave P-256 key with the access control `privateKeyUsage | userPresence` (Touch ID or the Mac password) wraps 32 random bytes with ECIES (`kSecKeyAlgorithmECIESEncryptionCofactorVariableIVX963SHA256AESGCM`); the slot stores the key reference and the ciphertext. Only the Secure Enclave, after Touch ID or the password, can unwrap it. The key lives in the data protection keychain, so the app must be signed with the `keychain-access-groups` entitlement, and on macOS only an embedded provisioning profile authorizes it. Signed releases built with the `MACOS_PROVISIONING_PROFILE` secret have it; unsigned and development builds do not, and the app hides Touch ID there instead of failing at setup. **This path is compiled and reviewed but has not yet been run on a Mac.**

### Linux, iOS and Android (`device`)

A random 32-byte key in the OS key store: the Secret Service on Linux (GNOME Keyring, KWallet), the iOS Keychain (this device only), or on Android encrypted with an AES-256-GCM key held in the Android Keystore (StrongBox when available). There is no biometric binding on these platforms: the store's own protection (login keyring, device lock) is what guards the key. For that reason such a slot does not count as a method that can stand alone: a vault always keeps a master password or a passkey next to it.

### Session-bound PIN and device unlock

By default, PIN and device unlock (Windows Hello, Touch ID, the key store) are **tied to Termwire's session** on each device (**Settings → Security → Ask for the master password after Termwire starts**, stored per device in the vault header). After Termwire starts, the lock screen offers only the master password, two-factor unlock and security keys; once the vault was opened with one of them (or with auto-unlock or a recovery code), the PIN and device unlock work until Termwire exits. A vault that has none of those methods (its password was removed in favour of Windows Hello or Touch ID) keeps device unlock usable, so it cannot lock you out. This is how password managers such as 1Password, Bitwarden ("require master password on app restart") and KeePassXC (Quick Unlock) treat biometrics and PINs.

In this mode the PIN is a **session PIN**, not a key slot:

```text
P     = Argon2id(PIN, salt)                                  (PIN parameters below)
file  : quickPin = XChaCha20-Poly1305(VK, P,
          aad = "termwire/quick-pin/v1|<vault id>|<pin id>|" ‖ hex(SHA-256(json(kdf, created at))))
memory: KEK  = HKDF-SHA256(salt = 32 random bytes per run, P,
                           info = "termwire/quick-unlock/v1|<vault id>|<pin id>")
        wrap = XChaCha20-Poly1305(KEK, VK, aad = info)
```

- The file holds `P` only encrypted with the vault key, and nothing in the OS key store belongs to the PIN, so a copy of the vault file and of the key store gives nothing to guess the PIN against.
- After every unlock, Termwire decrypts `P` and wraps the vault key under it **in memory**. The PIN opens that wrap. When Termwire exits, the wrap is gone.
- Attempts are counted in memory: after 5 wrong PINs the wrap is dropped, and the PIN works again only after an unlock with another method. The PIN itself stays set up.
- Against malware that reads Termwire's memory while the vault is locked, the wrap can be attacked offline like any PIN (Argon2id slows it down); such malware can usually also wait for the next unlock.
- A PIN stored by an earlier version (the `pin` slot below) is turned into a session PIN the next time it is used, and its key-store secret is deleted. Switching the setting removes the PIN, which is stored differently in the two modes.

Turned off, PIN and device unlock open the vault right after a restart, and the PIN is a stored `pin` slot as described next.

### PIN (`pin`)

This is the PIN when **Ask for the master password after Termwire starts** is off.

The KEK combines `Argon2id(PIN)` with a random 32-byte device secret. PINs have at least 4 characters; digits and letters are allowed. Where the device secret is kept:

- **Windows with a TPM:** sealed by the TPM. Termwire creates a per-user RSA-2048 decryption key in the TPM through the Microsoft Platform Crypto Provider (NCrypt), with the PIN as the key's usage authorization, and stores in the slot only the device secret encrypted to that key (`meta = { type: "tpm", key, wrapped }`). To unlock, the TPM must decrypt it, and it does so only for the right PIN. Every wrong PIN counts against the TPM's dictionary-attack protection, which locks the TPM for a while after too many failures, and nothing on disk or in Credential Manager allows guessing the PIN offline. A wrong PIN is also counted by the vault as below. (Binding the PIN to Windows Hello instead would turn every PIN entry into a Hello prompt.) **This path is compiled and reviewed but has not yet been run on Windows.**
- **Elsewhere, and on Windows without a TPM:** in the OS key store (Keychain, Secret Service, Android Keystore, Credential Manager).

- The **attempt limit is enforced by the app**: the failure counter is raised in the vault file in one write transaction _before_ each attempt (so killing the app mid-attempt does not save a guess, and every handle of the file counts against the same limit), reset on success, and the 5th wrong PIN deletes the slot and its device secret.
- That limit protects against someone at the keyboard. Where the device secret is in the OS key store, someone with full access to your user account can copy the vault file **and** the device secret before trying, and then guess offline. Against that, only Argon2id helps: PINs use 512 MiB and 4 passes on desktop (128 MiB on phones), roughly a second per guess on a fast CPU — a 4-digit PIN falls within hours, a 6-character alphanumeric PIN takes far longer. Use a longer PIN, or no PIN, if that matters to you.

### Passkeys and security keys (`passkey`)

A non-resident ES256 credential is registered under the dedicated relying party id `termwire-vault` (never `ssh:`) with the CTAP2 `hmac-secret` extension. The slot stores the credential id and a random 32-byte PRF input; the factor is `HMAC-SHA-256(CredRandom, SHA-256("WebAuthn PRF" ‖ 0x00 ‖ input))` — the WebAuthn PRF mapping, so the raw HID path and the Windows WebAuthn API give the same output.

- **User verification is always required** (the key's PIN or fingerprint): `hmac-secret` derives a different value with and without UV, so a fixed choice keeps the output stable, and it adds the key's PIN as a factor.
- Several passkeys can be added. At unlock, every registered credential is offered; the key you touch answers for its own.
- Transports: on Windows 11 22H2 and later (WebAuthn API v4, which takes PRF inputs) always through `webauthn.dll`, which also reaches NFC/BLE keys and phones and shows its own PIN dialog; elsewhere CTAP2 over USB HID with the PIN typed in Termwire. Unelevated processes on older Windows builds get a clear error (no PRF in the API, no raw HID access).
- Registration needs two touches: one to create the credential, one to evaluate the PRF.

Threat model: the PRF output never leaves the authenticator without a touch and user verification. Anyone holding the key **and** its PIN can open a copy of the vault file. Losing the key loses this method only.

### Two-factor unlock (`password-passkey`)

`ikm = Argon2id(password) ‖ PRF output`, so neither the password nor the security key alone decrypts the vault — this holds for a stolen copy of the file too. TOTP codes are deliberately not offered: a code from an authenticator app cannot take part in encrypting a file, so it would only be a check the app performs, which an offline attacker simply skips.

### Auto-unlock (`auto-unlock`)

An opt-in, **no-prompt** device slot: 32 random bytes in the OS key store. Anyone who can use your OS account — and on Windows any program running as you, since Credential Manager entries are readable by the user's processes — can open the vault without a password. It is off by default, and turning it off deletes the key-store entry.

Auto-unlock is used when Termwire starts (for the last selected vault), when you switch to a vault, and as a one-click button on the lock screen after an automatic lock (inactivity, sleep, the screen locking). A vault you lock by hand is recorded as such in `vaults.json` (in the app's data folder): auto-unlock then stays off, also across restarts, until the vault is unlocked with another method. That record is a guard against someone at the keyboard; programs running as you can change it, as they can read the key. Auto-unlock never counts as proof before a change.

### Recovery codes (`recovery-code`)

**Settings → Security → Recovery codes** creates a set of eight codes such as `7KQ2-M9XD-…`: 20 Crockford base32 characters, 100 bits from the OS CSPRNG. Each code is its own slot with the code as the factor (`ikm = code`, upper case without dashes); at 100 bits a password hash adds nothing, even against a copied vault file. A new set replaces the old one, and the codes are shown only once.

Unlocking with a code tries it against each recovery slot (an HKDF and an AEAD open each) and **deletes the slot that opened** before the vault is loaded, so a code works once. Termwire then asks for a new master password; if two-factor unlock was on, the new password replaces it (the security key may be lost), and you can turn it on again in Settings. A code opens the vault without the password and without the security key, which is its purpose: keep the codes offline, like the password itself.

### Recovery

Slots are per device, so recovery always goes through something you have elsewhere: the master password, a recovery code, another device of the same vault (pair again), or an encrypted `.termwire` backup. Keep at least one of them.

### Format versions

Format version 2 introduced key slots. Version 1 headers (one password wrap, one device wrap, AAD `termwire/vk-wrap/v1|<method>|<vault id>`) are still read: the password wrap becomes a version 2 password slot (fresh salt) on the first unlock with the password, and the old device wrap — a key in the OS key store opened without a prompt — becomes an **auto-unlock** slot with a new key on its first use. Pairing and encrypted backups keep their own transfer wrap of the VK, unchanged.

## Argon2id parameters

| Use                      | Memory  | Iterations | Parallelism |
| ------------------------ | ------- | ---------- | ----------- |
| Master password, desktop | 256 MiB | 3          | 1           |
| Master password, phones  | 64 MiB  | 3          | 1           |
| PIN, desktop             | 512 MiB | 4          | 1           |
| PIN, phones              | 128 MiB | 4          | 1           |

Parameters and the random 16-byte salt are stored in each slot (and authenticated with it). Before Argon2id runs, parameters read from a file (a slot, a `.termwire` export) are checked against hard bounds (at least 19 MiB and at most 1 GiB of memory, 1–16 iterations, 1–8 lanes), so an attacker who modifies the file cannot downgrade the KDF to make guessing cheap — or upgrade it to exhaust memory and time before the password is even checked.

## Records, ops and associated data

Data is stored as an append-only log of **operations** plus materialized **documents**, both encrypted with the VK. Associated data binds every ciphertext to its place:

```text
ops:        termwire/op/v1|<vault id>|<op id>
documents:  termwire/doc/v1|<vault id>|<record id>
```

A ciphertext copied to another record, another op or another vault fails authentication.

The CRDT is a per-field last-writer-wins document: every leaf path (for example `/config/ssh/port`) is a register ordered by a hybrid logical clock `(wall ms, counter, device)`, and record deletion is a tombstone. Applying the same set of operations in any order yields the same documents. Operations from another device dated more than a day ahead of this device's clock are rejected — sync reports the segment and tries it again later — so a device with a wrong (or hostile) clock cannot win every later conflict.

## Secrets

Passwords, private keys and tokens are separate secret records. They are decrypted only when the core needs them — for example to authenticate a connection — and never cached in memory. Secrets can be marked **local-only** (sync-target and cloud credentials are), in which case they are not replicated to other devices.

## Subkeys

Other components never use the VK directly. They derive domain-separated subkeys with HKDF-SHA256 (`info = "termwire/subkey/v1|<purpose>"` or `"termwire/sync/<purpose>/v1"`, `salt = vault id`):

- **session logs** — see [Session logs](/guide/session-logs),
- **sync segments** and **exports** — see [Sync protocol](/security/sync).

[Device pairing](/security/sync#device-pairing) sends the VK itself to the new device, inside a channel keyed by SPAKE2 over the pairing code (an export carries it wrapped with the passphrase).

Subkeys cannot decrypt vault records.

## What is not encrypted

The vault is an SQLite file (with its `-wal` and `-shm` side files, which hold recent writes until SQLite folds them into the file). On Linux and macOS all of them, and the folder that holds the vaults, are readable only by your user (modes `0600` and `0700`). Its schema, the vault id, the key slots (their kinds, KDF parameters, public metadata such as passkey credential ids, and wrapped keys), the number of records and their record identifiers (an entity kind and a random UUID, such as `host:…`) are visible to someone who has the file. Labels, addresses, usernames, settings and all secrets are encrypted.

## Locking

Locking drops the VK and all decrypted documents from memory, closes sessions, stops port forwards and closes pooled connections. The UI locks after inactivity and, on mobile, when the app goes to the background (both configurable).
