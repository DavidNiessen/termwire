// SPDX-License-Identifier: GPL-3.0-or-later
//! Local terminal sessions that outlive the app.
//!
//! A session host is a small process of the app (`termwire session-host`) that owns the
//! pseudo terminals of local terminals. It runs detached from the app, so the shells in it
//! keep running when the app quits, crashes or updates itself, and the app attaches to them
//! again on its next start, with their screen as it is now. The host exits on its own once
//! it has had no sessions for a while.
//!
//! * [`proto`]: the length-prefixed wire protocol (hello and version negotiation, requests,
//!   replies, events, terminal data), with bounded sizes and a sans-IO decoder.
//! * [`screen`]: a session's screen kept from its output (a VT state with scrollback), drawn
//!   again for a terminal that attaches, plus what the shell and its programs told.
//! * [`server`]: the host itself, over any stream the app's transport accepts (a Unix socket
//!   or a named pipe, checked by the app).
//! * [`client`]: the app's side of a connection.
//!
//! The host never sees the vault or its secrets: it gets the program, environment and size of
//! each session, the shell integration nonce, the program resume token and a small document
//! of the app's own (the tab's label and owner), and serves them only to clients that present
//! the access token, as the same user.

#![forbid(unsafe_code)]

pub mod client;
pub mod proto;
pub mod screen;
#[cfg(feature = "host")]
pub mod server;

pub use client::{Client, ClientError, HostEvent};
pub use proto::{CreateSpec, ResumeProgram, SessionId, SessionInfo};
#[cfg(feature = "host")]
pub use server::{HostConfig, Listener, serve};
