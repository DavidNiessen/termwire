---
title: Release process
description: How Termwire is versioned with release-please and built, signed, attested and published by the release workflow, including every repository secret it reads and the updater setup.
---

# Release process

Releases are fully automated by GitHub Actions. This page describes the workflows in `.github/workflows/` as they are.

## Workflows at a glance

| Workflow                      | Trigger                                                              | What it does                                                                                                                                                                                                                                               |
| ----------------------------- | -------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ci.yml`                      | pushes to `main`, pull requests, merge queue                         | Prettier, ESLint, `tsc`, Vitest, Playwright (mocked core), `cargo fmt`/`clippy`/`test` and the generated bindings check (on pull requests only when they change Rust), `cargo deny`, `pnpm audit`, gitleaks, dependency review, Conventional Commits check |
| `build.yml`                   | pushes to `main`, app pull requests                                  | Unsigned test bundles (Linux x64, Windows x64, macOS arm64), a debug Android APK and an unsigned iOS IPA as workflow artifacts (kept 7 days)                                                                                                               |
| `release-please.yml`          | pushes to `main`, manual                                             | Maintains the release pull request; when it is merged, tags the release, creates it as a draft and calls `release.yml`                                                                                                                                     |
| `release.yml`                 | called by release-please, or manual with an existing tag             | Builds, signs and uploads all platforms to the draft, adds checksums, signature, SBOM and attestations, then publishes the release                                                                                                                         |
| `docs.yml`                    | `docs/` changes on `main`, pull requests, releases, manual, callable | Builds this website and deploys it to GitHub Pages                                                                                                                                                                                                         |
| `integration.yml`             | protocol pull requests, nightly, manual                              | SSH/SFTP engine tests against OpenSSH in Docker, Telnet and Mosh protocol tests                                                                                                                                                                            |
| `fuzz.yml`                    | parser pull requests, nightly, manual                                | `cargo-fuzz` targets for the parsers, four per job                                                                                                                                                                                                         |
| `codeql.yml`, `scorecard.yml` | pushes, pull requests (CodeQL) and weekly                            | Static analysis and OpenSSF Scorecard                                                                                                                                                                                                                      |

## Versioning with release-please

[release-please](https://github.com/googleapis/release-please) reads the [Conventional Commits](/development/contributing#commit-messages) on `main` and keeps a release pull request open with the next version and a generated `CHANGELOG.md`.

- Configuration: `release-please-config.json` (release type `simple`, tags `v<version>`), current version in `.release-please-manifest.json`.
- Before 1.0, `feat` commits bump the minor version (`bump-minor-pre-major`) and everything else the patch version.
- The version is written to the root `Cargo.toml` (`workspace.package.version`), `apps/desktop/package.json` (which `tauri.conf.json` reads) and `docs/package.json`.
- Changelog sections: Features, Bug Fixes, Performance, Security and Documentation; other types are hidden.

Merging the release pull request creates the tag and a **draft** GitHub release (`draft` and `force-tag-creation` in the configuration: GitHub would otherwise create a draft's tag only when it is published), and the `release` job of `release-please.yml` calls `release.yml` with the tag and version. The release stays a draft until every file is uploaded, so the download page, the updater's `latest.json` and the releases page never show a release without its downloads.

To rebuild an existing tag by hand, run **Actions → Release → Run workflow** with the tag (for example `v0.1.0`) and the version (`0.1.0`). A tag without a release gets a draft with its changelog section, published at the end like any other; a release that is already published stays published and gets the rebuilt files.

## What `release.yml` builds

| Job                                        | Runner             | Output                                                                                                                                                                   |
| ------------------------------------------ | ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Desktop (Linux x64)                        | `ubuntu-24.04`     | `termwire_<v>_amd64.AppImage`, `termwire_<v>_amd64.deb`, `termwire-<v>-1.x86_64.rpm`                                                                                     |
| Desktop (Linux arm64)                      | `ubuntu-24.04-arm` | `termwire_<v>_aarch64.AppImage`, `termwire_<v>_arm64.deb`, `termwire-<v>-1.aarch64.rpm`                                                                                  |
| Desktop (Windows x64)                      | `windows-2025`     | `termwire_<v>_x64-setup.exe`, `termwire_<v>_x64_en-US.msi`, `termwire_<v>_x64_de-DE.msi`                                                                                 |
| Desktop (Windows arm64)                    | `windows-11-arm`   | `termwire_<v>_arm64-setup.exe`, `termwire_<v>_arm64_en-US.msi`, `termwire_<v>_arm64_de-DE.msi`                                                                           |
| Desktop (macOS universal)                  | `macos-15`         | `termwire_<v>_universal.dmg` (built with Metal GPU support for local AI)                                                                                                 |
| Android                                    | `ubuntu-24.04`     | `termwire_<v>_android-universal.apk`, `termwire_<v>_android-universal.aab` (built without local AI)                                                                      |
| iOS                                        | `macos-15`         | `termwire_<v>_ios.ipa` (App Store Connect export) when iOS signing is configured; otherwise `termwire_<v>_ios-unsigned.ipa`, which users install with a sideloading tool |
| Checksums, SBOM, signatures and provenance | `ubuntu-24.04`     | `SHA256SUMS.txt`, `SHA256SUMS.txt.sigstore.json`, `sbom.spdx.json`, build-provenance attestations                                                                        |

The desktop jobs use [`tauri-action`](https://github.com/tauri-apps/tauri-action), which uploads the bundles to the release under the names above. When updater signing is configured they also produce updater bundles with `.sig` files (for example `termwire_universal.app.tar.gz.sig`) and a `latest.json` manifest; the Windows entries in `latest.json` point to the NSIS installer.

Before anything is built, a `verify` job checks that the tag is `v<version>` and exists, and a `draft` job finds the release (drafts included) or creates a draft, and hands its id to the build jobs. The build jobs check out `refs/tags/<tag>`, build without caches, and record the SHA-256 digest of every file they produce as a workflow artifact. Without caches the Android build downloads every Gradle plugin and library, and Maven Central now and then turns the runner away (`429 Too Many Requests`): such a failure, or a 5xx or a timeout, is tried again after a pause, up to three times (`apps/desktop/scripts/retry-transient.mjs`, taken from the workflow's own commit so that older tags build the same way); any other failure fails the job at once.

The provenance job runs once the desktop builds succeed (mobile failures do not block it). It downloads every release asset, refuses to continue if any asset (other than `latest.json`) has a digest no build job of this run recorded, then:

1. generates an SPDX **SBOM** of the source tree with Syft (`anchore/sbom-action`) → `sbom.spdx.json`;
2. writes **`SHA256SUMS.txt`** for every asset except `latest.json`;
3. signs `SHA256SUMS.txt` **keylessly with cosign**, using the workflow's GitHub OIDC identity → `SHA256SUMS.txt.sigstore.json`;
4. creates a **build-provenance attestation** for every file listed in `SHA256SUMS.txt` (`actions/attest-build-provenance`);
5. uploads the checksums, the signature bundle and the SBOM to the release.

The [download page](/download) recognizes exactly these file names, so keep them stable. Users verify a download as described in [Verify your download](/download#verify-your-download).

Last, a `publish` job publishes the draft, once every build job and the provenance job succeeded. It marks the release as latest unless a release with a higher version is already published (a rebuilt older tag). If a build fails, the release stays a draft: re-run the failed jobs, and the provenance and publish jobs run again after them. A re-run uses the workflow as it was when the release started; to build a tag with a workflow fixed since, run **Release** by hand from `main` with the tag and version (every platform is built and uploaded again). To publish without a platform, publish the draft by hand on the releases page.

## Repository secrets

Every secret is optional: without it the corresponding signing step is skipped and the artifacts are published unsigned (checksums, Sigstore signature, SBOM and attestations are always produced). `release-please.yml` passes them to `release.yml` with `secrets: inherit`.

The build jobs run in a deployment environment named `release`. Store the signing secrets there, not as repository secrets, so no other workflow or branch can read them:

1. Under **Settings → Environments**, create `release`.
2. Under **Deployment branches and tags**, allow only `main` (release-please runs from it, and a manual run must be started from it). Do not allow tag patterns such as `v*`: a run started from a tag uses the workflow file of that tag, which anyone who can push a tag can change to print the secrets.
3. Add yourself as a required reviewer, so every signed build waits for approval.
4. Add the secrets below as **environment secrets** of `release` and delete any repository-level copies.
5. Under **Settings → Rules → Rulesets**, add a tag ruleset for `v*` that only administrators may bypass, with **Restrict creations**, **Restrict updates** and **Restrict deletions**.

The `verify` job also refuses runs that do not start from `main`, and tags whose commit is not on `main`.

| Secret                                                                                       | Used by             | Purpose                                                                                                                                                                                                          |
| -------------------------------------------------------------------------------------------- | ------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `TAURI_SIGNING_PRIVATE_KEY`, `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`                            | desktop jobs        | Sign updater bundles (minisign key from `tauri signer generate`)                                                                                                                                                 |
| `TAURI_UPDATER_PUBKEY`                                                                       | desktop jobs        | Optional: the matching public key, overriding the one committed in `tauri.conf.json`                                                                                                                             |
| `APPLE_CERTIFICATE`, `APPLE_CERTIFICATE_PASSWORD`                                            | macOS and iOS jobs  | Base64-encoded `.p12` signing certificate and its password                                                                                                                                                       |
| `APPLE_SIGNING_IDENTITY`                                                                     | macOS job           | The certificate's identity, for example `Developer ID Application: … (TEAMID)`                                                                                                                                   |
| `APPLE_ID`, `APPLE_PASSWORD`, `APPLE_TEAM_ID`                                                | macOS job (and iOS) | Notarization with an app-specific password; `APPLE_TEAM_ID` also enables the iOS build                                                                                                                           |
| `MACOS_PROVISIONING_PROFILE`                                                                 | macOS job           | Base64-encoded Developer ID provisioning profile for the app's bundle identifier. It authorizes the keychain entitlement that Touch ID unlock and Secure Enclave keys need; without it the signed app hides them |
| `IOS_PROVISIONING_PROFILE`                                                                   | iOS job             | Provisioning profile for the App Store Connect export; with `APPLE_TEAM_ID` it enables the IPA                                                                                                                   |
| `WINDOWS_CERTIFICATE`, `WINDOWS_CERTIFICATE_PASSWORD`                                        | Windows jobs        | Base64-encoded `.pfx` for Authenticode signing (SHA-256, DigiCert timestamp)                                                                                                                                     |
| `ANDROID_KEYSTORE`, `ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_ALIAS`, `ANDROID_KEY_PASSWORD` | Android job         | Base64-encoded release keystore and its credentials                                                                                                                                                              |

### macOS provisioning profile

Touch ID unlock and Secure Enclave SSH keys need the `keychain-access-groups` entitlement, which macOS only honors when a provisioning profile embedded in the app authorizes it. To create one:

1. In your Apple Developer account, under **Certificates, Identifiers & Profiles → Identifiers**, register an App ID for `dev.niessen.termwire` (the `identifier` in `tauri.conf.json`).
2. Under **Profiles**, create a **Developer ID** profile for that App ID and the Developer ID Application certificate in `APPLE_CERTIFICATE`.
3. Store the downloaded file base64-encoded as `MACOS_PROVISIONING_PROFILE`, for example `base64 -i Termwire.provisionprofile | pbcopy`.

The release job then embeds it as `Contents/embedded.provisionprofile` and signs the app with the entitlements in `entitlements.plist` plus `keychain-access-groups`, `com.apple.application-identifier` and `com.apple.developer.team-identifier` for `APPLE_TEAM_ID`. Profiles expire; renew it before it does, or Touch ID stops working in new releases.

No secret is needed for Sigstore or attestations; the jobs request `id-token: write` and `attestations: write`.

### Android release key

Android installs only signed APKs, and an update installs only when it is signed with the same key as the installed app. The key is one you create yourself; no Google Play developer account is needed. The generated Gradle project has no release signing config, so the Android job builds unsigned and then signs the APK with `apksigner` and the AAB with `jarsigner`. Without the `ANDROID_KEYSTORE*` secrets it uploads nothing for Android.

1. Create the keystore once, on a trusted machine (any JDK provides `keytool`). Use a long password; it is asked for twice:

   ```bash
   keytool -genkeypair -v -keystore termwire-release.jks -alias termwire \
     -keyalg RSA -keysize 4096 -validity 36500 -dname "CN=Termwire"
   ```

2. Encode it for the secret, for example `base64 -w0 termwire-release.jks` on Linux or `base64 -i termwire-release.jks | pbcopy` on macOS.
3. Add these environment secrets to `release`:

   | Secret                      | Value                                                          |
   | --------------------------- | -------------------------------------------------------------- |
   | `ANDROID_KEYSTORE`          | The base64 output from step 2                                  |
   | `ANDROID_KEYSTORE_PASSWORD` | The keystore password from step 1                              |
   | `ANDROID_KEY_ALIAS`         | `termwire` (the `-alias` from step 1)                          |
   | `ANDROID_KEY_PASSWORD`      | The same password; optional, it defaults to the store password |

4. Back up `termwire-release.jks` and its password offline, in at least two places. If the key is lost, installed apps cannot be updated: users must uninstall, which deletes their local vaults, and install again.

## Setting up the self-updater

`apps/desktop/src-tauri/tauri.conf.json` already points the updater at

```text
https://github.com/DavidNiessen/termwire/releases/latest/download/latest.json
```

with an empty `pubkey` and `bundle.createUpdaterArtifacts: false`. The release workflow turns updater artifacts on when `TAURI_SIGNING_PRIVATE_KEY` is set and a public key is available, either committed in `tauri.conf.json` (preferred) or from the optional `TAURI_UPDATER_PUBKEY` secret, which overrides the committed key. To enable updates:

1. Generate a key pair once, on a trusted machine:

   ```bash
   pnpm --filter @termwire/desktop tauri signer generate -w ~/.tauri/termwire.key
   ```

2. Store the **private key** file's content as `TAURI_SIGNING_PRIVATE_KEY` and its password as `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`.
3. Commit the **public key** (the content of `~/.tauri/termwire.key.pub`) to `plugins.updater.pubkey` in `tauri.conf.json`. It is not secret, and committing it makes every build verify updates with it. Alternatively store it as the `TAURI_UPDATER_PUBKEY` secret.
4. Back up the private key offline. If it is lost, installed apps can no longer verify updates and users must reinstall manually.

Releases built without these secrets have no `latest.json`, and **Check for updates** reports that no update is available.

## Publishing the website

`docs.yml` deploys this site to GitHub Pages on pushes to `main` that touch `docs/`, on manual runs and on `release: published`. Releases published with the default `GITHUB_TOKEN` do not trigger other workflows, so the workflow can also be called from another workflow (`workflow_call`), as the `docs` job of `release-please.yml` does once `release.yml` has published the release. The download page fetches release data live in the browser, so it is current even without a redeploy.

Enable Pages once under **Settings → Pages → Source: GitHub Actions**.

## Release checklist

1. Review and merge the release-please pull request.
2. Watch the **Release Please** run: all desktop jobs must pass; check the Android and iOS jobs.
3. Confirm the release lists the installers, `SHA256SUMS.txt`, `SHA256SUMS.txt.sigstore.json` and `sbom.spdx.json` (and `latest.json` if updater signing is configured).
4. Spot-check one artifact per platform with the [verification commands](/download#verify-your-download).
