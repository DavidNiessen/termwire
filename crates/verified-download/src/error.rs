// SPDX-License-Identifier: GPL-3.0-or-later
//! The downloader's error type.

use std::io;

/// Convenience alias for results produced by this crate.
pub type Result<T, E = Error> = std::result::Result<T, E>;

/// Everything that can go wrong while downloading and verifying a file.
#[derive(Debug, thiserror::Error)]
#[non_exhaustive]
pub enum Error {
    /// Another download of the same file is already running (its `.part` file is locked).
    #[error("another download of `{0}` is already in progress")]
    Busy(String),

    /// A URL was rejected by the download policy (scheme, host, port or credentials).
    #[error("refusing to fetch {url}: {reason}")]
    DisallowedUrl {
        /// The offending URL (redirect target or initial URL), without query and fragment.
        url: String,
        /// Human readable reason.
        reason: &'static str,
    },

    /// The server redirected more often than allowed.
    #[error("too many redirects")]
    TooManyRedirects,

    /// The server answered with an unexpected HTTP status.
    #[error("unexpected HTTP status {status} from {url}")]
    HttpStatus {
        /// The status code.
        status: u16,
        /// The URL that produced it.
        url: String,
    },

    /// The server sent a response the downloader cannot use (bad `Content-Range`, missing
    /// `Location`, …).
    #[error("invalid server response: {0}")]
    Protocol(String),

    /// Transport-level failure (DNS, TLS, connection reset, timeout, …).
    #[error("network error: {0}")]
    Network(#[source] reqwest::Error),

    /// The downloaded data does not have the pinned size.
    #[error("size mismatch: expected {expected} bytes, got {actual}")]
    SizeMismatch {
        /// The pinned size.
        expected: u64,
        /// Size received or found on disk.
        actual: u64,
    },

    /// The download ended early; the partial file is kept so it can be resumed.
    #[error("download incomplete: {received} of {expected} bytes")]
    Incomplete {
        /// Bytes on disk.
        received: u64,
        /// Bytes expected.
        expected: u64,
    },

    /// The downloaded data does not have the pinned SHA-256. The file has been deleted.
    #[error("SHA-256 mismatch: expected {expected}, got {actual}")]
    HashMismatch {
        /// The pinned digest (lowercase hex).
        expected: String,
        /// Digest of the received data (lowercase hex).
        actual: String,
    },

    /// Not enough free space in the destination directory.
    #[error("not enough disk space: {required} bytes needed, {available} available")]
    InsufficientDiskSpace {
        /// Bytes still to be written (plus a safety margin).
        required: u64,
        /// Bytes available to this user.
        available: u64,
    },

    /// The operation was cancelled through its cancellation token.
    #[error("cancelled")]
    Cancelled,

    /// The request itself is unusable (for example a malformed digest).
    #[error("invalid request: {0}")]
    InvalidRequest(&'static str),

    /// Local file system error.
    #[error(transparent)]
    Io(#[from] io::Error),
}

impl From<reqwest::Error> for Error {
    fn from(e: reqwest::Error) -> Self {
        Self::Network(e)
    }
}
