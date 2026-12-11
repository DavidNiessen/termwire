// SPDX-License-Identifier: GPL-3.0-or-later
//! What program resume needs to know about this computer's processes: whether one still runs,
//! and whether one is an ancestor of another (to prefer the program that started the others).
//! Where that cannot be told, a process counts as running and as no one's ancestor.

/// Whether process `pid` still exists (on Unix: it can be signalled, or exists but belongs to
/// someone else). Elsewhere, and for ids that are not process ids, assumed to.
pub fn is_running(pid: u32) -> bool {
    #[cfg(unix)]
    {
        let Some(pid) = i32::try_from(pid)
            .ok()
            .and_then(rustix::process::Pid::from_raw)
        else {
            return true;
        };
        !matches!(
            rustix::process::test_kill_process(pid),
            Err(rustix::io::Errno::SRCH)
        )
    }
    #[cfg(not(unix))]
    {
        let _ = pid;
        true
    }
}

/// How many parents up the tree are looked at.
#[cfg(target_os = "linux")]
const MAX_DEPTH: usize = 64;

/// Whether `ancestor` is a parent (or a parent's parent…) of `pid`. Linux only (from
/// `/proc`); elsewhere `false`.
pub fn is_ancestor(ancestor: u32, pid: u32) -> bool {
    #[cfg(target_os = "linux")]
    {
        let mut at = pid;
        for _ in 0..MAX_DEPTH {
            match parent(at) {
                Some(p) if p == ancestor => return true,
                Some(p) if p > 1 && p != at => at = p,
                _ => return false,
            }
        }
        false
    }
    #[cfg(not(target_os = "linux"))]
    {
        let _ = (ancestor, pid);
        false
    }
}

/// The parent of `pid`, from `/proc/<pid>/stat`.
#[cfg(target_os = "linux")]
fn parent(pid: u32) -> Option<u32> {
    parent_in_stat(&std::fs::read_to_string(format!("/proc/{pid}/stat")).ok()?)
}

/// The parent process id in the text of `/proc/<pid>/stat`: `pid (comm) state ppid …`, where
/// `comm` may hold spaces and parentheses (so the last `)` ends it).
#[cfg(any(target_os = "linux", test))]
fn parent_in_stat(stat: &str) -> Option<u32> {
    let rest = &stat[stat.rfind(')')? + 1..];
    let mut fields = rest.split_ascii_whitespace();
    let _state = fields.next()?;
    fields.next()?.parse().ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_the_parent_from_stat() {
        assert_eq!(parent_in_stat("42 (vim) S 7 42 42 0"), Some(7));
        assert_eq!(parent_in_stat("42 (a) b (c)) R 9 1"), Some(9));
        assert_eq!(parent_in_stat("42 (vim"), None);
        assert_eq!(parent_in_stat(""), None);
    }

    #[test]
    fn this_process_runs_and_descends_from_its_parent() {
        let me = std::process::id();
        assert!(is_running(me));
        #[cfg(target_os = "linux")]
        {
            let parent = parent(me).expect("a parent");
            assert!(is_ancestor(parent, me));
            assert!(!is_ancestor(me, parent));
            // Process ids beyond any real one do not run (Linux caps them at 2^22).
            assert!(!is_running(i32::MAX.unsigned_abs() - 1));
        }
    }
}
