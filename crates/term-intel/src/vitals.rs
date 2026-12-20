// SPDX-License-Identifier: GPL-3.0-or-later
//! Host vitals for the terminal's context bar, from files Linux keeps under `/proc`.
//!
//! They are read over the session's SFTP channel like any other file, so nothing is run on
//! the server. Hosts without `/proc` (macOS, BSD, Windows) simply show none.

/// The files read, in this order.
pub const LOADAVG: &str = "/proc/loadavg";
pub const MEMINFO: &str = "/proc/meminfo";
pub const STAT: &str = "/proc/stat";
pub const UPTIME: &str = "/proc/uptime";

/// The load average over the last minute, from `/proc/loadavg`.
#[must_use]
pub fn load_1m(loadavg: &str) -> Option<f64> {
    loadavg
        .split_whitespace()
        .next()?
        .parse()
        .ok()
        .filter(|v: &f64| v.is_finite() && *v >= 0.0)
}

/// Memory in bytes: `(total, available)`, from `/proc/meminfo`. `None` for values past
/// `u64` (the file is read from the server, which may send anything).
#[must_use]
pub fn memory(meminfo: &str) -> Option<(u64, u64)> {
    let field = |name: &str| {
        meminfo.lines().find_map(|l| {
            let rest = l.strip_prefix(name)?.strip_prefix(':')?;
            let kb: u64 = rest.split_whitespace().next()?.parse().ok()?;
            Some(kb.checked_mul(1024))
        })
    };
    let total = field("MemTotal")??;
    // Kernels before 3.14 have no MemAvailable: free plus caches is close.
    let available = match field("MemAvailable") {
        Some(a) => a?,
        None => field("MemFree")??
            .checked_add(field("Buffers").unwrap_or(Some(0))?)?
            .checked_add(field("Cached").unwrap_or(Some(0))?)?,
    };
    (total > 0).then_some((total, available.min(total)))
}

/// CPU time counters from the `cpu` line of `/proc/stat`: `(busy, total)` in clock ticks.
/// `None` if they add up past `u64`.
#[must_use]
pub fn cpu_times(stat: &str) -> Option<(u64, u64)> {
    let line = stat.lines().find(|l| l.starts_with("cpu "))?;
    let v: Vec<u64> = line
        .split_whitespace()
        .skip(1)
        .take(8)
        .map(|x| x.parse().unwrap_or(0))
        .collect();
    if v.len() < 4 {
        return None;
    }
    let total = v.iter().try_fold(0u64, |sum, &x| sum.checked_add(x))?;
    // idle + iowait (no more than the total, which counts them).
    let idle = v[3] + v.get(4).copied().unwrap_or(0);
    Some((total.saturating_sub(idle), total))
}

/// The number of CPUs, from the `cpuN` lines of `/proc/stat`.
#[must_use]
pub fn cpu_count(stat: &str) -> Option<u32> {
    let n = stat
        .lines()
        .filter(|l| l.starts_with("cpu") && l.as_bytes().get(3).is_some_and(u8::is_ascii_digit))
        .count();
    u32::try_from(n).ok().filter(|&n| n > 0)
}

/// Seconds since boot, from `/proc/uptime`.
#[must_use]
pub fn uptime(text: &str) -> Option<u64> {
    let secs: f64 = text.split_whitespace().next()?.parse().ok()?;
    // Whole seconds are all the context bar shows.
    #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
    (secs.is_finite() && secs >= 0.0).then_some(secs as u64)
}

/// CPU use in percent between two `(busy, total)` samples.
#[must_use]
pub fn cpu_percent(before: (u64, u64), now: (u64, u64)) -> Option<f64> {
    let busy = now.0.checked_sub(before.0)?;
    let total = now.1.checked_sub(before.1)?;
    #[allow(clippy::cast_precision_loss)]
    (total > 0).then(|| (busy as f64 / total as f64 * 100.0).clamp(0.0, 100.0))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_load_and_uptime() {
        assert_eq!(load_1m("0.52 0.58 0.59 1/389 12345\n"), Some(0.52));
        assert_eq!(load_1m("nope"), None);
        assert_eq!(uptime("350735.47 234388.90\n"), Some(350_735));
        assert_eq!(uptime("-1 0"), None);
    }

    #[test]
    fn reads_memory() {
        let m =
            "MemTotal:       16303428 kB\nMemFree:         1234 kB\nMemAvailable:   8151714 kB\n";
        assert_eq!(memory(m), Some((16_303_428 * 1024, 8_151_714 * 1024)));
        let old = "MemTotal: 1000 kB\nMemFree: 100 kB\nBuffers: 50 kB\nCached: 250 kB\n";
        assert_eq!(memory(old), Some((1_024_000, 409_600)));
        assert_eq!(memory("garbage"), None);
        let max = u64::MAX;
        assert_eq!(memory(&format!("MemTotal: {max} kB\n")), None);
        let huge = format!(
            "MemTotal: 1000 kB\nMemFree: {} kB\nCached: {} kB\n",
            max / 1024,
            max / 1024
        );
        assert_eq!(memory(&huge), None);
        assert_eq!(
            memory(&format!("MemTotal: 1000 kB\nMemAvailable: {max} kB\n")),
            None
        );
    }

    #[test]
    fn reads_cpu_times_and_count() {
        let stat = "cpu  100 0 100 700 100 0 0 0 0 0\ncpu0 50 0 50 350 50 0 0 0\ncpu1 50 0 50 350 50 0 0 0\nintr 1\n";
        assert_eq!(cpu_times(stat), Some((200, 1000)));
        assert_eq!(cpu_count(stat), Some(2));
        let max = u64::MAX;
        assert_eq!(cpu_times(&format!("cpu  1 0 1 {max} 1\n")), None);
        assert_eq!(
            cpu_times(&format!("cpu  0 0 0 {} {}\n", max / 2 + 1, max / 2)),
            Some((0, max))
        );
        assert_eq!(cpu_percent((200, 1000), (300, 1200)), Some(50.0));
        assert_eq!(cpu_percent((300, 1200), (200, 1000)), None);
        assert_eq!(cpu_percent((0, 10), (0, 10)), None);
    }
}
