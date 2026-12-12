// SPDX-License-Identifier: GPL-3.0-or-later
//! The key that stops a background job (`ESC [2428~`, or Ctrl+Alt+Shift+F11 where the shell reads
//! only keys a keyboard has), which Termwire sends from the job's pinned row: its id and the
//! signal follow as data keys, an interrupt first, then a kill.
//!
//! Each installed shell runs with its integration script in a pseudo-terminal (ConPTY on Windows:
//! Git Bash, PowerShell 7 and Windows PowerShell). A job is started at the prompt and stopped
//! with the keys, and then it is gone from the shell's report of its jobs, and so are its
//! processes, all of them (a program it started too). A job that takes a few seconds to stop is
//! still reported at first (at once: the shell does not wait for it), and gone once it stopped,
//! without another key: the shell reports it while its prompt waits. A job that does not stop on
//! the interrupt is still reported, and the kill ends it.
#![allow(clippy::unwrap_used, clippy::expect_used)]

mod common;

use std::path::Path;
use std::process::Command;
use std::time::{Duration, Instant};

use common::*;
use term_intel::scripts::Shell;

/// The signals as the data key after the job's id says them (`stopKeys` in the app).
const INT: u8 = 0;
const KILL: u8 = 2;

/// How long a shell may take to answer the key: it must not wait for the job to stop.
const ANSWER: Duration = Duration::from_secs(8);

/// How a job takes the interrupt.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
enum Takes {
    /// It stops.
    Stops,
    /// It stops after a few seconds (cleaning up): reported running at first, and gone once it
    /// stopped, without another key (the shell reports it while the prompt waits).
    Slowly,
    /// It goes on: only the kill stops it.
    Not,
}

/// A job to stop.
struct Job {
    name: &'static str,
    /// What starts it at the prompt.
    command: String,
    /// Numbers in the command lines of its processes (the processes are found by them).
    marks: Vec<u32>,
    takes: Takes,
}

/// A script for `sh` in `dir`, run as a job: how it is started.
fn sh_job(dir: &Path, name: &str, body: &str) -> String {
    let path = dir.join(format!("{name}.sh"));
    std::fs::write(&path, body).unwrap();
    // Git Bash takes Windows' paths with forward slashes.
    let path = path.to_string_lossy().replace('\\', "/");
    format!("sh '{path}' &")
}

/// The jobs to try in `case`: `base` makes the numbers in their processes' command lines unique;
/// their scripts go to `dir`.
fn jobs(case: &Case, base: u32, dir: &Path) -> Vec<Job> {
    let m = |n: u32| base + n;
    let mut out = Vec::new();
    if case.shell == Shell::PowerShell {
        // `&` runs it as a job (as `Start-Job` in Windows PowerShell, which does not know `&`):
        // a program that started another one, which goes with it.
        let command = if cfg!(windows) {
            format!("cmd /c 'ping -n {} ::1 >nul' &", m(1))
        } else {
            format!("sh -c 'sleep {} | sleep {}' &", m(1), m(2))
        };
        out.push(Job {
            name: "program",
            command,
            marks: vec![m(1)],
            takes: Takes::Stops,
        });
        // Cleaning up when it stops takes it a few seconds.
        let program = if cfg!(windows) {
            format!("ping -n {} ::1", m(4))
        } else {
            format!("sleep {}", m(4))
        };
        out.push(Job {
            name: "slow to stop",
            command: format!(
                "$null = Start-Job {{ try {{ {program} }} finally {{ [Threading.Thread]::Sleep(3000) }} }}"
            ),
            marks: vec![m(4)],
            takes: Takes::Slowly,
        });
        // A job in a call that PowerShell cannot stop (it waits for it to return), with a program
        // it started: the kill ends both.
        let program = if cfg!(windows) {
            format!(
                "Start-Process ping -ArgumentList '-n','{}','::1' -WindowStyle Hidden",
                m(3)
            )
        } else {
            format!("Start-Process sleep -ArgumentList '{}'", m(3))
        };
        out.push(Job {
            name: "stuck in a call",
            command: format!(
                "$null = Start-Job {{ {program}; [Threading.Thread]::Sleep(600000) }}"
            ),
            marks: vec![m(3)],
            takes: Takes::Not,
        });
        return out;
    }
    // A pipeline: both of its programs get the signal.
    out.push(Job {
        name: "pipeline",
        command: sh_job(
            dir,
            "pipeline",
            &format!("sleep {} | sleep {}\n", m(1), m(2)),
        ),
        marks: vec![m(1), m(2)],
        takes: Takes::Stops,
    });
    // It cleans up for a few seconds (a program it started in the background, which the
    // interrupt does not reach, ended last).
    out.push(Job {
        name: "slow to stop",
        command: sh_job(
            dir,
            "slow",
            &format!(
                "trap 'sleep 3; kill $!; exit' INT\nsleep {} &\nwait\n",
                m(4)
            ),
        ),
        marks: vec![m(4)],
        takes: Takes::Slowly,
    });
    out.push(Job {
        name: "ignores the interrupt",
        command: sh_job(dir, "stubborn", &format!("trap '' INT\nsleep {}\n", m(3))),
        marks: vec![m(3)],
        takes: Takes::Not,
    });
    if cfg!(windows) {
        // A Windows program under a script of Git Bash's (as `npm run dev &` runs node): Git Bash
        // cannot signal it, and a job's Ctrl+C is off in Windows; node stops on Ctrl+Break.
        if on_path("node").is_some() {
            out.push(Job {
                name: "windows program under a script",
                command: sh_job(
                    dir,
                    "node",
                    &format!("node -e 'setTimeout(() => {{}}, {}000)'\n", m(5)),
                ),
                marks: vec![m(5)],
                takes: Takes::Stops,
            });
        }
        // ping goes on after Ctrl+Break: the kill ends it.
        out.push(Job {
            name: "windows program",
            command: format!("ping -n {} ::1 > /dev/null &", m(6)),
            marks: vec![m(6)],
            takes: Takes::Not,
        });
    }
    out
}

/// Whether a process with `mark` in its command line runs.
fn alive(mark: u32) -> bool {
    if cfg!(windows) {
        let script = format!(
            "@(Get-CimInstance Win32_Process | Where-Object {{ $_.ProcessId -ne $PID -and $_.CommandLine -like '*{mark}*' }}).Count"
        );
        let out = Command::new("powershell")
            .args(["-NoProfile", "-NonInteractive", "-Command", &script])
            .output()
            .unwrap();
        String::from_utf8_lossy(&out.stdout).trim() != "0"
    } else {
        Command::new("pgrep")
            .args(["-f", &mark.to_string()])
            .output()
            .unwrap()
            .status
            .success()
    }
}

/// Ends what is left of a job's processes, also when a test failed.
struct Leftovers(Vec<u32>);

impl Drop for Leftovers {
    fn drop(&mut self) {
        for mark in &self.0 {
            if cfg!(windows) {
                let script = format!(
                    "Get-CimInstance Win32_Process | Where-Object {{ $_.ProcessId -ne $PID -and $_.CommandLine -like '*{mark}*' }} | ForEach-Object {{ Stop-Process -Id $_.ProcessId -Force -ErrorAction Ignore }}"
                );
                let _ = Command::new("powershell")
                    .args(["-NoProfile", "-NonInteractive", "-Command", &script])
                    .output();
            } else {
                let _ = Command::new("pkill")
                    .args(["-KILL", "-f", &mark.to_string()])
                    .output();
            }
        }
    }
}

/// The ids in each `Jobs=` report in `text`, in order.
fn reports(text: &str) -> Vec<Vec<String>> {
    text.match_indices("633;P;Jobs=")
        .filter_map(|(at, m)| {
            let rest = &text[at + m.len()..];
            let end = rest.find('\x07')?;
            Some(
                rest[..end]
                    .split(',')
                    .filter(|s| !s.is_empty())
                    .map(str::to_owned)
                    .collect(),
            )
        })
        .collect()
}

/// The key that stops job `id` with `signal`, and its data keys (`stopKeys` in the app).
fn stop_keys(keys: &Keys, id: &str, signal: u8) -> String {
    let n: u32 = id.parse().unwrap();
    let mut out = keys.stop.to_owned();
    for i in 0..8 {
        out.push_str(&keys.data(u8::try_from((n >> (28 - 4 * i)) & 15).unwrap()));
    }
    out.push_str(&keys.data(signal));
    out
}

/// Waits until no process with one of `marks` runs.
fn gone(what: &str, marks: &[u32]) {
    let end = Instant::now() + Duration::from_secs(15);
    while marks.iter().any(|&m| alive(m)) {
        assert!(Instant::now() < end, "{what}: its processes still run");
        std::thread::sleep(Duration::from_millis(200));
    }
}

#[test]
fn a_background_job_is_stopped_with_its_processes() {
    let mut all = cases();
    // PowerShell 7 elsewhere than Windows, too.
    if !cfg!(windows)
        && let Some(program) = on_path("pwsh")
    {
        all.push(Case {
            name: "pwsh",
            shell: Shell::PowerShell,
            program,
        });
    }
    // Numbers no other process has in its command line (five digits, unique to the run and case).
    let base = 30_000 + std::process::id() % 300 * 100;
    for (i, case) in all.iter().enumerate() {
        let base = base + u32::try_from(i).unwrap() * 10;
        let dir = std::env::temp_dir().join(format!(
            "termwire-stop-{}-{}",
            std::process::id(),
            case.name.replace(' ', "-")
        ));
        std::fs::create_dir_all(&dir).unwrap();
        for job in jobs(case, base, &dir) {
            check(case, &job);
        }
        let _ = std::fs::remove_dir_all(&dir);
    }
}

fn check(case: &Case, job: &Job) {
    let what = format!("{}: {}", case.name, job.name);
    let _left = Leftovers(job.marks.clone());
    let nonce = nonce();
    let mut t = start(case, false, &nonce, "stop");
    t.wait("prompt", 0, |t| {
        t.find(&format!("633;P;Keys={nonce};"))
            .is_some_and(|at| has_input_mark(&t[at..]))
    });
    let text = t.text();
    let keys = if text.contains(&format!("Keys={nonce};ps")) {
        &PS
    } else if text.contains(&format!("Keys={nonce};f")) {
        &FN
    } else {
        &CSI
    };
    t.quiet();

    // The job, reported at the next prompt.
    let from = t.len();
    let mut parts = command_parts(keys, &job.command).into_iter();
    t.send(&parts.next().unwrap());
    for (i, part) in parts.enumerate() {
        let got = format!("633;P;Got={nonce};{}\x07", (i + 1) * PART);
        t.wait("acknowledged part", from, |t| t.contains(&got));
        t.send(&part);
    }
    t.wait(&format!("{what}: report of the job"), from, |t| {
        reports(t).last().is_some_and(|ids| ids.len() == 1)
    });
    let id = reports(&t.text()[from..]).pop().unwrap().remove(0);
    for &mark in &job.marks {
        let end = Instant::now() + Duration::from_secs(15);
        while !alive(mark) {
            assert!(
                Instant::now() < end,
                "{what}: the job's process {mark} did not start"
            );
            std::thread::sleep(Duration::from_millis(200));
        }
    }
    t.quiet();

    // The interrupt: the shell answers with its jobs at once.
    let from = t.len();
    t.send(&stop_keys(keys, &id, INT));
    t.wait_up_to(
        ANSWER,
        &format!("{what}: report after the interrupt"),
        from,
        |t| !reports(t).is_empty(),
    );
    let first = reports(&t.text()[from..]).remove(0);
    match job.takes {
        Takes::Stops => {}
        Takes::Slowly | Takes::Not => {
            assert!(
                first.contains(&id),
                "{what}: the job is not reported running after the interrupt: {:?}",
                t.text()
            );
            assert!(
                job.marks.iter().all(|&m| alive(m)) || job.takes == Takes::Slowly,
                "{what}: the job's processes ended on the interrupt"
            );
        }
    }
    if job.takes == Takes::Not {
        // Then the kill.
        let from = t.len();
        t.send(&stop_keys(keys, &id, KILL));
        t.wait_up_to(
            ANSWER,
            &format!("{what}: report after the kill"),
            from,
            |t| !reports(t).is_empty(),
        );
        t.wait(&format!("{what}: job gone after the kill"), from, |t| {
            reports(t).last().is_some_and(|ids| !ids.contains(&id))
        });
    } else {
        t.wait(
            &format!("{what}: job gone after the interrupt"),
            from,
            |t| reports(t).last().is_some_and(|ids| !ids.contains(&id)),
        );
    }
    gone(&what, &job.marks);
}
