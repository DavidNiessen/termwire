// SPDX-License-Identifier: GPL-3.0-or-later
//! Reading what the file scripts print in a container. The container is untrusted: nothing
//! here panics on any input, and names are checked by the caller before they become paths.

/// `stat -c` format of every metadata line: raw mode in hex, size, modified and accessed time
/// (Unix seconds), uid, gid, user and group names. BusyBox and GNU `stat` both have it.
pub const STAT_FORMAT: &str = "%f|%s|%Y|%X|%u|%g|%U|%G";
/// The same line from BSD `stat -f` (FreeBSD's, as in FreeBSD containers, and macOS's).
pub const BSD_STAT_FORMAT: &str = "%Xp|%z|%m|%a|%u|%g|%Su|%Sg";

/// File type bits of a mode.
const S_IFMT: u32 = 0o170_000;
const S_IFDIR: u32 = 0o040_000;
const S_IFREG: u32 = 0o100_000;
const S_IFLNK: u32 = 0o120_000;

/// The kind of file a mode is.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Kind {
    File,
    Dir,
    Symlink,
    Other,
}

impl Kind {
    #[must_use]
    pub fn of_mode(mode: u32) -> Self {
        match mode & S_IFMT {
            S_IFDIR => Self::Dir,
            S_IFREG => Self::File,
            S_IFLNK => Self::Symlink,
            _ => Self::Other,
        }
    }
}

/// One metadata line.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Stat {
    pub mode: u32,
    pub size: u64,
    pub modified: Option<u64>,
    pub accessed: Option<u64>,
    pub uid: Option<u32>,
    pub gid: Option<u32>,
    pub owner: Option<String>,
    pub group: Option<String>,
}

impl Stat {
    #[must_use]
    pub fn kind(&self) -> Kind {
        Kind::of_mode(self.mode)
    }
}

fn name_field(s: &str) -> Option<String> {
    let s = s.trim();
    (!s.is_empty() && s != "UNKNOWN" && s.len() <= 256).then(|| s.to_owned())
}

/// Reads a line printed with [`STAT_FORMAT`] or [`BSD_STAT_FORMAT`].
#[must_use]
pub fn stat_line(line: &str) -> Option<Stat> {
    let f: Vec<&str> = line.trim_end_matches(['\r', '\n']).splitn(8, '|').collect();
    if f.len() < 2 {
        return None;
    }
    let num = |i: usize| f.get(i).and_then(|v| v.trim().parse::<u64>().ok());
    Some(Stat {
        mode: u32::from_str_radix(f[0].trim(), 16).ok()?,
        size: num(1)?,
        modified: num(2),
        accessed: num(3),
        uid: num(4).and_then(|v| u32::try_from(v).ok()),
        gid: num(5).and_then(|v| u32::try_from(v).ok()),
        owner: f.get(6).and_then(|s| name_field(s)),
        group: f.get(7).and_then(|s| name_field(s)),
    })
}

/// A listed name, its metadata and, for a symlink, the mode of its target.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Listed {
    pub name: String,
    pub stat: Stat,
    /// For a symlink: the mode of its target, when it was looked at and is not dangling.
    pub target: Option<u32>,
}

/// Why a listing could not be read.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ListingError {
    /// `stat` printed fewer lines than names (a file went away meanwhile, or the names were
    /// too many for one command line): list again with a `stat` per name.
    Mismatch,
    /// Not what the script prints.
    Malformed(&'static str),
}

/// A cursor over the bytes of a listing.
struct Cursor<'a> {
    b: &'a [u8],
}

impl<'a> Cursor<'a> {
    fn line(&mut self) -> Option<&'a [u8]> {
        if self.b.is_empty() {
            return None;
        }
        let end = self
            .b
            .iter()
            .position(|&c| c == b'\n')
            .unwrap_or(self.b.len());
        let line = &self.b[..end];
        self.b = self.b.get(end + 1..).unwrap_or_default();
        Some(line)
    }

    fn until_nul(&mut self) -> Option<&'a [u8]> {
        let end = self.b.iter().position(|&c| c == 0)?;
        let s = &self.b[..end];
        self.b = &self.b[end + 1..];
        Some(s)
    }

    fn peek(&self) -> Option<u8> {
        self.b.first().copied()
    }
}

/// Reads a listing (after its `OK` line): groups of `G<count>`, `count` NUL-terminated names,
/// `S`, one metadata line per name (`-` for a name gone meanwhile in `slow` mode), `L`, and
/// `<index> <hex mode or ->` per symlink looked at; `Z` ends it.
pub fn listing(out: &[u8], max_entries: usize) -> Result<Vec<Listed>, ListingError> {
    use ListingError::Malformed;
    let mut c = Cursor { b: out };
    let mut all = Vec::new();
    loop {
        let line = c.line().ok_or(Malformed("unterminated"))?;
        if line == b"Z" {
            return Ok(all);
        }
        let count: usize = line
            .strip_prefix(b"G")
            .and_then(|n| std::str::from_utf8(n).ok())
            .and_then(|n| n.parse().ok())
            .ok_or(Malformed("group"))?;
        if all.len() + count > max_entries {
            return Err(Malformed("too many entries"));
        }
        let mut names = Vec::with_capacity(count.min(4096));
        for _ in 0..count {
            let n = c.until_nul().ok_or(Malformed("name"))?;
            names.push(String::from_utf8_lossy(n).into_owned());
        }
        if c.line() != Some(&b"S"[..]) {
            return Err(Malformed("stat section"));
        }
        let mut stats = Vec::with_capacity(count.min(4096));
        loop {
            let l = c.line().ok_or(Malformed("stat lines"))?;
            if l == b"L" {
                break;
            }
            if stats.len() == count {
                return Err(ListingError::Mismatch);
            }
            stats.push(if l == b"-" {
                None
            } else {
                Some(stat_line(&String::from_utf8_lossy(l)).ok_or(Malformed("stat line"))?)
            });
        }
        if stats.len() != count {
            return Err(ListingError::Mismatch);
        }
        let mut targets: Vec<Option<u32>> = vec![None; count];
        while c.peek().is_some_and(|b| b.is_ascii_digit()) {
            let l = c.line().unwrap_or_default();
            let l = String::from_utf8_lossy(l);
            let (i, mode) = l.split_once(' ').ok_or(Malformed("link"))?;
            let i: usize = i.parse().map_err(|_| Malformed("link index"))?;
            let slot = i
                .checked_sub(1)
                .and_then(|i| targets.get_mut(i))
                .ok_or(Malformed("link index"))?;
            *slot = u32::from_str_radix(mode.trim(), 16).ok();
        }
        for ((name, stat), target) in names.into_iter().zip(stats).zip(targets) {
            if let Some(stat) = stat {
                all.push(Listed { name, stat, target });
            }
        }
    }
}

/// Reads `df -Pk` (its last line): total and available bytes.
#[must_use]
pub fn df(out: &[u8]) -> Option<(u64, u64)> {
    let text = String::from_utf8_lossy(out);
    let line = text.lines().rev().find(|l| !l.trim().is_empty())?;
    // Filesystem, 1024-blocks, Used, Available, Capacity, Mounted on. The file system's name
    // may hold spaces: count from the capacity (`NN%`), the first field ending in `%`.
    let f: Vec<&str> = line.split_whitespace().collect();
    let cap = f.iter().position(|x| x.ends_with('%'))?;
    let total: u64 = f.get(cap.checked_sub(3)?)?.parse().ok()?;
    let avail: u64 = f.get(cap - 1)?.parse().ok()?;
    Some((total.saturating_mul(1024), avail.saturating_mul(1024)))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_stat_lines() {
        let s = stat_line("81a4|702|1735974288|1735974289|0|0|root|root").expect("line");
        assert_eq!(s.kind(), Kind::File);
        assert_eq!(s.mode & 0o7777, 0o644);
        assert_eq!(s.size, 702);
        assert_eq!(s.modified, Some(1_735_974_288));
        assert_eq!(s.owner.as_deref(), Some("root"));
        let l = stat_line("a1ff|12|1|1|1000|1000|UNKNOWN|UNKNOWN").expect("line");
        assert_eq!(l.kind(), Kind::Symlink);
        assert_eq!(l.owner, None);
        assert_eq!(stat_line("41ed|4096").map(|s| s.kind()), Some(Kind::Dir));
        // BSD `stat` prints the mode in capitals, and ids where there are no names.
        let b = stat_line("81A4|5|1700000000|1700000001|501|20|501|staff").expect("bsd");
        assert_eq!((b.kind(), b.mode & 0o7777), (Kind::File, 0o644));
        assert_eq!(b.owner.as_deref(), Some("501"));
        assert_eq!(stat_line("zz|1"), None);
        assert_eq!(stat_line(""), None);
    }

    #[test]
    fn reads_a_listing_with_odd_names() {
        let mut out = Vec::new();
        out.extend_from_slice(b"G3\n");
        out.extend_from_slice(b"a b\0line\nbreak\0link\0");
        out.extend_from_slice(b"S\n81a4|1|2|3|0|0|root|root\n41ed|4096|2|3|0|0|root|root\na1ff|4|2|3|0|0|root|root\nL\n3 41ed\n");
        out.extend_from_slice(b"G1\n.hidden\0S\n81a4|0|0|0|0|0|root|root\nL\nZ\n");
        let l = listing(&out, 100).expect("listing");
        assert_eq!(l.len(), 4);
        assert_eq!(l[1].name, "line\nbreak");
        assert_eq!(l[1].stat.kind(), Kind::Dir);
        assert_eq!(l[2].target, Some(0o040_755));
        assert_eq!(l[0].target, None);
        assert_eq!(l[3].name, ".hidden");
    }

    #[test]
    fn notices_missing_stat_lines() {
        let out = b"G2\na\0b\0S\n81a4|1|2|3|0|0|r|r\nL\nZ\n";
        assert_eq!(listing(out, 100), Err(ListingError::Mismatch));
        let more = b"G1\na\0S\n81a4|1|2|3|0|0|r|r\n81a4|1|2|3|0|0|r|r\nL\nZ\n";
        assert_eq!(listing(more, 100), Err(ListingError::Mismatch));
        // Slow mode: a name gone meanwhile is left out.
        let slow = b"G2\na\0b\0S\n-\n81a4|1|2|3|0|0|r|r\nL\n2 -\nZ\n";
        let l = listing(slow, 100).expect("listing");
        assert_eq!(l.len(), 1);
        assert_eq!(l[0].name, "b");
        assert_eq!(l[0].target, None);
    }

    #[test]
    fn refuses_what_the_script_does_not_print() {
        for bad in [
            &b""[..],
            b"G2\na\0",
            b"Gx\n",
            b"G1\na\0X\n",
            b"G1\na\0S\nnot a stat\nL\nZ\n",
            b"G1\na\0S\n81a4|1\nL\n9 41ed\nZ\n",
            b"G1\na\0S\n81a4|1\nL\n0 41ed\nZ\n",
        ] {
            assert!(listing(bad, 100).is_err(), "{bad:?}");
        }
        assert_eq!(
            listing(b"G5\n", 3),
            Err(ListingError::Malformed("too many entries"))
        );
        assert_eq!(listing(b"Z\n", 3), Ok(Vec::new()));
    }

    #[test]
    fn reads_df() {
        let busybox = b"Filesystem           1024-blocks    Used Available Capacity Mounted on\noverlay              264212084  17376836  54703752  24% /\n";
        assert_eq!(df(busybox), Some((264_212_084 * 1024, 54_703_752 * 1024)));
        let spaced = b"my disk 100 50 40 56% /mnt/a b\n";
        assert_eq!(df(spaced), Some((100 * 1024, 40 * 1024)));
        assert_eq!(df(b"garbage"), None);
        assert_eq!(df(b""), None);
    }
}
