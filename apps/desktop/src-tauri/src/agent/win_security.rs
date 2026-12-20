// SPDX-License-Identifier: GPL-3.0-or-later
//! Windows security for the agent and session host pipes: the current user's SID (which names
//! the pipes), a DACL that admits only that user, and checks of who serves a pipe before a
//! client sends its token to it, and of who connected to one.
//!
//! All `unsafe` in this crate is in this file: Win32 calls whose buffers and handles are owned
//! by the small wrappers below.
#![allow(unsafe_code)]

use std::io;
use std::os::windows::io::RawHandle;

use tokio::net::windows::named_pipe::{NamedPipeServer, ServerOptions};
use windows::Win32::Foundation::{CloseHandle, HANDLE, HLOCAL, LocalFree};
use windows::Win32::Security::Authorization::{
    ConvertSidToStringSidW, ConvertStringSecurityDescriptorToSecurityDescriptorW, SDDL_REVISION_1,
};
use windows::Win32::Security::{
    EqualSid, GetTokenInformation, PSECURITY_DESCRIPTOR, PSID, SECURITY_ATTRIBUTES, TOKEN_QUERY,
    TOKEN_USER, TokenUser,
};
use windows::Win32::System::Pipes::{GetNamedPipeClientProcessId, GetNamedPipeServerProcessId};
use windows::Win32::System::Threading::{
    GetCurrentProcess, OpenProcess, OpenProcessToken, PROCESS_QUERY_LIMITED_INFORMATION,
};
use windows::core::{PCWSTR, PWSTR};

fn win(e: &windows::core::Error) -> io::Error {
    io::Error::other(format!("{} ({:#x})", e.message(), e.code().0))
}

/// A handle closed on drop.
struct Owned(HANDLE);

impl Drop for Owned {
    fn drop(&mut self) {
        // SAFETY: the handle was opened by us and is closed exactly once.
        let _ = unsafe { CloseHandle(self.0) };
    }
}

/// The user a process runs as (`TokenUser`), in the buffer `GetTokenInformation` filled.
struct UserSid {
    // u64 keeps the TOKEN_USER (which starts with a pointer) aligned.
    buf: Vec<u64>,
}

impl UserSid {
    fn of_process(process: HANDLE) -> io::Result<Self> {
        let mut token = HANDLE::default();
        // SAFETY: `token` is a valid out pointer; the handle is closed by `Owned`.
        unsafe { OpenProcessToken(process, TOKEN_QUERY, &raw mut token) }.map_err(|e| win(&e))?;
        let token = Owned(token);
        let mut len = 0u32;
        // The first call only reports the size (and fails with ERROR_INSUFFICIENT_BUFFER).
        // SAFETY: no buffer is passed; `len` is a valid out pointer.
        let _ = unsafe { GetTokenInformation(token.0, TokenUser, None, 0, &raw mut len) };
        if (len as usize) < size_of::<TOKEN_USER>() {
            return Err(io::Error::other("the process token has no user"));
        }
        let mut buf = vec![0u64; (len as usize).div_ceil(8)];
        // SAFETY: `buf` holds at least `len` writable bytes.
        unsafe {
            GetTokenInformation(
                token.0,
                TokenUser,
                Some(buf.as_mut_ptr().cast()),
                len,
                &raw mut len,
            )
        }
        .map_err(|e| win(&e))?;
        Ok(Self { buf })
    }

    fn current() -> io::Result<Self> {
        // SAFETY: returns a pseudo handle that needs no closing.
        Self::of_process(unsafe { GetCurrentProcess() })
    }

    fn psid(&self) -> PSID {
        // SAFETY: `buf` holds the TOKEN_USER written by GetTokenInformation; its SID pointer
        // points into `buf`, which lives as long as `self`.
        unsafe { (*self.buf.as_ptr().cast::<TOKEN_USER>()).User.Sid }
    }

    fn string(&self) -> io::Result<String> {
        let mut s = PWSTR::null();
        // SAFETY: the SID is valid (see `psid`); `s` is freed with LocalFree below.
        unsafe { ConvertSidToStringSidW(self.psid(), &raw mut s) }.map_err(|e| win(&e))?;
        // SAFETY: `s` is a NUL-terminated string allocated by ConvertSidToStringSidW.
        let out = unsafe { s.to_string() }.map_err(io::Error::other);
        // SAFETY: allocated by ConvertSidToStringSidW with LocalAlloc; freed once.
        let _ = unsafe { LocalFree(Some(HLOCAL(s.0.cast()))) };
        out
    }

    fn same_user(&self, other: &Self) -> bool {
        // SAFETY: both SIDs are valid for the duration of the call.
        unsafe { EqualSid(self.psid(), other.psid()) }.is_ok()
    }
}

/// The current user's SID as a string (`S-1-5-21-…`).
pub fn current_user_sid() -> io::Result<String> {
    UserSid::current()?.string()
}

/// Whether the process serving the pipe that `client` is connected to runs as the current
/// user. Errors (e.g. no access to that process) count as "no" for the caller.
pub fn served_by_current_user(client: RawHandle) -> io::Result<bool> {
    let mut pid = 0u32;
    // SAFETY: `client` is an open pipe handle owned by the caller; `pid` is an out pointer.
    unsafe { GetNamedPipeServerProcessId(HANDLE(client), &raw mut pid) }.map_err(|e| win(&e))?;
    // SAFETY: opens a handle that `Owned` closes.
    let process = Owned(
        unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid) }
            .map_err(|e| win(&e))?,
    );
    Ok(UserSid::of_process(process.0)?.same_user(&UserSid::current()?))
}

/// Whether the process connected to the pipe instance `server` runs as the current user.
/// Errors count as "no" for the caller.
pub fn client_is_current_user(server: RawHandle) -> io::Result<bool> {
    let mut pid = 0u32;
    // SAFETY: `server` is an open pipe handle owned by the caller; `pid` is an out pointer.
    unsafe { GetNamedPipeClientProcessId(HANDLE(server), &raw mut pid) }.map_err(|e| win(&e))?;
    // SAFETY: opens a handle that `Owned` closes.
    let process = Owned(
        unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid) }
            .map_err(|e| win(&e))?,
    );
    Ok(UserSid::of_process(process.0)?.same_user(&UserSid::current()?))
}

/// Security attributes for a pipe: a protected DACL that gives the current user (and
/// SYSTEM) access and nobody else.
pub struct PipeSecurity {
    descriptor: PSECURITY_DESCRIPTOR,
    attributes: SECURITY_ATTRIBUTES,
}

// SAFETY: the descriptor is heap memory owned by this value, without thread affinity; it is
// only read by CreateNamedPipe.
unsafe impl Send for PipeSecurity {}
unsafe impl Sync for PipeSecurity {}

impl PipeSecurity {
    pub fn current_user() -> io::Result<Self> {
        let sid = current_user_sid()?;
        let sddl: Vec<u16> = format!("D:P(A;;GA;;;{sid})(A;;GA;;;SY)")
            .encode_utf16()
            .chain(Some(0))
            .collect();
        let mut descriptor = PSECURITY_DESCRIPTOR(std::ptr::null_mut());
        // SAFETY: `sddl` is NUL-terminated; the descriptor is freed on drop.
        unsafe {
            ConvertStringSecurityDescriptorToSecurityDescriptorW(
                PCWSTR(sddl.as_ptr()),
                SDDL_REVISION_1,
                &raw mut descriptor,
                None,
            )
        }
        .map_err(|e| win(&e))?;
        Ok(Self {
            descriptor,
            attributes: SECURITY_ATTRIBUTES {
                nLength: u32::try_from(size_of::<SECURITY_ATTRIBUTES>()).unwrap_or(u32::MAX),
                lpSecurityDescriptor: descriptor.0,
                bInheritHandle: false.into(),
            },
        })
    }

    /// Creates a pipe instance with these attributes.
    pub fn create(&mut self, options: &ServerOptions, name: &str) -> io::Result<NamedPipeServer> {
        // SAFETY: the attributes and the descriptor they point to outlive the call.
        unsafe {
            options.create_with_security_attributes_raw(name, (&raw mut self.attributes).cast())
        }
    }
}

/// The accept loop of a pipe server: waits for the next client on `server` (an instance of
/// pipe `name`) and returns its instance, leaving a fresh one waiting in `server`. Never
/// fails, so a listener never stops: a client that opened the instance and closed it again
/// before it was waited for (`ERROR_NO_DATA`) leaves an instance that takes no client until
/// it is disconnected, and an instance that cannot be created now is retried.
///
/// The fresh instance is always created before the last one goes away, so the pipe's name
/// never lapses for another process to take.
pub async fn accept(
    security: &mut PipeSecurity,
    server: &mut NamedPipeServer,
    name: &str,
) -> NamedPipeServer {
    loop {
        match server.connect().await {
            Ok(()) => {
                let fresh = create_retrying(security, name).await;
                return std::mem::replace(server, fresh);
            }
            Err(e) => {
                log::debug!("a pipe client went away before it was accepted: {e}");
                if server.disconnect().is_err() {
                    *server = create_retrying(security, name).await;
                }
                tokio::time::sleep(RETRY).await;
            }
        }
    }
}

const RETRY: std::time::Duration = std::time::Duration::from_millis(50);
const MAX_RETRY: std::time::Duration = std::time::Duration::from_secs(5);

/// Another instance of pipe `name`, retried (with growing pauses) until it can be created.
async fn create_retrying(security: &mut PipeSecurity, name: &str) -> NamedPipeServer {
    let mut pause = RETRY;
    loop {
        match security.create(ServerOptions::new().reject_remote_clients(true), name) {
            Ok(server) => return server,
            Err(e) => {
                log::warn!("cannot create another pipe instance, retrying: {e}");
                tokio::time::sleep(pause).await;
                pause = (pause * 2).min(MAX_RETRY);
            }
        }
    }
}

impl Drop for PipeSecurity {
    fn drop(&mut self) {
        // SAFETY: allocated by ConvertStringSecurityDescriptorToSecurityDescriptorW; freed once.
        let _ = unsafe { LocalFree(Some(HLOCAL(self.descriptor.0))) };
    }
}
