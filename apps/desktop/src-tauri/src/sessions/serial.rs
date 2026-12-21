// SPDX-License-Identifier: GPL-3.0-or-later
//! Serial console sessions (desktop: native ports; Android: USB serial plugin transport).

use super::backlog::Backlog;
use super::record::Recorder;
use super::{EventSink, Input, SessionPhase, SessionTarget};
use crate::error::{CmdError, CmdResult};
use tokio::sync::mpsc;

pub fn spawn(
    app: &tauri::AppHandle,
    id: String,
    target: SessionTarget,
    mut input: mpsc::UnboundedReceiver<Input>,
    sink: EventSink,
) -> CmdResult<()> {
    let SessionTarget::Serial {
        path,
        baud_rate,
        data_bits,
        stop_bits,
        parity,
        flow_control,
    } = target
    else {
        return Err(CmdError::invalid("not a serial target"));
    };
    let config: serial_io::SerialConfig = serde_json::from_value(serde_json::json!({
        "baudRate": baud_rate,
        "dataBits": data_bits,
        "stopBits": stop_bits,
        "parity": parity,
        "flowControl": flow_control,
    }))
    .map_err(|e| CmdError::invalid(format!("invalid serial settings: {e}")))?;
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let (session, mut events) = match open_port(&app, &path, &config).await {
            Ok(s) => s,
            Err(e) => {
                sink.closed(Some(e.to_string()), true);
                super::finish(&app, &id);
                return;
            }
        };
        sink.status(SessionPhase::Connected);
        let rec = Recorder::start(
            &app,
            session_log::SessionKind::Serial,
            None,
            &path,
            80,
            24,
            sink.nonce(),
        );
        // Read on while the terminal in the UI is behind: a device without flow control would
        // lose what the port does not take (see `backlog`).
        let mut backlog = Backlog::default();
        loop {
            sink.output_from(&mut backlog);
            tokio::select! {
                ev = events.recv() => match ev {
                    Some(serial_io::Event::Output(d)) => {
                        rec.output(&d);
                        backlog.push(d, |old| sink.skipped(&old));
                    }
                    Some(serial_io::Event::Closed { reason }) => {
                        sink.output_all(&mut backlog);
                        sink.closed(Some(format!("{reason:?}")), false);
                        break;
                    }
                    None => {
                        sink.output_all(&mut backlog);
                        sink.closed(None, false);
                        break;
                    }
                },
                // The UI caught up: what waits goes on (above).
                () = sink.writable(), if !backlog.is_empty() => {}
                msg = input.recv() => match msg {
                    Some(Input::Data(d)) => { let _ = session.write(&d).await; }
                    Some(Input::Resize { .. }) => {}
                    Some(Input::Close) | None => {
                        let _ = session.close().await;
                        sink.output_all(&mut backlog);
                        sink.closed(None, false);
                        break;
                    }
                }
            }
        }
        rec.finish();
        super::finish(&app, &id);
    });
    Ok(())
}

/// Why there are no serial consoles on iOS and iPadOS.
#[cfg_attr(not(target_os = "ios"), allow(dead_code))]
const IOS_UNSUPPORTED: &str = "USB serial adapters cannot be used on iOS and iPadOS: \
    Apple lets apps talk only to MFi-certified accessories (External Accessory framework), \
    and USB serial adapters are not among them";

/// Serial ports of this device: native ports on desktop, attached USB serial adapters on
/// Android, none on iOS.
#[cfg_attr(not(target_os = "android"), allow(clippy::unused_async))]
pub async fn list_ports(app: &tauri::AppHandle) -> serial_io::Result<Vec<serial_io::PortInfo>> {
    #[cfg(desktop)]
    {
        let _ = app;
        serial_io::list_ports()
    }
    #[cfg(target_os = "android")]
    return android::list_ports(app).await;
    #[cfg(target_os = "ios")]
    {
        let _ = app;
        Ok(Vec::new())
    }
}

/// Opens a native serial port.
#[cfg(desktop)]
async fn open_port(
    _app: &tauri::AppHandle,
    path: &str,
    config: &serial_io::SerialConfig,
) -> serial_io::Result<(serial_io::Session, mpsc::Receiver<serial_io::Event>)> {
    serial_io::Session::open(path, config).await
}

/// Opens a USB serial adapter through the native plugin's USB host drivers.
#[cfg(target_os = "android")]
async fn open_port(
    app: &tauri::AppHandle,
    path: &str,
    config: &serial_io::SerialConfig,
) -> serial_io::Result<(serial_io::Session, mpsc::Receiver<serial_io::Event>)> {
    android::open(app, path, config).await
}

/// iOS has no serial ports and no API for USB serial adapters.
#[cfg(target_os = "ios")]
async fn open_port(
    _app: &tauri::AppHandle,
    _path: &str,
    _config: &serial_io::SerialConfig,
) -> serial_io::Result<(serial_io::Session, mpsc::Receiver<serial_io::Event>)> {
    Err(serial_io::Error::Unsupported(IOS_UNSUPPORTED))
}

/// USB serial adapters on Android, through `tauri-plugin-termwire-mobile`.
///
/// The Kotlin plugin owns the USB device: it asks the user for access, configures the chip
/// and runs a reader thread that pushes received bytes into a Tauri channel. The channel's
/// callback forwards them into a bounded queue that the transport's `read` drains. When the
/// queue is full the callback blocks the reader thread, so the adapter is not read until the
/// session catches up (with flow control on, the adapter then holds off the device). Writes
/// and modem control are plugin calls made on blocking threads.
#[cfg(any(target_os = "android", test))]
mod android {
    use std::fmt::Write as _;
    use std::io;
    use std::time::Duration;

    use tauri_plugin_termwire_mobile::{
        Error as NativeError, UsbFlowControl, UsbParity, UsbSerialErrorKind, UsbSerialEvent,
        UsbSerialPort, UsbSerialSettings,
    };
    #[cfg(target_os = "android")]
    use {
        std::sync::atomic::{AtomicBool, Ordering},
        tauri_plugin_termwire_mobile::{MobileServices, MobileServicesExt as _},
        tokio::sync::{Mutex, mpsc},
    };

    /// Received chunks queued between the plugin's reader thread and the session.
    #[cfg(target_os = "android")]
    const READ_QUEUE: usize = 64;

    /// The plugin's line settings for a serial configuration.
    pub(super) fn settings(config: serial_io::SerialConfig) -> UsbSerialSettings {
        UsbSerialSettings {
            baud_rate: config.baud_rate,
            data_bits: config.data_bits.into(),
            stop_bits: config.stop_bits.into(),
            parity: match config.parity {
                serial_io::Parity::None => UsbParity::None,
                serial_io::Parity::Odd => UsbParity::Odd,
                serial_io::Parity::Even => UsbParity::Even,
            },
            flow_control: match config.flow_control {
                serial_io::FlowControl::None => UsbFlowControl::None,
                serial_io::FlowControl::Software => UsbFlowControl::Software,
                serial_io::FlowControl::Hardware => UsbFlowControl::Hardware,
            },
        }
    }

    /// The port list entry for an adapter port.
    pub(super) fn port_info(port: UsbSerialPort) -> serial_io::PortInfo {
        let chip = match port.driver.as_str() {
            "cdc-acm" => "USB CDC-ACM",
            "ftdi" => "FTDI",
            "cp210x" => "Silicon Labs CP210x",
            "ch34x" => "WCH CH34x",
            "pl2303" => "Prolific PL2303",
            other => other,
        };
        let name = match (&port.manufacturer, &port.product) {
            (Some(m), Some(p)) if !p.contains(m.as_str()) => format!("{m} {p}"),
            (_, Some(p)) => p.clone(),
            (Some(m), None) => m.clone(),
            (None, None) => "USB serial adapter".to_owned(),
        };
        let mut description = if name.contains(chip) {
            name
        } else {
            format!("{name} ({chip})")
        };
        if port.port_count > 1 {
            let _ = write!(description, ", port {}", port.port + 1);
        }
        serial_io::PortInfo {
            path: port.path,
            kind: serial_io::PortKind::Usb {
                vid: port.vendor_id,
                pid: port.product_id,
                serial_number: port.serial_number,
                manufacturer: port.manufacturer,
                product: port.product,
            },
            description: Some(description),
        }
    }

    /// Maps a plugin error from opening `path`.
    pub(super) fn open_error(error: NativeError, path: &str) -> serial_io::Error {
        match error {
            NativeError::UsbSerial { kind, message } => match kind {
                UsbSerialErrorKind::NotFound => serial_io::Error::NotFound(path.to_owned()),
                UsbSerialErrorKind::PermissionDenied => {
                    serial_io::Error::PermissionDenied(path.to_owned())
                }
                UsbSerialErrorKind::Busy => serial_io::Error::Busy(path.to_owned()),
                UsbSerialErrorKind::TimedOut => serial_io::Error::WriteTimeout,
                UsbSerialErrorKind::Unsupported
                | UsbSerialErrorKind::Closed
                | UsbSerialErrorKind::Other => serial_io::Error::Port(message),
            },
            NativeError::Unsupported => {
                serial_io::Error::Unsupported("USB serial is not available on this device")
            }
            NativeError::Native(message) => serial_io::Error::Port(message),
        }
    }

    /// Maps a plugin error from an open session to the I/O error the session expects.
    pub(super) fn io_error(error: NativeError) -> io::Error {
        let kind = match &error {
            NativeError::UsbSerial { kind, .. } => match kind {
                UsbSerialErrorKind::TimedOut => io::ErrorKind::TimedOut,
                UsbSerialErrorKind::Unsupported => io::ErrorKind::Unsupported,
                UsbSerialErrorKind::NotFound | UsbSerialErrorKind::Closed => {
                    io::ErrorKind::NotConnected
                }
                UsbSerialErrorKind::PermissionDenied => io::ErrorKind::PermissionDenied,
                UsbSerialErrorKind::Busy | UsbSerialErrorKind::Other => io::ErrorKind::Other,
            },
            NativeError::Unsupported => io::ErrorKind::Unsupported,
            NativeError::Native(_) => io::ErrorKind::Other,
        };
        io::Error::new(kind, error.to_string())
    }

    /// What a received plugin event means for [`serial_io::SerialTransport::read`].
    pub(super) fn read_result(event: Option<UsbSerialEvent>) -> io::Result<Option<Vec<u8>>> {
        match event {
            Some(UsbSerialEvent::Data(data)) => Ok(Some(data)),
            Some(UsbSerialEvent::Disconnected) | None => Ok(None),
            Some(UsbSerialEvent::Error(message)) => Err(io::Error::other(message)),
        }
    }

    /// Break duration for the plugin, in whole milliseconds (at least 1).
    pub(super) fn break_millis(duration: Duration) -> u32 {
        u32::try_from(duration.as_millis())
            .unwrap_or(u32::MAX)
            .max(1)
    }

    #[cfg(target_os = "android")]
    pub(super) async fn list_ports(
        app: &tauri::AppHandle,
    ) -> serial_io::Result<Vec<serial_io::PortInfo>> {
        let app = app.clone();
        let ports =
            tauri::async_runtime::spawn_blocking(move || app.mobile_services().usb_serial_list())
                .await
                .map_err(|_| serial_io::Error::Port("listing USB devices failed".to_owned()))?
                .map_err(|e| serial_io::Error::Port(e.to_string()))?;
        let mut ports: Vec<_> = ports.into_iter().map(port_info).collect();
        ports.sort_by(|a, b| a.path.cmp(&b.path));
        Ok(ports)
    }

    #[cfg(target_os = "android")]
    pub(super) async fn open(
        app: &tauri::AppHandle,
        path: &str,
        config: &serial_io::SerialConfig,
    ) -> serial_io::Result<(serial_io::Session, mpsc::Receiver<serial_io::Event>)> {
        config.validate()?;
        let settings = settings(*config);
        let (events, receiver) = mpsc::channel(READ_QUEUE);
        let opener = app.clone();
        let device = path.to_owned();
        // Blocks while the system asks the user for USB access.
        let handle = tauri::async_runtime::spawn_blocking(move || {
            opener
                .mobile_services()
                .usb_serial_open(&device, settings, move |event| {
                    // Runs on the plugin's reader thread, outside any async runtime: waiting
                    // for queue space here is the back-pressure. Fails at once after `close`
                    // dropped the receiver.
                    let _ = futures::executor::block_on(events.send(event));
                })
        })
        .await
        .map_err(|_| serial_io::Error::Port("opening the USB device failed".to_owned()))?
        .map_err(|e| open_error(e, path))?;
        let transport = UsbTransport {
            app: app.clone(),
            handle,
            events: Mutex::new(Some(receiver)),
            closed: AtomicBool::new(false),
        };
        serial_io::Session::from_transport(Box::new(transport))
    }

    /// An open USB serial port.
    #[cfg(target_os = "android")]
    #[derive(Debug)]
    struct UsbTransport {
        app: tauri::AppHandle,
        handle: u32,
        events: Mutex<Option<mpsc::Receiver<UsbSerialEvent>>>,
        closed: AtomicBool,
    }

    #[cfg(target_os = "android")]
    impl UsbTransport {
        /// Runs a plugin call on a blocking thread (plugin calls wait for the Kotlin side).
        async fn call(
            &self,
            f: impl FnOnce(&MobileServices<tauri::Wry>, u32) -> tauri_plugin_termwire_mobile::Result<()>
            + Send
            + 'static,
        ) -> io::Result<()> {
            let app = self.app.clone();
            let handle = self.handle;
            tauri::async_runtime::spawn_blocking(move || f(app.mobile_services(), handle))
                .await
                .map_err(|e| io::Error::other(e.to_string()))?
                .map_err(io_error)
        }
    }

    #[cfg(target_os = "android")]
    #[async_trait::async_trait]
    impl serial_io::SerialTransport for UsbTransport {
        async fn read(&self) -> io::Result<Option<Vec<u8>>> {
            let mut events = self.events.lock().await;
            match events.as_mut() {
                Some(receiver) => read_result(receiver.recv().await),
                None => Ok(None),
            }
        }

        async fn write(&self, data: &[u8]) -> io::Result<()> {
            let data = data.to_vec();
            self.call(move |s, h| s.usb_serial_write(h, &data)).await
        }

        async fn send_break(&self, duration: Duration) -> io::Result<()> {
            let millis = break_millis(duration);
            self.call(move |s, h| s.usb_serial_break(h, millis)).await
        }

        async fn set_dtr(&self, level: bool) -> io::Result<()> {
            self.call(move |s, h| s.usb_serial_set_lines(h, Some(level), None))
                .await
        }

        async fn set_rts(&self, level: bool) -> io::Result<()> {
            self.call(move |s, h| s.usb_serial_set_lines(h, None, Some(level)))
                .await
        }

        async fn close(&self) -> io::Result<()> {
            // Dropping the queue first unblocks a reader thread waiting for space, so the
            // plugin can stop it.
            drop(self.events.lock().await.take());
            if self.closed.swap(true, Ordering::AcqRel) {
                return Ok(());
            }
            self.call(MobileServices::usb_serial_close).await
        }
    }
}

#[cfg(test)]
#[allow(clippy::unwrap_used)]
mod tests {
    use super::android::*;
    use std::time::Duration;
    use tauri_plugin_termwire_mobile::{
        Error as NativeError, UsbFlowControl, UsbParity, UsbSerialErrorKind, UsbSerialEvent,
        UsbSerialPort,
    };

    fn port(product: Option<&str>, port: u32, port_count: u32) -> UsbSerialPort {
        UsbSerialPort {
            path: "/dev/bus/usb/001/002".to_owned(),
            vendor_id: 0x0403,
            product_id: 0x6001,
            manufacturer: Some("FTDI".to_owned()),
            product: product.map(str::to_owned),
            serial_number: None,
            driver: "ftdi".to_owned(),
            port,
            port_count,
        }
    }

    #[test]
    fn settings_follow_the_serial_config() {
        let config: serial_io::SerialConfig = serde_json::from_value(serde_json::json!({
            "baudRate": 9600, "dataBits": 7, "stopBits": 2, "parity": "even",
            "flowControl": "hardware"
        }))
        .unwrap();
        let s = settings(config);
        assert_eq!(s.baud_rate, 9600);
        assert_eq!(s.data_bits, 7);
        assert_eq!(s.stop_bits, 2);
        assert_eq!(s.parity, UsbParity::Even);
        assert_eq!(s.flow_control, UsbFlowControl::Hardware);
        assert_eq!(
            serde_json::to_value(s).unwrap(),
            serde_json::json!({
                "baudRate": 9600, "dataBits": 7, "stopBits": 2, "parity": "even",
                "flowControl": "hardware"
            })
        );
    }

    #[test]
    fn port_descriptions_name_the_chip_and_port() {
        let single = port_info(port(Some("FT232R USB UART"), 0, 1));
        assert_eq!(single.path, "/dev/bus/usb/001/002");
        assert_eq!(single.description.as_deref(), Some("FTDI FT232R USB UART"));
        let dual = port_info(port(Some("Dual RS232-HS"), 1, 2));
        assert_eq!(
            dual.description.as_deref(),
            Some("FTDI Dual RS232-HS, port 2")
        );
        let mut acm = port(None, 0, 1);
        acm.manufacturer = None;
        acm.driver = "cdc-acm".to_owned();
        assert_eq!(
            port_info(acm).description.as_deref(),
            Some("USB serial adapter (USB CDC-ACM)")
        );
        assert!(matches!(
            single.kind,
            serial_io::PortKind::Usb {
                vid: 0x0403,
                pid: 0x6001,
                ..
            }
        ));
    }

    fn usb(kind: UsbSerialErrorKind) -> NativeError {
        NativeError::UsbSerial {
            kind,
            message: "boom".to_owned(),
        }
    }

    #[test]
    fn open_errors_map_to_serial_errors() {
        let path = "/dev/bus/usb/001/002";
        assert!(matches!(
            open_error(usb(UsbSerialErrorKind::PermissionDenied), path),
            serial_io::Error::PermissionDenied(p) if p == path
        ));
        assert!(matches!(
            open_error(usb(UsbSerialErrorKind::NotFound), path),
            serial_io::Error::NotFound(_)
        ));
        assert!(matches!(
            open_error(usb(UsbSerialErrorKind::Busy), path),
            serial_io::Error::Busy(_)
        ));
        assert!(matches!(
            open_error(usb(UsbSerialErrorKind::Unsupported), path),
            serial_io::Error::Port(m) if m == "boom"
        ));
    }

    #[test]
    fn session_errors_map_to_io_kinds() {
        assert_eq!(
            io_error(usb(UsbSerialErrorKind::TimedOut)).kind(),
            std::io::ErrorKind::TimedOut
        );
        assert_eq!(
            io_error(usb(UsbSerialErrorKind::Closed)).kind(),
            std::io::ErrorKind::NotConnected
        );
        assert_eq!(
            io_error(NativeError::Unsupported).kind(),
            std::io::ErrorKind::Unsupported
        );
    }

    #[test]
    fn events_become_reads() {
        assert_eq!(
            read_result(Some(UsbSerialEvent::Data(vec![1, 2]))).unwrap(),
            Some(vec![1, 2])
        );
        assert_eq!(
            read_result(Some(UsbSerialEvent::Disconnected)).unwrap(),
            None
        );
        assert_eq!(read_result(None).unwrap(), None);
        assert!(read_result(Some(UsbSerialEvent::Error("x".to_owned()))).is_err());
    }

    #[test]
    fn break_durations_round_to_milliseconds() {
        assert_eq!(break_millis(Duration::from_millis(250)), 250);
        assert_eq!(break_millis(Duration::from_micros(10)), 1);
    }
}
