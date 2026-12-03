---
title: Installation
description: Install Termwire on Windows, macOS, Linux, iOS, iPadOS and Android, including Linux runtime dependencies and permissions for security keys and serial ports.
---

# Installation

Grab the file for your platform from the [download page](/download), which picks the right one for your device, or from [GitHub Releases](https://github.com/DavidNiessen/termwire/releases). Before installing, you can [verify the download](/download#verify-your-download).

## Windows

**Requirements:** Windows 10 or 11, x64 or ARM64.

| File                                     | Use it for                                                         |
| ---------------------------------------- | ------------------------------------------------------------------ |
| `termwire_<version>_x64-setup.exe`       | Recommended. Installs for the current user, no admin rights needed |
| `termwire_<version>_x64_en-US.msi`       | Managed or scripted deployments (Intune, Group Policy, `msiexec`)  |
| `termwire_<version>_x64_de-DE.msi`       | The same, German user interface for the installer                  |
| `…_arm64-setup.exe`, `…_arm64_en-US.msi` | Windows on ARM devices                                             |

The `.exe` installer speaks English and German. Builds are Authenticode-signed when the project's code-signing certificate is configured for the release; otherwise Windows SmartScreen may warn about an unknown publisher. Termwire uses the Microsoft Edge WebView2 runtime; if it is missing, the installer downloads it silently.

## macOS

**Requirements:** macOS 13 Ventura or later.

Download `termwire_<version>_universal.dmg` (one build for Apple silicon and Intel), open it and drag **Termwire** into **Applications**. The app uses the hardened runtime, and release builds are signed and notarized when the project's Apple credentials are configured for the release; if a build is not notarized, macOS asks you to confirm opening it in **System Settings → Privacy & Security**.

macOS asks once before Termwire, or a shell or tool running in it, reads your Documents, Desktop or Downloads folder, and remembers the answer for the app's signature. A build signed with Apple credentials keeps that answer across updates; a build without them is signed ad hoc, so macOS asks again after each update. You can change the answers in **System Settings → Privacy & Security → Files & Folders**, or allow everything once in **Full Disk Access**.

## Linux

**Requirements:** x86_64 or aarch64, a desktop with WebKitGTK 4.1 (any current distribution).

| File                                | Distribution                           |
| ----------------------------------- | -------------------------------------- |
| `termwire_<version>_amd64.deb`      | Debian, Ubuntu, Linux Mint, Pop!\_OS … |
| `termwire-<version>-1.x86_64.rpm`   | Fedora, RHEL and derivatives, openSUSE |
| `termwire_<version>_amd64.AppImage` | Any distribution, no installation      |
| `aarch64` / `arm64` variants        | 64-bit ARM machines                    |

```bash
# Debian / Ubuntu
sudo apt install ./termwire_<version>_amd64.deb

# Fedora
sudo dnf install ./termwire-<version>-1.x86_64.rpm

# AppImage
chmod +x termwire_<version>_amd64.AppImage
./termwire_<version>_amd64.AppImage
```

### Runtime dependencies

The `.deb` and `.rpm` packages declare their dependencies (WebKitGTK 4.1, GTK 3), so your package manager installs them. The AppImage bundles most libraries but needs **FUSE 2** to mount itself:

```bash
sudo apt install libfuse2      # Ubuntu 22.04 and older, Debian
sudo apt install libfuse2t64   # Ubuntu 24.04 and newer
```

The vault's "unlock with this device" option stores its key through the Secret Service API, so you need a running keyring such as GNOME Keyring or KWallet. Without one, use a master password.

### Security keys and serial ports

- **FIDO2 security keys** are accessed over USB HID. Your user needs access to the key's `hidraw` device; most distributions ship suitable udev rules (for example with the `libfido2` package). If enrollment says no device was found, check those rules.
- **Serial ports** (`/dev/ttyUSB*`, `/dev/ttyACM*`) usually require membership in the `dialout` group (Debian, Ubuntu, Fedora) or `uucp` group (Arch). Log out and back in after `sudo usermod -aG dialout $USER`.

### TPM device keys

[Device keys](/guide/keys#linux-tpm-2-0-device-keys) live in the TPM 2.0 and are used through `/dev/tpmrm0`. On most distributions that device belongs to the `tss` group, so add yourself to it and log out and back in:

```bash
ls -l /dev/tpmrm0              # crw-rw---- 1 tss tss ... means: join the tss group
sudo usermod -aG tss $USER
```

If `/dev/tpmrm0` belongs to `root` only, or the `tss` group does not exist, add a udev rule such as `/etc/udev/rules.d/60-tpm.rules` (create the group first with `sudo groupadd --system tss` if needed):

```text
KERNEL=="tpmrm[0-9]*", SUBSYSTEM=="tpmrm", GROUP="tss", MODE="0660"
```

and run `sudo udevadm control --reload && sudo udevadm trigger`. If the device does not exist at all, enable the TPM (often called fTPM, PTT or Security Chip) in the firmware settings. If creating a device key fails, the error message tells you which of these is the problem.

## iOS and iPadOS

**Requirements:** iOS or iPadOS 16 or later.

Termwire is not distributed through the App Store. Releases contain `termwire_<version>_ios-unsigned.ipa`, which iOS does not install as is: a sideloading tool signs it with your own Apple ID on the way to the device.

1. Install [AltStore](https://altstore.io/), [SideStore](https://sidestore.io/) or [Sideloadly](https://sideloadly.io/) and sign in with your Apple ID. A free Apple ID works.
2. Download the IPA and open it with that tool (in AltStore or SideStore: **My Apps → +**).
3. On iOS 16 or later, turn on **Settings → Privacy & Security → Developer Mode** when iOS asks for it, and restart.

With a free Apple ID, Apple limits the signature to 7 days and to three sideloaded apps at a time. AltStore and SideStore refresh it in the background; if it lapses, the app will not open until it is refreshed, and your data stays in place. With a paid Apple developer account the signature lasts a year. You can also [build it yourself](/development/building).

## Android

**Requirements:** Android 8.0 (API level 26) or later.

Download `termwire_<version>_android-universal.apk` on the device, allow **Install unknown apps** for your browser or file manager when asked, and open the file. The universal APK contains native code for all common CPU architectures. The release also contains an Android App Bundle (`.aab`) for app stores; it cannot be installed directly.

## Updating

Desktop builds contain a self-updater: open **Settings → About → Check for updates**. Termwire never checks in the background. Updates are signature-checked before they are installed. On mobile, install the newer APK or IPA over the existing app.

## Uninstalling

If you made Termwire your [default terminal](/guide/default-terminal), the Windows setup `.exe` removes those registrations when you uninstall; with the `.msi`, on macOS and on Linux, switch the options off in **Settings → Terminal → Default terminal** first.

On desktop, uninstalling the app keeps your vaults by default: they live in the app's data directory, which you can delete separately to remove all local data. On Android, iOS and iPadOS, removing the app also removes its data, including vaults. Either way, make sure you have a [backup](/guide/sync#encrypted-backups) or another synced device first.

## Building from source

Prefer to compile it yourself? See [Build from source](/development/building).
