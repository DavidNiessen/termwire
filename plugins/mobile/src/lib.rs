// SPDX-License-Identifier: GPL-3.0-or-later
//! Native mobile services for Vaultport.
//!
//! The plugin exposes **no commands to the web UI**: it is used only from the Rust core.
//!
//! * **Secure store**: small secrets (the vault's device key) in the Android Keystore
//!   (AES-256-GCM key that never leaves secure hardware, ciphertext in private preferences) or
//!   the iOS Keychain (`kSecAttrAccessibleWhenUnlockedThisDeviceOnly`).
//! * **Keep-alive**: an Android foreground service with a persistent notification while
//!   sessions or tunnels are open; on iOS a background task extends the grace period.
//! * **Screen privacy**: `FLAG_SECURE` on Android (no screenshots, blank app-switcher preview).
//! * **Hardware keys**: non-exportable P-256 keys in the Android Keystore (StrongBox when
//!   available) gated by `BiometricPrompt`, signing `SHA256withECDSA` for SSH.
//! * **USB serial** (Android only): USB serial adapters through the USB host API, with
//!   drivers for CDC-ACM, FTDI, Silicon Labs CP210x, WCH CH340/CH341 and Prolific PL2303
//!   written in Kotlin. Received bytes are pushed to Rust through a Tauri [`Channel`]. iOS
//!   has no equivalent: apps can only talk to MFi accessories through External Accessory.
//!
//! On desktop every function is a no-op or returns [`Error::Unsupported`].
//!
//! [`Channel`]: tauri::ipc::Channel

#![forbid(unsafe_code)]

use serde::{Deserialize, Serialize};
use tauri::plugin::{Builder, TauriPlugin};
use tauri::{Manager, Runtime};

#[cfg(mobile)]
mod mobile;

/// Errors returned by the native side.
#[derive(Debug, thiserror::Error)]
pub enum Error {
    #[error("not supported on this platform")]
    Unsupported,
    #[error("{0}")]
    Native(String),
    /// A USB serial operation failed.
    #[error("{message}")]
    UsbSerial {
        /// What kind of failure the native driver reported.
        kind: UsbSerialErrorKind,
        /// Description from the native driver.
        message: String,
    },
}

/// Classification of [`Error::UsbSerial`].
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum UsbSerialErrorKind {
    /// The adapter is not attached (or was unplugged).
    NotFound,
    /// The user declined the USB permission prompt.
    PermissionDenied,
    /// The port is already open in another session.
    Busy,
    /// The adapter or driver cannot do what was asked (e.g. a flow control mode).
    Unsupported,
    /// A write did not complete in time (e.g. hardware flow control holding CTS low).
    TimedOut,
    /// The session handle is unknown or already closed.
    Closed,
    /// Any other USB failure.
    Other,
}

impl UsbSerialErrorKind {
    /// Maps the error code sent by the Kotlin plugin.
    #[cfg_attr(not(target_os = "android"), allow(dead_code))]
    fn from_code(code: Option<&str>) -> Self {
        match code {
            Some("notFound") => Self::NotFound,
            Some("permissionDenied") => Self::PermissionDenied,
            Some("busy") => Self::Busy,
            Some("unsupported") => Self::Unsupported,
            Some("timeout") => Self::TimedOut,
            Some("closed") => Self::Closed,
            _ => Self::Other,
        }
    }
}

pub type Result<T> = std::result::Result<T, Error>;

/// A hardware key created in the platform key store.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HardwareKey {
    /// Key store alias.
    pub alias: String,
    /// DER `SubjectPublicKeyInfo`, base64.
    pub public_key: String,
}

/// A USB serial port on an attached adapter (Android).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UsbSerialPort {
    /// Identifier to open the port with: the USB device name (`/dev/bus/usb/001/002`),
    /// followed by `#n` for port `n` (from 0) of a multi-port adapter.
    pub path: String,
    /// USB vendor id.
    pub vendor_id: u16,
    /// USB product id.
    pub product_id: u16,
    /// Manufacturer string from the device descriptor.
    pub manufacturer: Option<String>,
    /// Product string from the device descriptor.
    pub product: Option<String>,
    /// Serial number (readable only once the user granted USB access on Android 10+).
    pub serial_number: Option<String>,
    /// Driver handling the adapter: `cdc-acm`, `ftdi`, `cp210x`, `ch34x` or `pl2303`.
    pub driver: String,
    /// Index of this port on the adapter.
    pub port: u32,
    /// Number of ports on the adapter.
    pub port_count: u32,
}

/// Parity for [`UsbSerialSettings`].
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum UsbParity {
    #[default]
    None,
    Odd,
    Even,
}

/// Flow control for [`UsbSerialSettings`].
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum UsbFlowControl {
    #[default]
    None,
    /// XON/XOFF, handled by the adapter.
    Software,
    /// RTS/CTS, handled by the adapter.
    Hardware,
}

/// Line settings for [`MobileServices::usb_serial_open`].
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UsbSerialSettings {
    /// Line speed in bits per second.
    pub baud_rate: u32,
    /// Data bits per character (5 to 8).
    pub data_bits: u8,
    /// Stop bits (1 or 2).
    pub stop_bits: u8,
    /// Parity.
    pub parity: UsbParity,
    /// Flow control.
    pub flow_control: UsbFlowControl,
}

/// Something that happened on an open USB serial port.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum UsbSerialEvent {
    /// Bytes received from the device.
    Data(Vec<u8>),
    /// The adapter was unplugged. No further events follow.
    Disconnected,
    /// Reading failed. No further events follow.
    Error(String),
}

/// Handle to the native services (stored in the app state).
pub struct MobileServices<R: Runtime> {
    #[cfg(mobile)]
    inner: mobile::Mobile<R>,
    #[cfg(not(mobile))]
    _marker: std::marker::PhantomData<fn() -> R>,
}

impl<R: Runtime> std::fmt::Debug for MobileServices<R> {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("MobileServices").finish_non_exhaustive()
    }
}

// The desktop stubs ignore `self` and never fail; the signatures match the mobile build.
#[cfg_attr(not(mobile), allow(clippy::unused_self, clippy::unnecessary_wraps))]
impl<R: Runtime> MobileServices<R> {
    /// Stores a secret value under `key`.
    pub fn secure_set(&self, key: &str, value: &str) -> Result<()> {
        #[cfg(mobile)]
        return self.inner.secure_set(key, value);
        #[cfg(not(mobile))]
        {
            let _ = (key, value);
            Err(Error::Unsupported)
        }
    }

    /// Reads a secret value.
    pub fn secure_get(&self, key: &str) -> Result<Option<String>> {
        #[cfg(mobile)]
        return self.inner.secure_get(key);
        #[cfg(not(mobile))]
        {
            let _ = key;
            Err(Error::Unsupported)
        }
    }

    /// Deletes a secret value.
    pub fn secure_delete(&self, key: &str) -> Result<()> {
        #[cfg(mobile)]
        return self.inner.secure_delete(key);
        #[cfg(not(mobile))]
        {
            let _ = key;
            Err(Error::Unsupported)
        }
    }

    /// Starts (or updates) the keep-alive service with the number of open sessions; `0` stops it.
    pub fn keep_alive(&self, sessions: u32) -> Result<()> {
        #[cfg(mobile)]
        return self.inner.keep_alive(sessions);
        #[cfg(not(mobile))]
        {
            let _ = sessions;
            Ok(())
        }
    }

    /// Prevents screenshots and hides the app-switcher preview.
    pub fn set_secure_screen(&self, secure: bool) -> Result<()> {
        #[cfg(mobile)]
        return self.inner.set_secure_screen(secure);
        #[cfg(not(mobile))]
        {
            let _ = secure;
            Ok(())
        }
    }

    /// Creates a biometric-gated P-256 key in secure hardware.
    pub fn hardware_key_create(&self, label: &str) -> Result<HardwareKey> {
        #[cfg(mobile)]
        return self.inner.hardware_key_create(label);
        #[cfg(not(mobile))]
        {
            let _ = label;
            Err(Error::Unsupported)
        }
    }

    /// Signs `data` (base64) with a hardware key after biometric confirmation. Returns the DER
    /// ECDSA signature (base64).
    pub fn hardware_key_sign(&self, alias: &str, data_b64: &str, reason: &str) -> Result<String> {
        #[cfg(mobile)]
        return self.inner.hardware_key_sign(alias, data_b64, reason);
        #[cfg(not(mobile))]
        {
            let _ = (alias, data_b64, reason);
            Err(Error::Unsupported)
        }
    }

    /// Deletes a hardware key.
    pub fn hardware_key_delete(&self, alias: &str) -> Result<()> {
        #[cfg(mobile)]
        return self.inner.hardware_key_delete(alias);
        #[cfg(not(mobile))]
        {
            let _ = alias;
            Err(Error::Unsupported)
        }
    }
}

// USB serial is implemented on Android only; elsewhere the functions report `Unsupported`.
#[cfg_attr(
    not(target_os = "android"),
    allow(clippy::unused_self, clippy::needless_pass_by_value)
)]
impl<R: Runtime> MobileServices<R> {
    /// Lists the ports of the attached USB serial adapters that a driver supports. Listing
    /// needs no USB permission.
    pub fn usb_serial_list(&self) -> Result<Vec<UsbSerialPort>> {
        #[cfg(target_os = "android")]
        return self.inner.usb_serial_list();
        #[cfg(not(target_os = "android"))]
        Err(Error::Unsupported)
    }

    /// Opens a USB serial port (asking the user for USB access first if needed) and returns a
    /// handle for the other `usb_serial_*` functions.
    ///
    /// Blocks until the port is open or the user answered the permission prompt, so call it
    /// from a thread that may block (never the Android main thread). `on_event` runs on a
    /// native reader thread, in order. It may block to apply back-pressure (the adapter is
    /// then not read), but must never wait for the Android main thread. After
    /// [`UsbSerialEvent::Disconnected`] or [`UsbSerialEvent::Error`] it is not called again.
    pub fn usb_serial_open(
        &self,
        path: &str,
        settings: UsbSerialSettings,
        on_event: impl Fn(UsbSerialEvent) + Send + Sync + 'static,
    ) -> Result<u32> {
        #[cfg(target_os = "android")]
        return self.inner.usb_serial_open(path, settings, on_event);
        #[cfg(not(target_os = "android"))]
        {
            let _ = (path, settings, on_event);
            Err(Error::Unsupported)
        }
    }

    /// Writes all of `data`. Fails with [`UsbSerialErrorKind::TimedOut`] when the adapter does
    /// not take it in time.
    pub fn usb_serial_write(&self, handle: u32, data: &[u8]) -> Result<()> {
        #[cfg(target_os = "android")]
        return self.inner.usb_serial_write(handle, data);
        #[cfg(not(target_os = "android"))]
        {
            let _ = (handle, data);
            Err(Error::Unsupported)
        }
    }

    /// Holds the line in the break condition for `millis` milliseconds.
    pub fn usb_serial_break(&self, handle: u32, millis: u32) -> Result<()> {
        #[cfg(target_os = "android")]
        return self.inner.usb_serial_break(handle, millis);
        #[cfg(not(target_os = "android"))]
        {
            let _ = (handle, millis);
            Err(Error::Unsupported)
        }
    }

    /// Sets the DTR and/or RTS modem lines (`None` leaves a line as it is).
    pub fn usb_serial_set_lines(
        &self,
        handle: u32,
        dtr: Option<bool>,
        rts: Option<bool>,
    ) -> Result<()> {
        #[cfg(target_os = "android")]
        return self.inner.usb_serial_set_lines(handle, dtr, rts);
        #[cfg(not(target_os = "android"))]
        {
            let _ = (handle, dtr, rts);
            Err(Error::Unsupported)
        }
    }

    /// Closes the port and releases the adapter. Closing an unknown handle succeeds.
    pub fn usb_serial_close(&self, handle: u32) -> Result<()> {
        #[cfg(target_os = "android")]
        return self.inner.usb_serial_close(handle);
        #[cfg(not(target_os = "android"))]
        {
            let _ = handle;
            Err(Error::Unsupported)
        }
    }
}

/// Access to the services from an app handle.
pub trait MobileServicesExt<R: Runtime> {
    fn mobile_services(&self) -> &MobileServices<R>;
}

impl<R: Runtime, T: Manager<R>> MobileServicesExt<R> for T {
    fn mobile_services(&self) -> &MobileServices<R> {
        self.state::<MobileServices<R>>().inner()
    }
}

/// Initializes the plugin.
pub fn init<R: Runtime>() -> TauriPlugin<R> {
    Builder::new("vaultport-mobile")
        .setup(|app, api| {
            #[cfg(mobile)]
            let services = MobileServices {
                inner: mobile::init(app, api)?,
            };
            #[cfg(not(mobile))]
            let services = {
                let _ = api;
                MobileServices::<R> {
                    _marker: std::marker::PhantomData,
                }
            };
            app.manage(services);
            Ok(())
        })
        .build()
}
