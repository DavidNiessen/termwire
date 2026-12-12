---
title: Security overview & threat model
description: 'The security architecture of Termwire: what it protects, against whom, and the design decisions behind the vault, sync, SSH engine and app shell.'
---

# Security overview & threat model

Termwire handles private keys, passwords and access to production infrastructure. This section summarizes how it protects them. The design principles:

1. **No servers.** There is no backend, no account system and no telemetry. Nothing can be breached on our side because there is nothing on our side.
2. **Secrets never leave the Rust core.** The web UI only handles opaque identifiers; private keys and passwords are decrypted inside the core, used, and wiped.
3. **Untrusted by default.** Servers, sync storage, cloud APIs, import files and model output are all treated as potentially hostile input.
4. **Secure defaults.** Strict host-key verification, post-quantum key exchange preferred, modern algorithms only unless you opt in, no input recording.

## Assets

| Asset                               | Where it lives                                                                   |
| ----------------------------------- | -------------------------------------------------------------------------------- |
| Private keys, passwords, API tokens | Vault secrets (encrypted), hardware tokens, Secure Enclave / Windows Hello / TPM |
| Hosts, groups, snippets, settings   | Vault records (encrypted)                                                        |
| Trusted host keys                   | Vault records (encrypted)                                                        |
| Session output                      | Encrypted session logs on the recording device                                   |

## Threats considered

| Adversary                                              | Mitigation                                                                                                                                                                                                  |
| ------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Someone with a copy of your vault file or backup       | XChaCha20-Poly1305 encryption, Argon2id (256 MiB desktop / 64 MiB mobile) against offline guessing; optional two-factor unlock (password + security key); see [key slots](/security/vault-crypto#key-slots) |
| Other programs or people using your OS account         | Windows Hello / Touch ID unlock bound to TPM / Secure Enclave keys; PIN attempts limited by the app; auto-unlock is opt-in and documented as unprotected; see [key slots](/security/vault-crypto#key-slots) |
| Your sync storage provider or anyone with access to it | Ciphertext only; per-device hash chains detect forged, reordered, rolled-back or dropped data; see [Sync protocol](/security/sync)                                                                          |
| A network attacker (man-in-the-middle)                 | Host-key verification on every hop, `@revoked` and CA support, strict KEX (Terrapin mitigation); see [Host-key policy](/security/host-keys)                                                                 |
| A future quantum adversary recording traffic           | `mlkem768x25519-sha256` hybrid key exchange preferred by default                                                                                                                                            |
| A malicious or compromised SSH server                  | Read-only in-process agent, validated SFTP file names, no symlink following on delete, OSC 52 clipboard writes need consent                                                                                 |
| A compromised dependency in the web UI                 | Secrets never reach the UI; isolation pattern, strict CSP, frozen prototypes, minimal capabilities. It can still act as you (local shell, files, URLs); see [App isolation](/security/app-isolation)        |
| Malicious import files                                 | Size limits, bounded nesting, panic-free parsers, validation of every entity                                                                                                                                |
| Prompt injection into an AI agent via server output    | Agents never see secrets; every change needs approval in the app, read-only mode and host scope, audit log; see [below](#ai-agents-over-mcp)                                                                |
| Prompt injection into the local AI                     | Remote text framed as data, grammar-constrained output, validation, never auto-executed                                                                                                                     |
| A tampered download                                    | SHA-256 checksums, Sigstore signatures, build-provenance attestations, SBOM; see [Supply chain](/security/supply-chain)                                                                                     |

## AI agents over MCP

[Agent access](/guide/ai-agents) lets local AI tools call Termwire over the Model Context Protocol. It is off by default and desktop-only.

- **Reachability:** a `0600` Unix socket or a local-only named pipe whose DACL admits only the current user (named after the user's SID); no network listener. Connections must present a 256-bit token from a `0600` file, and on macOS and Linux the peer's user id must match. The `termwire mcp` relay sends the token only to a server running as the same user: it checks the socket's and its directory's owner and the peer's user id (macOS, Linux), or the user of the process serving the pipe (Windows), so a socket or pipe planted by another user never receives it.
- **Secrets:** tools never return passwords, keys or vault data. Termwire opens connections itself, with full host-key verification.
- **Authority:** the agent can only use the tools you allow (read-only mode), on the hosts you allow (host scope). Every call that changes something needs your approval in the app, with the exact command, path or content shown; approvals time out (denied) after 5 minutes, at most 4 can be open per agent, and open ones are denied when the vault locks; session grants end when the agent disconnects or the vault locks. A locked vault refuses all calls. Changes to files in the editor are only proposed: they open as a comparison that you accept or reject, and accepting does not save.
- **Residual risk (prompt injection):** output from your servers (logs, files, command output) flows into the agent's context and may contain instructions aimed at the model. Termwire cannot detect this. **Approvals are the control**: review each action, prefer _Allow once_ for anything destructive, and use read-only mode or a host allow-list when exploring. Also remember that what the agent reads is sent to wherever the AI tool runs its model.

## Session host

With [background terminals](/guide/terminal#background-terminals) (desktop), local terminals run in `termwire session-host`, a process of the same program that the app starts on demand and that outlives it.

- **Reachability:** a `0600` Unix socket in a `0700` directory owned by the user (under `$XDG_RUNTIME_DIR`, else the app's data folder), or a local-only named pipe whose DACL admits only the current user (named after the user's SID; remote clients are refused); no network listener. Each connection must present a 256-bit token from a `0600` file within 5 seconds, before anything else is read. The host checks the peer's user id (macOS, Linux) or the client process's user (Windows), and the app connects only to a socket whose directory and peer belong to the same user, or a pipe served by a process of the same user, so a planted endpoint never receives the token.
- **What it holds:** the terminals' processes, their screen and newest 1,000 lines of scrollback in memory, and for each terminal the vault it belongs to, its label, profile id and shell. It never sees vault secrets, keys or saved passwords, and nothing it keeps is written to disk except a short diagnostic log in the app's data folder (no terminal output).
- **Input from terminals is untrusted:** the host parses program output with bounded memory, answers only the cursor and device queries a terminal must answer while no tab is attached, and checks `OSC 7577` registrations with the terminal's token as the app does. Frames are length-prefixed and limited (1 MiB per frame, 64 KiB of terminal data, 64 terminals, 32 connections); a client that stops reading is detached instead of holding memory. The frame decoder and the screen are fuzzed.
- **Versions:** the app and host agree on a protocol version when they connect. A newer app talks to an older host, whose terminals keep running until they end; new terminals start in the host of the running version.
- **Residual risk:** the host runs as your user, like the shells in it. Separating terminals by vault keeps them out of another vault's lists, but it is not a boundary against programs running as your user, which can reach the socket's token file as they can your shell.

## Out of scope

- Vulnerabilities in the SSH servers you connect to.
- A fully compromised operating system, or a malicious application already running with the same privileges as Termwire. Such an attacker can read process memory while the vault is unlocked.
- Denial of service by the user against their own device.

## Hardening in the Rust core

- `unsafe` code is denied across the workspace.
- Pure-Rust cryptography (`ring` and RustCrypto); no OpenSSL.
- Secret material is held in zeroizing buffers and redacted from `Debug` output and logs.
- Parsers for untrusted input are written not to panic, use bounded memory, and are covered by property-based tests.

## Read more

- [Vault cryptography](/security/vault-crypto)
- [Sync protocol](/security/sync)
- [Host-key policy](/security/host-keys)
- [App isolation](/security/app-isolation)
- [AI agents (MCP)](/guide/ai-agents#security-model)
- [Supply chain](/security/supply-chain)
- [Reporting a vulnerability](/security/disclosure)
