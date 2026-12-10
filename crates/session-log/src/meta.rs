// SPDX-License-Identifier: GPL-3.0-or-later
//! Log metadata (stored by the app in the vault) and retention.

use core_model::{HostId, Millis};
use serde::de::IntoDeserializer;
use serde::{Deserialize, Deserializer, Serialize};
use std::collections::HashSet;
use std::fmt;
use std::str::FromStr;
use uuid::Uuid;

/// Identifier of a session log.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(transparent)]
pub struct LogId(pub Uuid);

impl LogId {
    /// A new, time-ordered (UUIDv7) id.
    #[must_use]
    pub fn new() -> Self {
        Self(Uuid::now_v7())
    }

    #[must_use]
    pub const fn from_uuid(uuid: Uuid) -> Self {
        Self(uuid)
    }

    #[must_use]
    pub const fn as_uuid(&self) -> &Uuid {
        &self.0
    }
}

impl Default for LogId {
    fn default() -> Self {
        Self::new()
    }
}

impl fmt::Display for LogId {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        self.0.fmt(f)
    }
}

impl FromStr for LogId {
    type Err = uuid::Error;
    fn from_str(s: &str) -> Result<Self, Self::Err> {
        Uuid::parse_str(s).map(Self)
    }
}

/// What kind of session a log recorded.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum SessionKind {
    /// An SSH session (a saved host or a quick connection).
    Ssh,
    Telnet,
    /// A serial console.
    Serial,
    /// A local terminal (a shell or program on this device).
    Local,
    /// A Mosh session (started over SSH, then over UDP).
    Mosh,
    /// A shell in (or the logs of) a Docker or Podman container or a Kubernetes pod.
    Container,
}

/// Reads a [`SessionKind`], or `None` for a kind this version does not know (written by a
/// newer one), so such a log stays listed rather than making the whole index unreadable.
fn known_kind<'de, D: Deserializer<'de>>(d: D) -> Result<Option<SessionKind>, D::Error> {
    let name = Option::<String>::deserialize(d)?;
    Ok(name.and_then(|n| {
        SessionKind::deserialize(n.as_str().into_deserializer())
            .map_err(|_: serde::de::value::Error| ())
            .ok()
    }))
}

/// Descriptive data about one recording. The app stores this (encrypted) in the vault; the
/// log file itself only carries the id.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LogMetadata {
    pub id: LogId,
    /// The saved host, if the session was opened from one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub host_id: Option<HostId>,
    /// The kind of session; `None` for logs recorded before it was stored, and for kinds
    /// this version does not know.
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "known_kind"
    )]
    pub kind: Option<SessionKind>,
    /// Display label of the host at recording time.
    pub host_label: String,
    /// Milliseconds since the Unix epoch.
    pub started_at: Millis,
    /// `None` while recording (or if the app crashed).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ended_at: Option<Millis>,
    /// Size of the encrypted log file in bytes.
    #[serde(default)]
    pub bytes: u64,
    /// Bookmarked logs are never deleted by retention.
    #[serde(default)]
    pub bookmarked: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub comment: Option<String>,
    /// Name of the device that recorded the session.
    #[serde(default)]
    pub device_name: String,
}

/// Retention rules. Bookmarked logs are always kept and do not count toward `keep_last`;
/// they do count toward `max_total_bytes`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RetentionPolicy {
    /// Keep at most this many logs that are not bookmarked: the most recently started ones.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub keep_last: Option<usize>,
    /// Delete the oldest non-bookmarked logs until the total size fits.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max_total_bytes: Option<u64>,
}

/// Returns the ids of logs to delete under `policy`, oldest first. Deterministic: ties on
/// `started_at` are broken by id. Callers should leave logs that are still being recorded out
/// of `logs`.
#[must_use]
pub fn select_for_deletion(logs: &[LogMetadata], policy: &RetentionPolicy) -> Vec<LogId> {
    // Newest first.
    let mut sorted: Vec<&LogMetadata> = logs.iter().collect();
    sorted.sort_by(|a, b| b.started_at.cmp(&a.started_at).then(b.id.cmp(&a.id)));
    sorted.dedup_by_key(|m| m.id);

    let mut delete: HashSet<LogId> = HashSet::new();
    if let Some(keep) = policy.keep_last {
        delete.extend(
            sorted
                .iter()
                .filter(|m| !m.bookmarked)
                .skip(keep)
                .map(|m| m.id),
        );
    }
    if let Some(max) = policy.max_total_bytes {
        let mut total: u64 = sorted
            .iter()
            .filter(|m| !delete.contains(&m.id))
            .map(|m| m.bytes)
            .fold(0, u64::saturating_add);
        for m in sorted.iter().rev() {
            if total <= max {
                break;
            }
            if m.bookmarked || delete.contains(&m.id) {
                continue;
            }
            delete.insert(m.id);
            total = total.saturating_sub(m.bytes);
        }
    }
    sorted
        .iter()
        .rev()
        .filter(|m| delete.contains(&m.id))
        .map(|m| m.id)
        .collect()
}

#[cfg(test)]
mod tests {
    #![allow(clippy::unwrap_used)]
    use super::*;

    fn log(n: u128, host: Option<HostId>, started: Millis, bytes: u64, bm: bool) -> LogMetadata {
        LogMetadata {
            id: LogId::from_uuid(Uuid::from_u128(n)),
            host_id: host,
            kind: None,
            host_label: "h".into(),
            started_at: started,
            ended_at: Some(started + 10),
            bytes,
            bookmarked: bm,
            comment: None,
            device_name: "laptop".into(),
        }
    }

    fn id(n: u128) -> LogId {
        LogId::from_uuid(Uuid::from_u128(n))
    }

    #[test]
    fn keep_last_keeps_the_newest_and_every_bookmark() {
        let a = Some(HostId::from_uuid(Uuid::from_u128(100)));
        let logs = vec![
            log(1, a, 1_000, 10, false),
            log(2, a, 2_000, 10, true),
            log(3, None, 3_000, 10, false),
            log(4, a, 4_000, 10, false),
            log(5, None, 5_000, 10, false),
            log(6, None, 500, 10, true),
        ];
        let keep = |n| RetentionPolicy {
            keep_last: Some(n),
            max_total_bytes: None,
        };
        // Hosts do not matter: the newest logs are kept, wherever they were recorded.
        assert_eq!(select_for_deletion(&logs, &keep(2)), [id(1), id(3)]);
        assert_eq!(select_for_deletion(&logs, &keep(1)), [id(1), id(3), id(4)]);
        // Bookmarks do not count toward the limit and are never deleted.
        assert_eq!(
            select_for_deletion(&logs, &keep(0)),
            [id(1), id(3), id(4), id(5)]
        );
        assert!(select_for_deletion(&logs, &keep(4)).is_empty());
        assert!(select_for_deletion(&logs, &keep(100)).is_empty());
    }

    #[test]
    fn both_limits_apply() {
        let logs: Vec<LogMetadata> = (1..=5)
            .map(|n| log(n, None, i64::try_from(n).unwrap() * 1_000, 100, false))
            .collect();
        let policy = RetentionPolicy {
            keep_last: Some(4),
            max_total_bytes: Some(250),
        };
        assert_eq!(select_for_deletion(&logs, &policy), [id(1), id(2), id(3)]);
    }

    #[test]
    fn max_total_bytes_deletes_oldest_first() {
        let logs = vec![
            log(1, None, 1_000, 100, true),
            log(2, None, 2_000, 100, false),
            log(3, None, 3_000, 100, false),
            log(4, None, 4_000, 100, false),
        ];
        let policy = RetentionPolicy {
            keep_last: None,
            max_total_bytes: Some(250),
        };
        assert_eq!(select_for_deletion(&logs, &policy), [id(2), id(3)]);
        let policy = RetentionPolicy {
            keep_last: None,
            max_total_bytes: Some(0),
        };
        // The bookmarked log survives even if the budget cannot be met.
        assert_eq!(select_for_deletion(&logs, &policy), [id(2), id(3), id(4)]);
        assert!(select_for_deletion(&logs, &RetentionPolicy::default()).is_empty());
    }

    #[test]
    fn metadata_serde() {
        let m = log(9, None, 5, 7, false);
        let json = serde_json::to_string(&m).unwrap();
        assert!(json.contains("\"hostLabel\":\"h\""));
        assert!(json.contains("\"deviceName\":\"laptop\""));
        let back: LogMetadata = serde_json::from_str(&json).unwrap();
        assert_eq!(back, m);
        assert!(!json.contains("kind"));
        let m = LogMetadata {
            kind: Some(SessionKind::Local),
            ..m
        };
        let json = serde_json::to_string(&m).unwrap();
        assert!(json.contains("\"kind\":\"local\""));
        assert_eq!(serde_json::from_str::<LogMetadata>(&json).unwrap(), m);
        assert_eq!(m.id.to_string().parse::<LogId>().unwrap(), m.id);
    }

    #[test]
    fn a_kind_this_version_does_not_know_reads_as_none() {
        let m = LogMetadata {
            kind: Some(SessionKind::Mosh),
            ..log(1, None, 1, 1, false)
        };
        let json = serde_json::to_string(&m).unwrap();
        assert!(json.contains("\"kind\":\"mosh\""));
        assert_eq!(serde_json::from_str::<LogMetadata>(&json).unwrap(), m);

        let newer = json.replace("\"mosh\"", "\"rdp\"");
        let back: LogMetadata = serde_json::from_str(&newer).unwrap();
        assert_eq!(back.kind, None);
        assert_eq!(LogMetadata { kind: None, ..m }, back);
        let null = json.replace("\"mosh\"", "null");
        assert_eq!(
            serde_json::from_str::<LogMetadata>(&null).unwrap().kind,
            None
        );
        // The wrong type is still an error.
        let number = json.replace("\"mosh\"", "7");
        assert!(serde_json::from_str::<LogMetadata>(&number).is_err());
    }
}
