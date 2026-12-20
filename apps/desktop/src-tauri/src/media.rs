// SPDX-License-Identifier: GPL-3.0-or-later
//! The `twfile:` URI scheme: lets the webview load images, audio, video and PDFs from any file
//! source (this device, a saved host, a terminal session's SFTP channel) with HTTP range
//! requests, so media plays and seeks without being copied first.
//!
//! The UI never puts a path into a URL. It asks for a token with [`media_token`] (bound to one
//! source and path, random 128 bits, at most [`MAX_TOKENS`] alive, all dropped on vault lock)
//! and loads `twfile://localhost/<token>/<name>` (`http://twfile.localhost/…` on Windows and
//! Android). Responses carry `nosniff` and a sandboxing CSP, and markup types are served as
//! plain text, so nothing loaded this way can run script.

use crate::commands::files::{FilesState, FsSource, map_fs};
use crate::error::{CmdError, CmdResult};
use parking_lot::Mutex;
use std::collections::VecDeque;
use tauri::http::{Request, Response, StatusCode, header};
use tauri::{AppHandle, Manager, State, UriSchemeContext, UriSchemeResponder};

/// The scheme's name.
pub const SCHEME: &str = "twfile";
/// Most tokens kept; the oldest is dropped beyond this.
const MAX_TOKENS: usize = 512;
/// Most bytes sent for one range request (the browser asks for the rest as it plays).
const MAX_CHUNK: u64 = 8 * 1024 * 1024;
/// Most bytes sent for a request without a range (whole images).
const MAX_WHOLE: u64 = 128 * 1024 * 1024;

/// Tokens handed out by [`media_token`].
#[derive(Default)]
pub struct MediaState {
    tokens: Mutex<VecDeque<(String, FsSource, String)>>,
}

impl MediaState {
    fn issue(&self, source: FsSource, path: String) -> CmdResult<String> {
        let mut bytes = [0u8; 16];
        getrandom::fill(&mut bytes)
            .map_err(|e| CmdError::internal(format!("os rng failure: {e}")))?;
        let token = bytes.iter().fold(String::with_capacity(32), |mut s, b| {
            use std::fmt::Write as _;
            let _ = write!(s, "{b:02x}");
            s
        });
        let mut tokens = self.tokens.lock();
        if tokens.len() >= MAX_TOKENS {
            tokens.pop_front();
        }
        tokens.push_back((token.clone(), source, path));
        Ok(token)
    }

    fn lookup(&self, token: &str) -> Option<(FsSource, String)> {
        self.tokens
            .lock()
            .iter()
            .find(|(t, _, _)| t == token)
            .map(|(_, s, p)| (s.clone(), p.clone()))
    }

    /// Forgets every token (on vault lock).
    pub fn reset(&self) {
        self.tokens.lock().clear();
    }
}

/// A token the webview can load `path` with through the `twfile:` scheme.
#[tauri::command]
#[specta::specta]
pub fn media_token(
    media: State<'_, MediaState>,
    source: FsSource,
    path: String,
) -> CmdResult<String> {
    media.issue(source, path)
}

/// The MIME type served for a file name.
pub fn mime_for(name: &str) -> &'static str {
    let ext = name
        .rsplit_once('.')
        .map(|(_, e)| e.to_ascii_lowercase())
        .unwrap_or_default();
    match ext.as_str() {
        "png" => "image/png",
        "jpg" | "jpeg" | "jfif" | "pjpeg" | "pjp" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "avif" => "image/avif",
        "bmp" => "image/bmp",
        "ico" | "cur" => "image/x-icon",
        "svg" | "svgz" => "image/svg+xml",
        "apng" => "image/apng",
        "tif" | "tiff" => "image/tiff",
        "mp4" | "m4v" => "video/mp4",
        "webm" => "video/webm",
        "mov" => "video/quicktime",
        "ogv" => "video/ogg",
        "mkv" => "video/x-matroska",
        "mp3" => "audio/mpeg",
        "m4a" | "aac" => "audio/mp4",
        "wav" => "audio/wav",
        "ogg" | "oga" => "audio/ogg",
        "opus" => "audio/opus",
        "flac" => "audio/flac",
        "weba" => "audio/webm",
        "pdf" => "application/pdf",
        "woff" => "font/woff",
        "woff2" => "font/woff2",
        "ttf" => "font/ttf",
        "otf" => "font/otf",
        // HTML, XML, scripts and everything else: never something the webview runs.
        _ => "application/octet-stream",
    }
}

/// The byte range (`start..=end`) a `Range` header asks for in a file of `size` bytes; `None`
/// when it is malformed or cannot be satisfied.
fn parse_range(value: &str, size: u64) -> Option<(u64, u64)> {
    let spec = value.trim().strip_prefix("bytes=")?;
    // Only the first range of a multi-range request is served.
    let first = spec.split(',').next()?.trim();
    let (a, b) = first.split_once('-')?;
    if size == 0 {
        return None;
    }
    let (start, end) = if a.is_empty() {
        let n: u64 = b.parse().ok()?;
        if n == 0 {
            return None;
        }
        (size.saturating_sub(n), size - 1)
    } else {
        let start: u64 = a.parse().ok()?;
        let end = if b.is_empty() {
            size - 1
        } else {
            b.parse::<u64>().ok()?.min(size - 1)
        };
        (start, end)
    };
    (start <= end && start < size).then_some((start, end))
}

fn plain(status: StatusCode, message: &str) -> Response<Vec<u8>> {
    Response::builder()
        .status(status)
        .header(header::CONTENT_TYPE, "text/plain; charset=utf-8")
        .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
        .body(message.as_bytes().to_vec())
        .unwrap_or_default()
}

async fn serve(app: AppHandle, request: Request<Vec<u8>>) -> Response<Vec<u8>> {
    let Some(token) = request
        .uri()
        .path()
        .trim_start_matches('/')
        .split('/')
        .next()
        .map(str::to_owned)
    else {
        return plain(StatusCode::NOT_FOUND, "not found");
    };
    let Some((source, path)) = app.state::<MediaState>().lookup(&token) else {
        return plain(StatusCode::NOT_FOUND, "not found");
    };
    let fs: CmdResult<_> = app.state::<FilesState>().fs(&app, &source).await;
    let fs = match fs {
        Ok(fs) => fs,
        Err(e) => return plain(StatusCode::BAD_GATEWAY, &e.message),
    };
    let meta = match fs.stat(&path).await {
        Ok(m) => m,
        Err(e) => return plain(StatusCode::NOT_FOUND, &map_fs(e).message),
    };
    let size = meta.size;
    let range = request
        .headers()
        .get(header::RANGE)
        .and_then(|v| v.to_str().ok())
        .map(|v| parse_range(v, size));
    let (status, start, end) = match range {
        Some(None) => {
            return Response::builder()
                .status(StatusCode::RANGE_NOT_SATISFIABLE)
                .header(header::CONTENT_RANGE, format!("bytes */{size}"))
                .body(Vec::new())
                .unwrap_or_default();
        }
        Some(Some((start, end))) => (
            StatusCode::PARTIAL_CONTENT,
            start,
            end.min(start + MAX_CHUNK - 1),
        ),
        None if size > MAX_WHOLE => {
            return plain(StatusCode::PAYLOAD_TOO_LARGE, "file too large");
        }
        None => (StatusCode::OK, 0, size.saturating_sub(1)),
    };
    let body = if size == 0 {
        Vec::new()
    } else {
        match sftp_engine::read_range(&*fs, &path, start, end - start + 1).await {
            Ok(b) => b,
            Err(e) => return plain(StatusCode::BAD_GATEWAY, &map_fs(e).message),
        }
    };
    let name = fs.file_name(&path).unwrap_or_default();
    let mut res = Response::builder()
        .status(status)
        .header(header::CONTENT_TYPE, mime_for(&name))
        .header(header::ACCEPT_RANGES, "bytes")
        .header(header::CACHE_CONTROL, "no-store")
        .header(header::X_CONTENT_TYPE_OPTIONS, "nosniff")
        .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
        .header(
            header::CONTENT_SECURITY_POLICY,
            "default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; sandbox",
        );
    if status == StatusCode::PARTIAL_CONTENT {
        // The file shrank since it was looked at: none of the range is left.
        let Some(range) = content_range(start, body.len(), size) else {
            return Response::builder()
                .status(StatusCode::RANGE_NOT_SATISFIABLE)
                .header(header::CONTENT_RANGE, format!("bytes */{size}"))
                .body(Vec::new())
                .unwrap_or_default();
        };
        res = res.header(header::CONTENT_RANGE, range);
    }
    res.body(body).unwrap_or_default()
}

/// The `Content-Range` of `len` bytes read from `start` of a file of `size` bytes; `None`
/// when nothing was read.
fn content_range(start: u64, len: usize, size: u64) -> Option<String> {
    let last = start
        .checked_add(u64::try_from(len).ok()?)?
        .checked_sub(1)?;
    (len > 0).then(|| format!("bytes {start}-{last}/{size}"))
}

/// The `twfile:` protocol handler (registered on the app builder).
pub fn handle(
    ctx: UriSchemeContext<'_, tauri::Wry>,
    request: Request<Vec<u8>>,
    responder: UriSchemeResponder,
) {
    let app = ctx.app_handle().clone();
    tauri::async_runtime::spawn(async move {
        responder.respond(serve(app, request).await);
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_ranges() {
        assert_eq!(parse_range("bytes=0-", 100), Some((0, 99)));
        assert_eq!(parse_range("bytes=10-19", 100), Some((10, 19)));
        assert_eq!(parse_range("bytes=90-200", 100), Some((90, 99)));
        assert_eq!(parse_range("bytes=-10", 100), Some((90, 99)));
        assert_eq!(parse_range("bytes=-500", 100), Some((0, 99)));
        assert_eq!(parse_range("bytes=0-0, 5-9", 100), Some((0, 0)));
        assert_eq!(parse_range("bytes=100-", 100), None);
        assert_eq!(parse_range("bytes=20-10", 100), None);
        assert_eq!(parse_range("bytes=-0", 100), None);
        assert_eq!(parse_range("items=0-1", 100), None);
        assert_eq!(parse_range("bytes=0-", 0), None);
    }

    #[test]
    fn content_ranges_follow_what_was_read() {
        assert_eq!(
            content_range(10, 5, 100).as_deref(),
            Some("bytes 10-14/100")
        );
        assert_eq!(content_range(0, 1, 1).as_deref(), Some("bytes 0-0/1"));
        // The file was cut short between looking at it and reading it.
        assert_eq!(content_range(0, 0, 100), None);
        assert_eq!(content_range(50, 0, 100), None);
    }

    #[test]
    fn markup_is_never_served_as_markup() {
        assert_eq!(mime_for("a.PNG"), "image/png");
        assert_eq!(mime_for("clip.mp4"), "video/mp4");
        assert_eq!(mime_for("x.html"), "application/octet-stream");
        assert_eq!(mime_for("x.js"), "application/octet-stream");
        assert_eq!(mime_for("Makefile"), "application/octet-stream");
    }

    #[test]
    fn tokens_are_random_bounded_and_reset() {
        let m = MediaState::default();
        let a = m.issue(FsSource::Local, "/a".into()).expect("token");
        let b = m.issue(FsSource::Local, "/b".into()).expect("token");
        assert_ne!(a, b);
        assert_eq!(a.len(), 32);
        assert_eq!(m.lookup(&a).map(|(_, p)| p).as_deref(), Some("/a"));
        for i in 0..MAX_TOKENS {
            m.issue(FsSource::Local, format!("/{i}")).expect("token");
        }
        assert!(m.lookup(&a).is_none(), "oldest token dropped");
        m.reset();
        assert!(m.lookup(&b).is_none());
    }
}
