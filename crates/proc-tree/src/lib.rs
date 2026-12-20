// SPDX-License-Identifier: GPL-3.0-or-later
//! A process and every process it started, found and killed together: how Termwire force
//! quits a background block (the hidden shell that runs it, and all its programs), on Linux,
//! macOS and Windows.
//!
//! * **Linux**: from `/proc`. The tree is the process, its descendants (by parent), and, when
//!   it leads a process group or a session (a shell in a pseudo-terminal leads both), every
//!   process still in them: a program that went to the background and was handed to `init`
//!   (`nohup`, a daemon that forked) is still found. Processes that started a session of their
//!   own (`setsid`) and are no descendants anymore are not.
//! * **macOS and other Unix systems**: from `ps`, by parent and process group.
//! * **Windows**: from a Toolhelp snapshot, by parent. Windows does not change a process's
//!   parent when that parent ends, and reuses process ids, so a process counts as a child only
//!   if it started after its parent.
//!
//! Killing stops every process found first (Unix: `SIGSTOP`), looks again for processes they
//! started meanwhile, and then kills them all, so that a process that keeps starting others
//! cannot outrun it. This process and process 1 are never killed.

#![cfg_attr(windows, allow(unsafe_code))]

use std::collections::{BTreeSet, HashMap};

/// A process in a snapshot.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Proc {
    pub pid: u32,
    pub parent: u32,
    /// Its process group (Unix).
    pub group: Option<u32>,
    /// Its session (Linux).
    pub session: Option<u32>,
    /// When it started, in the system's own unit (Windows: 100 ns since 1601), for telling a
    /// parent from an earlier process with the same id.
    pub started: Option<u64>,
}

/// How many times the processes are looked at again for ones started meanwhile.
const ROUNDS: usize = 4;

/// The processes of `root`'s tree in `procs`, `root` first; empty when `root` is not there
/// (it ended: its id may belong to another process by the time anything is done with it).
#[must_use]
pub fn tree_in(procs: &[Proc], root: u32) -> Vec<u32> {
    let by_pid: HashMap<u32, &Proc> = procs.iter().map(|p| (p.pid, p)).collect();
    if !by_pid.contains_key(&root) {
        return Vec::new();
    }
    let mut children: HashMap<u32, Vec<&Proc>> = HashMap::new();
    for p in procs {
        if p.parent != p.pid {
            children.entry(p.parent).or_default().push(p);
        }
    }
    let mut out = vec![root];
    let mut seen = BTreeSet::from([root]);
    let mut i = 0;
    while i < out.len() {
        let at = out[i];
        let started = by_pid.get(&at).and_then(|p| p.started);
        for c in children.get(&at).map(Vec::as_slice).unwrap_or_default() {
            // Windows: a process that started before this one had another parent with the id.
            if let (Some(parent), Some(child)) = (started, c.started)
                && child < parent
            {
                continue;
            }
            if seen.insert(c.pid) {
                out.push(c.pid);
            }
        }
        i += 1;
    }
    if let Some(r) = by_pid.get(&root) {
        // The group or session it leads: what was handed to init is still in them.
        let leads_group = r.group == Some(root);
        let leads_session = r.session == Some(root);
        for p in procs {
            let in_it = (leads_group && p.group == Some(root))
                || (leads_session && p.session == Some(root));
            if in_it && seen.insert(p.pid) {
                out.push(p.pid);
            }
        }
    }
    let me = std::process::id();
    out.retain(|&p| p != me && p > 1);
    out
}

/// `root` and every process it started (see the [crate docs](crate)), `root` first. Empty
/// when `root` has ended; just `root` when the processes cannot be listed.
#[must_use]
pub fn tree(root: u32) -> Vec<u32> {
    match snapshot() {
        Some(procs) => tree_in(&procs, root),
        None => vec![root],
    }
}

/// Kills `root` and every process it started (see the [crate docs](crate)). Returns how many
/// processes were sent the kill. Nothing is killed when `root` has ended: its id may have
/// gone to an unrelated process (only `root` is, when the processes cannot be listed).
pub fn kill_tree(root: u32) -> usize {
    if root <= 1 || root == std::process::id() {
        return 0;
    }
    let mut found: Vec<u32> = Vec::new();
    #[cfg(windows)]
    let mut started: HashMap<u32, u64> = HashMap::new();
    for round in 0..ROUNDS {
        let Some(procs) = snapshot() else {
            if round == 0 {
                // Nothing to tell its descendants by: the caller's own process, at least.
                found.push(root);
            }
            break;
        };
        if round == 0 && !procs.iter().any(|p| p.pid == root) {
            return 0;
        }
        #[cfg(windows)]
        for p in &procs {
            if let Some(s) = p.started {
                started.entry(p.pid).or_insert(s);
            }
        }
        // The tree of each process found, as some may have been handed to another parent.
        let mut more = 0;
        for at in std::iter::once(root).chain(found.clone()) {
            for p in tree_in(&procs, at) {
                if !found.contains(&p) {
                    found.push(p);
                    more += 1;
                    sys::freeze(p);
                }
            }
        }
        if more == 0 {
            break;
        }
    }
    let mut killed = 0;
    for &p in &found {
        if sys::kill(p) {
            killed += 1;
        }
    }
    killed
}

/// The processes running now, if they can be listed.
#[must_use]
pub fn snapshot() -> Option<Vec<Proc>> {
    sys::snapshot()
}

#[cfg(target_os = "linux")]
mod sys {
    use super::Proc;

    pub fn snapshot() -> Option<Vec<Proc>> {
        let mut out = Vec::new();
        for entry in std::fs::read_dir("/proc").ok()?.flatten() {
            let Some(pid) = entry
                .file_name()
                .to_str()
                .and_then(|s| s.parse::<u32>().ok())
            else {
                continue;
            };
            if let Ok(stat) = std::fs::read_to_string(entry.path().join("stat"))
                && let Some(p) = parse_stat(pid, &stat)
            {
                out.push(p);
            }
        }
        Some(out)
    }

    /// `pid (comm) state ppid pgrp session …`, where `comm` may hold spaces and parentheses.
    pub fn parse_stat(pid: u32, stat: &str) -> Option<Proc> {
        let rest = &stat[stat.rfind(')')? + 1..];
        let mut f = rest.split_ascii_whitespace();
        let _state = f.next()?;
        let parent = f.next()?.parse().ok()?;
        let group = f.next()?.parse().ok()?;
        let session = f.next()?.parse().ok()?;
        Some(Proc {
            pid,
            parent,
            group: Some(group),
            session: Some(session),
            started: None,
        })
    }

    pub use super::unix::{freeze, kill};
}

#[cfg(all(unix, not(target_os = "linux")))]
mod sys {
    use super::Proc;

    pub fn snapshot() -> Option<Vec<Proc>> {
        let out = std::process::Command::new("ps")
            .args(["-A", "-o", "pid=", "-o", "ppid=", "-o", "pgid="])
            .output()
            .ok()
            .filter(|o| o.status.success())?;
        let text = String::from_utf8_lossy(&out.stdout);
        Some(
            text.lines()
                .filter_map(|l| {
                    let mut f = l.split_ascii_whitespace().map(str::parse::<u32>);
                    Some(Proc {
                        pid: f.next()?.ok()?,
                        parent: f.next()?.ok()?,
                        group: f.next().and_then(Result::ok),
                        session: None,
                        started: None,
                    })
                })
                .collect(),
        )
    }

    pub use super::unix::{freeze, kill};
}

#[cfg(unix)]
mod unix {
    use rustix::process::{Pid, Signal, kill_process};

    fn pid(p: u32) -> Option<Pid> {
        i32::try_from(p).ok().and_then(Pid::from_raw)
    }

    /// Stops `p` where it is, so that it starts nothing more before it is killed.
    pub fn freeze(p: u32) {
        if let Some(p) = pid(p) {
            let _ = kill_process(p, Signal::STOP);
        }
    }

    pub fn kill(p: u32) -> bool {
        pid(p).is_some_and(|p| kill_process(p, Signal::KILL).is_ok())
    }
}

#[cfg(windows)]
mod sys {
    use super::Proc;
    use windows::Win32::Foundation::{CloseHandle, FILETIME, HANDLE};
    use windows::Win32::System::Diagnostics::ToolHelp::{
        CreateToolhelp32Snapshot, PROCESSENTRY32W, Process32FirstW, Process32NextW,
        TH32CS_SNAPPROCESS,
    };
    use windows::Win32::System::Threading::{
        GetProcessTimes, OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION, PROCESS_TERMINATE,
        TerminateProcess,
    };

    struct Handle(HANDLE);

    impl Drop for Handle {
        fn drop(&mut self) {
            // SAFETY: the handle was opened by this module and is closed once.
            unsafe {
                let _ = CloseHandle(self.0);
            }
        }
    }

    fn started(pid: u32) -> Option<u64> {
        // SAFETY: plain Win32 calls on a handle this function owns.
        unsafe {
            let process = Handle(OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid).ok()?);
            let mut created = FILETIME::default();
            let (mut exited, mut kernel, mut user) = (
                FILETIME::default(),
                FILETIME::default(),
                FILETIME::default(),
            );
            GetProcessTimes(
                process.0,
                &raw mut created,
                &raw mut exited,
                &raw mut kernel,
                &raw mut user,
            )
            .ok()?;
            Some((u64::from(created.dwHighDateTime) << 32) | u64::from(created.dwLowDateTime))
        }
    }

    pub fn snapshot() -> Option<Vec<Proc>> {
        // SAFETY: a Toolhelp snapshot walked with an entry of the size it asks for.
        unsafe {
            let snap = Handle(CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0).ok()?);
            let mut entry = PROCESSENTRY32W {
                dwSize: u32::try_from(std::mem::size_of::<PROCESSENTRY32W>()).ok()?,
                ..Default::default()
            };
            let mut out = Vec::new();
            if Process32FirstW(snap.0, &raw mut entry).is_err() {
                return Some(out);
            }
            loop {
                out.push(Proc {
                    pid: entry.th32ProcessID,
                    parent: entry.th32ParentProcessID,
                    group: None,
                    session: None,
                    started: started(entry.th32ProcessID),
                });
                if Process32NextW(snap.0, &raw mut entry).is_err() {
                    break;
                }
            }
            Some(out)
        }
    }

    /// Windows cannot stop a process where it is: it is killed in the next step.
    pub fn freeze(_p: u32) {}

    pub fn kill(pid: u32) -> bool {
        // SAFETY: plain Win32 calls on a handle this function owns.
        unsafe {
            let Ok(process) = OpenProcess(PROCESS_TERMINATE, false, pid) else {
                return false;
            };
            let process = Handle(process);
            TerminateProcess(process.0, 1).is_ok()
        }
    }
}

#[cfg(test)]
mod tests {
    #![allow(clippy::unwrap_used)]
    use super::*;

    fn p(pid: u32, parent: u32, group: u32, session: u32) -> Proc {
        Proc {
            pid,
            parent,
            group: Some(group),
            session: Some(session),
            started: None,
        }
    }

    #[test]
    fn finds_descendants_and_the_session() {
        let procs = [
            p(100, 1, 100, 100),
            p(101, 100, 100, 100),
            p(102, 101, 100, 100),
            // Handed to init, still in the session.
            p(103, 1, 103, 100),
            // Another session.
            p(200, 1, 200, 200),
            p(201, 200, 200, 200),
        ];
        let mut t = tree_in(&procs, 100);
        assert_eq!(t[0], 100);
        t.sort_unstable();
        assert_eq!(t, [100, 101, 102, 103]);
        // A process that leads nothing: only its descendants.
        let mut t = tree_in(&procs, 101);
        t.sort_unstable();
        assert_eq!(t, [101, 102]);
    }

    #[test]
    fn skips_children_older_than_their_parent() {
        let w = |pid, parent, started| Proc {
            pid,
            parent,
            group: None,
            session: None,
            started: Some(started),
        };
        // 30 took the id of an earlier process: 31 was that one's child, not 30's.
        let procs = [w(30, 4, 100), w(31, 30, 50), w(32, 30, 150)];
        assert_eq!(tree_in(&procs, 30), [30, 32]);
    }

    #[test]
    fn an_ended_root_has_no_tree() {
        // 100 ended: its id is not taken to be anyone's, though another process may get it.
        let procs = [p(101, 1, 100, 100), p(200, 1, 200, 200)];
        assert!(tree_in(&procs, 100).is_empty());
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn kills_nothing_for_an_ended_root() {
        let mut child = std::process::Command::new("true").spawn().unwrap();
        let pid = child.id();
        child.wait().unwrap();
        // Reaped: unless the id was taken again already, nothing has it.
        if !snapshot().unwrap().iter().any(|p| p.pid == pid) {
            assert_eq!(kill_tree(pid), 0);
        }
    }

    #[test]
    fn never_this_process() {
        let me = std::process::id();
        let procs = [p(me, 1, me, me)];
        assert!(tree_in(&procs, me).is_empty());
        assert_eq!(kill_tree(me), 0);
        assert_eq!(kill_tree(1), 0);
    }

    /// Whether `pid` runs (Linux: a process that ended but was not waited for yet is no more).
    #[cfg(target_os = "linux")]
    fn runs(pid: u32) -> bool {
        std::fs::read_to_string(format!("/proc/{pid}/stat"))
            .ok()
            .and_then(|s| {
                let rest = s[s.rfind(')')? + 1..].trim_start().to_owned();
                rest.chars().next()
            })
            .is_some_and(|state| state != 'Z' && state != 'X')
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn kills_a_shell_with_what_it_started() {
        use std::process::{Command, Stdio};
        use std::time::{Duration, Instant};
        // A shell leading a group of its own, with a child and a grandchild in the background.
        let mut cmd = Command::new("sh");
        cmd.args(["-c", "sh -c 'sleep 300 & sleep 301' & sleep 302"]);
        std::os::unix::process::CommandExt::process_group(&mut cmd, 0);
        let mut child = cmd.stdout(Stdio::null()).spawn().unwrap();
        let root = child.id();
        let end = Instant::now() + Duration::from_secs(10);
        while tree(root).len() < 5 {
            assert!(
                Instant::now() < end,
                "the tree did not start: {:?}",
                tree(root)
            );
            std::thread::sleep(Duration::from_millis(50));
        }
        let found = tree(root);
        assert!(kill_tree(root) >= 5);
        child.wait().unwrap();
        let end = Instant::now() + Duration::from_secs(10);
        loop {
            let alive: Vec<u32> = found.iter().copied().filter(|&p| runs(p)).collect();
            if alive.is_empty() {
                break;
            }
            assert!(Instant::now() < end, "still running: {alive:?}");
            std::thread::sleep(Duration::from_millis(50));
        }
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn reads_stat() {
        let p = sys::parse_stat(42, "42 (a (b)) c) S 7 40 39 0").unwrap();
        assert_eq!((p.parent, p.group, p.session), (7, Some(40), Some(39)));
        assert!(sys::parse_stat(42, "42 (vim").is_none());
    }
}
