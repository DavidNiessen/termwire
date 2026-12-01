// SPDX-License-Identifier: GPL-3.0-or-later
//! Keeps reading the network while russh is busy writing to it.
//!
//! russh's session loop does not read from the stream while it writes to it: after handling
//! an event it waits until every queued packet has been written. A peer that works the same
//! way (russh's own server does) stops reading too while its writes are blocked. Once the
//! data in flight in both directions outgrows the socket buffers, both ends wait for the
//! other to read and the connection stalls until an inactivity timeout ends it. SSH flow
//! control does not prevent this: a channel window (2 MiB by default) can be larger than the
//! socket buffers, as it is on macOS loopback connections.
//!
//! [`decouple`] puts in-memory buffers between russh and the stream, and a separate task
//! moves the bytes. That task keeps reading the network while russh is blocked writing, so
//! the peer can always finish its writes and get back to reading ours. The inbound buffer
//! only has to hold what the peer may send before we process it and grant more window: at
//! most [`WINDOW`] per busy channel.

use std::io;
use std::pin::Pin;
use std::sync::{Arc, Mutex, PoisonError};
use std::task::{Context, Poll, ready};
use tokio::io::{AsyncRead, AsyncWrite, AsyncWriteExt, BufReader, DuplexStream, ReadBuf};

/// The receive window each channel advertises (russh's default, set explicitly because the
/// buffer size depends on it).
pub(crate) const WINDOW: u32 = 2 * 1024 * 1024;

/// The most bytes buffered in each direction: the windows of two busy channels.
const BUFFER: usize = 2 * WINDOW as usize;

/// Read size of the pump.
const CHUNK: usize = 64 * 1024;

/// Why the pump stopped, reported to russh in place of a plain end of stream.
type Failure = Arc<Mutex<Option<(io::ErrorKind, String)>>>;

/// The stream russh talks to; a background task copies it to and from the real stream.
#[derive(Debug)]
pub(crate) struct Transport {
    io: DuplexStream,
    failure: Failure,
}

/// Wraps `stream` so that it is read even while russh is blocked writing to it. The pump
/// ends when russh closes or drops the returned stream, or when the network fails.
pub(crate) fn decouple<S>(stream: S) -> Transport
where
    S: AsyncRead + AsyncWrite + Send + 'static,
{
    let (io, pump_end) = tokio::io::duplex(BUFFER);
    let failure = Failure::default();
    tokio::spawn(pump(stream, pump_end, failure.clone()));
    Transport { io, failure }
}

async fn pump<S>(stream: S, russh: DuplexStream, failure: Failure)
where
    S: AsyncRead + AsyncWrite + Send + 'static,
{
    let (net_read, mut net_write) = tokio::io::split(stream);
    let (russh_read, mut russh_write) = tokio::io::split(russh);
    let record = |e: io::Error| {
        let mut f = failure.lock().unwrap_or_else(PoisonError::into_inner);
        f.get_or_insert((e.kind(), e.to_string()));
    };
    // russh → network. russh closes its end when the session is over.
    let outbound = async {
        let mut from = BufReader::with_capacity(CHUNK, russh_read);
        if let Err(e) = tokio::io::copy_buf(&mut from, &mut net_write).await {
            record(e);
            return;
        }
        let _ = net_write.shutdown().await;
    };
    // network → russh. When it ends, russh sees the end (or the error) and closes the
    // session, which ends `outbound`.
    let inbound = async {
        let mut from = BufReader::with_capacity(CHUNK, net_read);
        if let Err(e) = tokio::io::copy_buf(&mut from, &mut russh_write).await {
            record(e);
        }
        let _ = russh_write.shutdown().await;
        std::future::pending::<()>().await;
    };
    tokio::select! {
        () = outbound => {}
        () = inbound => {}
    }
}

impl Transport {
    fn failure(&self) -> Option<io::Error> {
        let f = self.failure.lock().unwrap_or_else(PoisonError::into_inner);
        f.as_ref()
            .map(|(kind, msg)| io::Error::new(*kind, msg.clone()))
    }
}

impl AsyncRead for Transport {
    fn poll_read(
        self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        buf: &mut ReadBuf<'_>,
    ) -> Poll<io::Result<()>> {
        let this = self.get_mut();
        let before = buf.filled().len();
        ready!(Pin::new(&mut this.io).poll_read(cx, buf))?;
        if buf.filled().len() == before && buf.remaining() > 0 {
            // End of stream: report why the network side stopped, if it failed.
            if let Some(e) = this.failure() {
                return Poll::Ready(Err(e));
            }
        }
        Poll::Ready(Ok(()))
    }
}

impl AsyncWrite for Transport {
    fn poll_write(
        self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        buf: &[u8],
    ) -> Poll<io::Result<usize>> {
        let this = self.get_mut();
        let r = ready!(Pin::new(&mut this.io).poll_write(cx, buf));
        Poll::Ready(r.map_err(|e| this.failure().unwrap_or(e)))
    }

    fn poll_flush(self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<io::Result<()>> {
        Pin::new(&mut self.get_mut().io).poll_flush(cx)
    }

    fn poll_shutdown(self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<io::Result<()>> {
        Pin::new(&mut self.get_mut().io).poll_shutdown(cx)
    }
}

#[cfg(test)]
mod tests {
    #![allow(clippy::unwrap_used)]

    use super::*;
    use tokio::io::AsyncReadExt;

    #[tokio::test]
    async fn copies_both_ways_and_propagates_eof() {
        let (near, mut far) = tokio::io::duplex(16);
        let mut t = decouple(near);
        t.write_all(b"hello").await.unwrap();
        let mut got = [0u8; 5];
        far.read_exact(&mut got).await.unwrap();
        assert_eq!(&got, b"hello");
        far.write_all(b"world").await.unwrap();
        drop(far);
        let mut back = Vec::new();
        t.read_to_end(&mut back).await.unwrap();
        assert_eq!(back, b"world");
    }

    #[tokio::test]
    async fn keeps_reading_while_the_network_does_not_take_writes() {
        // The peer neither reads nor accepts more than 16 bytes, yet everything it sends
        // reaches russh's side, which is what lets a peer like russh finish its writes.
        let (near, mut far) = tokio::io::duplex(16);
        let mut t = decouple(near);
        t.write_all(&vec![0u8; 64 * 1024]).await.unwrap();
        far.write_all(&vec![1u8; 256 * 1024]).await.unwrap();
        let mut got = vec![0u8; 256 * 1024];
        t.read_exact(&mut got).await.unwrap();
        assert!(got.iter().all(|&b| b == 1));
    }

    #[tokio::test]
    async fn closing_russh_side_closes_the_network() {
        let (near, mut far) = tokio::io::duplex(16);
        let mut t = decouple(near);
        t.shutdown().await.unwrap();
        drop(t);
        let mut rest = Vec::new();
        far.read_to_end(&mut rest).await.unwrap();
        assert!(rest.is_empty());
    }
}
