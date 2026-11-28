// SPDX-License-Identifier: GPL-3.0-or-later
//! Fuzzing entry points for the Git smart protocol and pack parsers (re-exported as
//! `sync::fuzzing`, feature `fuzzing`). Every input here comes from the remote server,
//! except the remote URL, which the user types.

use super::pack::index_pack;
use super::pktline;
use super::smart::{Reader, SshRemote, parse_report};
use std::future::Future;
use std::task::{Context, Poll, Waker};

/// Allocation limit while fuzzing packs: far above what a few KiB of input can legitimately
/// decompress to, far below libFuzzer's malloc limit.
const FUZZ_ALLOC_LIMIT: usize = 16 << 20;
/// The branch the push report is checked for.
const REFNAME: &str = "refs/heads/vaultport-sync";

/// Runs a future over in-memory I/O to completion. Such I/O never waits, so a few polls
/// suffice; `None` would mean it waited (and is ignored rather than reported).
fn run<F: Future>(future: F) -> Option<F::Output> {
    let mut future = std::pin::pin!(future);
    let mut cx = Context::from_waker(Waker::noop());
    for _ in 0..64 {
        if let Poll::Ready(out) = future.as_mut().poll(&mut cx) {
            return Some(out);
        }
    }
    None
}

/// pkt-line framing: the in-memory parser and the streaming reader.
pub fn pkt_lines(data: &[u8]) {
    let _ = pktline::parse_all(data);
    let mut r = data;
    let _ = run(async { while let Ok(Some(_)) = pktline::read(&mut r).await {} });
}

/// The ref advertisement a service sends when the connection starts.
pub fn advertisement(data: &[u8]) {
    let mut r = Reader::from_bytes(data.to_vec());
    let _ = run(r.advertisement());
}

/// Side-band data (fetch: after the negotiation replies; push: the nested report).
pub fn sideband(data: &[u8], after_negotiation: bool) {
    let mut r = Reader::from_bytes(data.to_vec());
    let _ = run(r.sideband(1 << 20, after_negotiation));
}

/// Negotiation replies followed by a raw pack (fetch without side-band).
pub fn raw_pack(data: &[u8]) {
    let mut r = Reader::from_bytes(data.to_vec());
    let _ = run(r.raw_pack(1 << 20));
}

/// The `report-status` response to a push, with or without side-band.
pub fn push_report(data: &[u8], sideband: bool) {
    let mut r = Reader::from_bytes(data.to_vec());
    if let Some(Ok(lines)) = run(r.report(sideband)) {
        let _ = parse_report(&lines, REFNAME);
    }
}

/// An SSH remote as entered by the user, and the service command built from it.
pub fn ssh_remote(text: &str) {
    if let Ok(remote) = SshRemote::parse(text) {
        let _ = remote.command(super::GitService::UploadPack);
    }
}

/// A received pack, verified and indexed without a repository. With `fix_trailer`, `data`
/// is the pack without its SHA-1 trailer, which is appended so that the fuzzer gets past
/// the checksum to entry decoding and delta resolution.
pub fn pack(data: &[u8], fix_trailer: bool) {
    if fix_trailer {
        let mut hasher = gix::hash::hasher(gix::hash::Kind::Sha1);
        hasher.update(data);
        let Ok(digest) = hasher.try_finalize() else {
            return;
        };
        let mut pack = data.to_vec();
        pack.extend_from_slice(digest.as_bytes());
        let _ = index_pack(&pack, None, FUZZ_ALLOC_LIMIT);
    } else {
        let _ = index_pack(data, None, FUZZ_ALLOC_LIMIT);
    }
}

#[cfg(test)]
mod tests {
    #![allow(clippy::unwrap_used)]
    use super::*;

    /// The entry points accept arbitrary input (smoke test; the fuzz targets do the rest).
    #[test]
    fn entry_points_accept_arbitrary_input() {
        let id = "1111111111111111111111111111111111111111";
        let mut adv = Vec::new();
        pktline::line(&mut adv, &format!("{id} HEAD\0report-status side-band-64k")).unwrap();
        pktline::flush(&mut adv);
        let mut report = Vec::new();
        pktline::line(&mut report, "unpack ok").unwrap();
        pktline::line(&mut report, &format!("ok {REFNAME}")).unwrap();
        pktline::flush(&mut report);
        let mut band = vec![1u8];
        band.extend_from_slice(&report);
        let mut sideband_report = Vec::new();
        pktline::encode(&mut sideband_report, &band).unwrap();
        pktline::flush(&mut sideband_report);
        let inputs: [&[u8]; 9] = [
            b"",
            b"0000",
            b"0004",
            b"fff0",
            b"0008NAK\nPACK\0\0\0\x02\0\0\0\0",
            b"PACK\0\0\0\x02\xff\xff\xff\xff",
            &adv,
            &report,
            &sideband_report,
        ];
        for data in inputs {
            pkt_lines(data);
            advertisement(data);
            sideband(data, false);
            sideband(data, true);
            raw_pack(data);
            push_report(data, false);
            push_report(data, true);
            ssh_remote(&String::from_utf8_lossy(data));
            pack(data, false);
            pack(data, true);
        }

        // The in-memory reader completes without a runtime, so the fuzzer reaches the
        // parsers instead of `run` giving up.
        let parsed = run(Reader::from_bytes(adv).advertisement()).unwrap();
        assert!(parsed.is_ok());
        let lines = run(Reader::from_bytes(sideband_report).report(true)).unwrap();
        assert_eq!(parse_report(&lines.unwrap(), REFNAME).unwrap(), None);
        let raw = run(Reader::from_bytes(b"0008NAK\nPACK".to_vec()).raw_pack(64)).unwrap();
        assert_eq!(raw.unwrap(), b"PACK");
    }
}
