---
title: Supply chain
description: 'How Termwire keeps its dependencies and releases trustworthy: license and advisory checks, pinned toolchains and actions, signed and attested releases with SBOMs.'
---

# Supply chain

## Dependencies

- **Rust:** [`cargo-deny`](https://embarkstudios.github.io/cargo-deny/) runs in CI and rejects crates with known security advisories, yanked versions, licenses that are not compatible with GPL-3.0-or-later, wildcard version requirements, unknown registries and any Git dependency. OpenSSL (`openssl-sys`) is banned outright; TLS uses rustls.
- **JavaScript:** dependencies are locked with `pnpm-lock.yaml`; only explicitly allowed packages may run install scripts.
- **Updates:** Dependabot proposes Cargo, npm, GitHub Actions and Gradle updates weekly or monthly, grouped so they can be reviewed together.
- **Toolchain:** the Rust version is pinned in `rust-toolchain.toml`; Node.js and pnpm versions are pinned in `package.json`.
- **CI actions** are pinned by full commit SHA, not by mutable tags.
- **Licensing:** the repository follows the [REUSE](https://reuse.software/) specification; every source file carries an SPDX license identifier.

## Code

- `unsafe` Rust is denied across the workspace.
- Clippy runs in pedantic mode with warnings as errors; `unwrap()` is flagged.
- Protocol engines are tested against real OpenSSH servers in Docker; parsers have property-based tests.

## Optional downloads at runtime

Termwire downloads files on its own initiative only after you ask for them: the [local AI model](/guide/local-ai), and [language servers for the editor](/guide/editor#enabling-language-support). Each model is pinned to an immutable Hugging Face commit with its exact size and SHA-256; anything else is rejected. It is downloaded from the project's GitHub release `models-v1` (published by the manually run `models` workflow, which fetches the pinned files and checks them), with Hugging Face as the fallback; both are held to the same digest. Updating a model is a reviewed code change.

Language servers are pinned the same way, in `apps/desktop/src-tauri/src/lsp/catalog.rs`: every download has an exact URL, size and SHA-256 per platform, and an entry without a verified digest is refused. Single-program servers come from their projects' GitHub releases (and `releases.hashicorp.com` for terraform-ls, `download.jetbrains.com` and its CDN `download-cdn.jetbrains.com` for JetBrains' Kotlin LSP, whose SHA-256s match the checksums JetBrains publishes next to each archive); the Node.js runtime of the Node-based servers comes from `nodejs.org`, with the SHA-256s published in its `SHASUMS256.txt`. The downloader only connects to these hosts, over HTTPS, and checks every redirect against them. Node-based servers are installed with that Node.js's own npm from lockfiles in the repository (`apps/desktop/src-tauri/lsp-catalog/`), which pin every package to an exact version and SHA-512 integrity hash from `registry.npmjs.org`: `npm ci --ignore-scripts`, with an empty npm configuration and the registry fixed, so no install script runs and your own npm settings are not used. Updating a server is a reviewed code change.

## Releases

Every release is built by GitHub Actions from a tagged commit (`.github/workflows/release.yml`). Each release ships with:

| What                                   | How to check it                                                             |
| -------------------------------------- | --------------------------------------------------------------------------- |
| `SHA256SUMS.txt` covering every file   | `sha256sum -c SHA256SUMS.txt --ignore-missing`                              |
| Keyless Sigstore signature of the sums | `cosign verify-blob SHA256SUMS.txt --bundle SHA256SUMS.txt.sigstore.json …` |
| GitHub build provenance for every file | `gh attestation verify <file> --repo DavidNiessen/termwire`                 |
| SBOM                                   | `sbom.spdx.json` (SPDX, generated with Syft) attached to the release        |

The full commands are on the [download page](/download#verify-your-download). The desktop self-updater additionally verifies each update's signature against the project's public key before installing it.

See also the [release process](/development/releasing).
