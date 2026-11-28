// SPDX-License-Identifier: GPL-3.0-or-later
//! The Linux TPM character device as a [`Transport`].
//!
//! The kernel driver expects one complete command per `write(2)` and returns the whole
//! response from the next `read(2)`.

use std::fs::{File, OpenOptions};
use std::io::{ErrorKind, Read as _, Write as _};
use std::path::{Path, PathBuf};

use super::Transport;
use super::marshal::MAX_RESPONSE;
use crate::error::{Error, Result};

/// Opens the kernel resource manager, or the raw device (which only allows one open file
/// at a time and has no resource management) when there is none.
pub(super) fn open_default() -> Result<DeviceTransport> {
    open(&[PathBuf::from("/dev/tpmrm0"), PathBuf::from("/dev/tpm0")])
}

pub(super) struct DeviceTransport {
    file: File,
    path: PathBuf,
}

impl DeviceTransport {
    fn io_error(&self, op: &str, e: &std::io::Error) -> Error {
        Error::Platform(format!("{op} {} failed: {e}", self.path.display()))
    }
}

impl Transport for DeviceTransport {
    fn transact(&mut self, command: &[u8]) -> Result<Vec<u8>> {
        let written = loop {
            match self.file.write(command) {
                Err(e) if e.kind() == ErrorKind::Interrupted => {}
                result => break result.map_err(|e| self.io_error("writing to", &e))?,
            }
        };
        if written != command.len() {
            return Err(Error::Platform(format!(
                "short write to {}",
                self.path.display()
            )));
        }
        let mut buf = vec![0u8; MAX_RESPONSE];
        let read = loop {
            match self.file.read(&mut buf) {
                Err(e) if e.kind() == ErrorKind::Interrupted => {}
                result => break result.map_err(|e| self.io_error("reading from", &e))?,
            }
        };
        buf.truncate(read);
        Ok(buf)
    }
}

/// Opens the first of `paths` that exists.
///
/// Errors distinguish a missing TPM from a device the user may not open, so the message
/// tells them what to fix.
pub(super) fn open(paths: &[PathBuf]) -> Result<DeviceTransport> {
    let mut first_error: Option<Error> = None;
    for path in paths {
        match OpenOptions::new().read(true).write(true).open(path) {
            Ok(file) => {
                return Ok(DeviceTransport {
                    file,
                    path: path.clone(),
                });
            }
            Err(e) if e.kind() == ErrorKind::NotFound => {}
            Err(e) => {
                first_error.get_or_insert_with(|| open_error(path, &e));
            }
        }
    }
    Err(first_error.unwrap_or(Error::Unsupported(
        "no TPM 2.0 found (/dev/tpmrm0 and /dev/tpm0 do not exist); enable the TPM \
         (fTPM / Intel PTT) in the firmware settings",
    )))
}

fn open_error(path: &Path, e: &std::io::Error) -> Error {
    let path = path.display();
    match e.kind() {
        ErrorKind::PermissionDenied => Error::Platform(format!(
            "permission denied opening {path}; add your user to the `tss` group \
             (sudo usermod -aG tss $USER, then log out and back in) or install a udev rule \
             such as KERNEL==\"tpmrm[0-9]*\", GROUP=\"tss\", MODE=\"0660\""
        )),
        // The raw device allows only one open file at a time.
        _ if e.raw_os_error() == Some(16) => Error::Platform(format!(
            "{path} is in use by another program (for example tpm2-abrmd)"
        )),
        _ => Error::Platform(format!("cannot open {path}: {e}")),
    }
}
