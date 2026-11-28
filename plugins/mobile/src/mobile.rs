// SPDX-License-Identifier: GPL-3.0-or-later
//! Bridge to the Kotlin and Swift implementations.

use crate::{Error, HardwareKey, Result};
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use tauri::plugin::{PluginApi, PluginHandle};
use tauri::{AppHandle, Runtime};

#[cfg(target_os = "ios")]
tauri::ios_plugin_binding!(init_plugin_vaultport_mobile);

pub struct Mobile<R: Runtime>(PluginHandle<R>);

pub fn init<R: Runtime, C: DeserializeOwned>(
    _app: &AppHandle<R>,
    api: PluginApi<R, C>,
) -> std::result::Result<Mobile<R>, Box<dyn std::error::Error>> {
    #[cfg(target_os = "android")]
    let handle = api.register_android_plugin("dev.niessen.vaultport.mobile", "MobilePlugin")?;
    #[cfg(target_os = "ios")]
    let handle = api.register_ios_plugin(init_plugin_vaultport_mobile)?;
    Ok(Mobile(handle))
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct KeyArgs<'a> {
    key: &'a str,
    #[serde(skip_serializing_if = "Option::is_none")]
    value: Option<&'a str>,
}

#[derive(Deserialize)]
struct ValueResponse {
    value: Option<String>,
}

#[derive(Deserialize)]
struct Empty {}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct KeepAliveArgs {
    sessions: u32,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct SecureArgs {
    secure: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct CreateArgs<'a> {
    label: &'a str,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct SignArgs<'a> {
    alias: &'a str,
    data: &'a str,
    reason: &'a str,
}

#[derive(Deserialize)]
struct SignResponse {
    signature: String,
}

impl<R: Runtime> Mobile<R> {
    fn call<A: Serialize, T: DeserializeOwned>(&self, cmd: &str, args: A) -> Result<T> {
        self.0
            .run_mobile_plugin(cmd, args)
            .map_err(|e| Error::Native(e.to_string()))
    }

    pub fn secure_set(&self, key: &str, value: &str) -> Result<()> {
        self.call::<_, Empty>(
            "secureSet",
            KeyArgs {
                key,
                value: Some(value),
            },
        )
        .map(|_| ())
    }

    pub fn secure_get(&self, key: &str) -> Result<Option<String>> {
        self.call::<_, ValueResponse>("secureGet", KeyArgs { key, value: None })
            .map(|r| r.value)
    }

    pub fn secure_delete(&self, key: &str) -> Result<()> {
        self.call::<_, Empty>("secureDelete", KeyArgs { key, value: None })
            .map(|_| ())
    }

    pub fn keep_alive(&self, sessions: u32) -> Result<()> {
        self.call::<_, Empty>("keepAlive", KeepAliveArgs { sessions })
            .map(|_| ())
    }

    pub fn set_secure_screen(&self, secure: bool) -> Result<()> {
        self.call::<_, Empty>("setSecureScreen", SecureArgs { secure })
            .map(|_| ())
    }

    pub fn hardware_key_create(&self, label: &str) -> Result<HardwareKey> {
        self.call("hardwareKeyCreate", CreateArgs { label })
    }

    pub fn hardware_key_sign(&self, alias: &str, data: &str, reason: &str) -> Result<String> {
        self.call::<_, SignResponse>(
            "hardwareKeySign",
            SignArgs {
                alias,
                data,
                reason,
            },
        )
        .map(|r| r.signature)
    }

    pub fn hardware_key_delete(&self, alias: &str) -> Result<()> {
        self.call::<_, Empty>("hardwareKeyDelete", CreateArgs { label: alias })
            .map(|_| ())
    }
}

// ----- USB serial (Android) ------------------------------------------------------------------

#[cfg(target_os = "android")]
mod usb_serial {
    use super::{Deserialize, DeserializeOwned, Empty, Error, Mobile, Result, Runtime, Serialize};
    use crate::{UsbSerialErrorKind, UsbSerialEvent, UsbSerialPort, UsbSerialSettings};
    use base64::Engine as _;
    use base64::engine::general_purpose::STANDARD;
    use tauri::ipc::{Channel, InvokeResponseBody};
    use tauri::plugin::mobile::PluginInvokeError;

    #[derive(Deserialize)]
    struct ListResponse {
        ports: Vec<UsbSerialPort>,
    }

    #[derive(Serialize)]
    #[serde(rename_all = "camelCase")]
    struct OpenArgs<'a> {
        path: &'a str,
        #[serde(flatten)]
        settings: UsbSerialSettings,
        on_event: Channel<serde_json::Value>,
    }

    #[derive(Deserialize)]
    struct OpenResponse {
        handle: u32,
    }

    #[derive(Serialize)]
    struct HandleArgs {
        handle: u32,
    }

    #[derive(Serialize)]
    struct WriteArgs {
        handle: u32,
        data: String,
    }

    #[derive(Serialize)]
    struct BreakArgs {
        handle: u32,
        millis: u32,
    }

    #[derive(Serialize)]
    struct LinesArgs {
        handle: u32,
        #[serde(skip_serializing_if = "Option::is_none")]
        dtr: Option<bool>,
        #[serde(skip_serializing_if = "Option::is_none")]
        rts: Option<bool>,
    }

    /// An event as sent by the Kotlin reader thread through the channel.
    #[derive(Deserialize)]
    #[serde(tag = "type", rename_all = "camelCase")]
    enum WireEvent {
        Data {
            data: String,
        },
        Closed {
            reason: String,
            message: Option<String>,
        },
    }

    fn parse_event(body: InvokeResponseBody) -> Option<UsbSerialEvent> {
        let InvokeResponseBody::Json(json) = body else {
            return None;
        };
        match serde_json::from_str::<WireEvent>(&json) {
            Ok(WireEvent::Data { data }) => STANDARD.decode(data).ok().map(UsbSerialEvent::Data),
            Ok(WireEvent::Closed { reason, .. }) if reason == "disconnected" => {
                Some(UsbSerialEvent::Disconnected)
            }
            Ok(WireEvent::Closed { message, .. }) => Some(UsbSerialEvent::Error(
                message.unwrap_or_else(|| "USB serial read failed".to_owned()),
            )),
            Err(_) => None,
        }
    }

    impl<R: Runtime> Mobile<R> {
        fn call_serial<A: Serialize, T: DeserializeOwned>(&self, cmd: &str, args: A) -> Result<T> {
            self.0.run_mobile_plugin(cmd, args).map_err(|e| match e {
                PluginInvokeError::InvokeRejected(r) => Error::UsbSerial {
                    kind: UsbSerialErrorKind::from_code(r.code.as_deref()),
                    message: r
                        .message
                        .unwrap_or_else(|| "USB serial operation failed".to_owned()),
                },
                other => Error::Native(other.to_string()),
            })
        }

        pub fn usb_serial_list(&self) -> Result<Vec<UsbSerialPort>> {
            self.call_serial::<_, ListResponse>("usbSerialList", ())
                .map(|r| r.ports)
        }

        pub fn usb_serial_open(
            &self,
            path: &str,
            settings: UsbSerialSettings,
            on_event: impl Fn(UsbSerialEvent) + Send + Sync + 'static,
        ) -> Result<u32> {
            // Kotlin's `Channel.send` calls into Rust on its reader thread, which runs this
            // closure. Tauri keeps the channel registered for the life of the process, so the
            // closure must not own anything large.
            let channel = Channel::<serde_json::Value>::new(move |body| {
                if let Some(event) = parse_event(body) {
                    on_event(event);
                }
                Ok(())
            });
            self.call_serial::<_, OpenResponse>(
                "usbSerialOpen",
                OpenArgs {
                    path,
                    settings,
                    on_event: channel,
                },
            )
            .map(|r| r.handle)
        }

        pub fn usb_serial_write(&self, handle: u32, data: &[u8]) -> Result<()> {
            self.call_serial::<_, Empty>(
                "usbSerialWrite",
                WriteArgs {
                    handle,
                    data: STANDARD.encode(data),
                },
            )
            .map(|_| ())
        }

        pub fn usb_serial_break(&self, handle: u32, millis: u32) -> Result<()> {
            self.call_serial::<_, Empty>("usbSerialBreak", BreakArgs { handle, millis })
                .map(|_| ())
        }

        pub fn usb_serial_set_lines(
            &self,
            handle: u32,
            dtr: Option<bool>,
            rts: Option<bool>,
        ) -> Result<()> {
            self.call_serial::<_, Empty>("usbSerialSetLines", LinesArgs { handle, dtr, rts })
                .map(|_| ())
        }

        pub fn usb_serial_close(&self, handle: u32) -> Result<()> {
            self.call_serial::<_, Empty>("usbSerialClose", HandleArgs { handle })
                .map(|_| ())
        }
    }
}
