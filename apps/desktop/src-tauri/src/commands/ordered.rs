// SPDX-License-Identifier: GPL-3.0-or-later
//! Runs the commands that read and write vault records in the order the UI sent them, off the
//! main thread.
//!
//! Tauri hands every IPC request to the invoke handler one after another, in arrival order. A
//! synchronous command runs right there (on the main thread, which also draws the windows), so
//! two quick saves of the same document were stored in the order they were sent. An `async`
//! command does not keep that order: the handler only spawns its future, and the command's
//! code, including what comes before its first `.await` and even the parsing of its
//! arguments, runs when the runtime first polls the task, on any of its threads (see
//! `respond_async_serialized` in tauri's `ipc` module). Two saves could then reach the vault
//! lock in either order and the older value would be stored last.
//!
//! So the commands named in [`COMMANDS`] are plain synchronous commands again, and
//! [`invoke_handler`] does not run them where it is called: it puts the whole invoke on one
//! FIFO [`Queue`] served by a thread of its own, at the moment Tauri hands it over. Writes
//! are thus applied in the order they arrived and a read sent after a write sees it, without
//! the main thread waiting for SQLite or decryption.

use std::panic::{AssertUnwindSafe, catch_unwind};
use std::sync::Arc;
use std::sync::mpsc::{Sender, channel};

use crate::error::CmdResult;
use crate::state::AppState;
use tauri::Runtime;
use tauri::ipc::Invoke;
use vault::Vault;

/// The commands run on the queue, in the order they arrive. Each one must be a synchronous
/// `#[tauri::command]`: an `async` one would only be spawned from the queue and lose its
/// place. They read the vault through [`with_vault`], which checks that in debug builds.
pub const COMMANDS: &[&str] = &[
    // Entities (`commands::entities`).
    "list_hosts",
    "save_host",
    "delete_host",
    "resolve_host",
    "list_groups",
    "save_group",
    "delete_group",
    "list_identities",
    "save_identity",
    "delete_identity",
    "list_keys",
    "save_key_meta",
    "delete_key_meta",
    "list_snippets",
    "save_snippet",
    "delete_snippet",
    "list_packages",
    "save_package",
    "delete_package",
    "list_forwards",
    "save_forward",
    "delete_forward",
    "list_known_hosts",
    "save_known_host",
    "delete_known_host",
    "list_runbooks",
    "save_runbook",
    "store_secret",
    "delete_secret",
    "get_settings",
    "save_settings",
    "delete_settings",
    "list_settings",
    // Runbooks and their runs.
    "delete_runbook",
    "list_runbook_runs",
    "delete_runbook_run",
    // Sync targets.
    "sync_list_targets",
    "sync_add_target",
    "sync_remove_target",
];

thread_local! {
    static ON_QUEUE: std::cell::Cell<bool> = const { std::cell::Cell::new(false) };
}

/// Whether the caller runs on a [`Queue`]'s thread.
pub fn on_queue() -> bool {
    ON_QUEUE.with(std::cell::Cell::get)
}

/// [`AppState::with_vault`] for the commands in [`COMMANDS`].
pub fn with_vault<T>(state: &AppState, f: impl FnOnce(&mut Vault) -> CmdResult<T>) -> CmdResult<T> {
    debug_assert!(
        on_queue(),
        "a vault command ran off the ordered queue: list it in commands::ordered::COMMANDS \
         and keep it synchronous"
    );
    state.with_vault(f)
}

type Job = Box<dyn FnOnce() + Send>;

/// Runs jobs one at a time, in the order they were pushed, on a thread of its own.
pub struct Queue {
    tx: Sender<Job>,
}

impl Queue {
    pub fn new(name: &str) -> Self {
        let (tx, rx) = channel::<Job>();
        std::thread::Builder::new()
            .name(name.to_owned())
            .spawn(move || {
                ON_QUEUE.with(|q| q.set(true));
                for job in rx {
                    // A panicking command must not stop the ones after it (in builds that
                    // unwind; release builds abort as on any other thread).
                    if catch_unwind(AssertUnwindSafe(job)).is_err() {
                        log::error!("an ordered command panicked");
                    }
                }
            })
            .expect("spawn the ordered command thread");
        Self { tx }
    }

    /// Queues `job` behind every job pushed before it.
    pub fn push(&self, job: impl FnOnce() + Send + 'static) {
        // The thread lives as long as the queue: it ends only once `tx` is dropped.
        let _ = self.tx.send(Box::new(job));
    }
}

/// Wraps the app's invoke handler so that the commands in [`COMMANDS`] run on one [`Queue`],
/// taking their place in it when Tauri hands them over (in arrival order).
pub fn invoke_handler<R: Runtime>(
    inner: impl Fn(Invoke<R>) -> bool + Send + Sync + 'static,
) -> impl Fn(Invoke<R>) -> bool + Send + Sync + 'static {
    let inner = Arc::new(inner);
    let queue = Queue::new("vault-commands");
    move |invoke: Invoke<R>| {
        if !COMMANDS.contains(&invoke.message.command()) {
            return inner(invoke);
        }
        let inner = Arc::clone(&inner);
        queue.push(move || {
            inner(invoke);
        });
        // Every name in COMMANDS is registered (see the test below).
        true
    }
}

#[cfg(test)]
#[allow(clippy::unwrap_used)]
mod tests {
    use super::*;
    use std::sync::mpsc;
    use std::time::Duration;

    #[test]
    fn runs_jobs_in_push_order_on_its_thread() {
        let q = Queue::new("test-queue");
        let (tx, rx) = mpsc::channel();
        for i in 0..50u64 {
            let tx = tx.clone();
            q.push(move || {
                // Earlier jobs taking longer must not let later ones overtake them.
                std::thread::sleep(Duration::from_micros((50 - i) * 20));
                tx.send((i, on_queue())).unwrap();
            });
        }
        drop(tx);
        let got: Vec<(u64, bool)> = rx.iter().collect();
        assert_eq!(got, (0..50).map(|i| (i, true)).collect::<Vec<_>>());
        assert!(!on_queue());
    }

    #[test]
    fn a_panicking_job_does_not_stop_the_queue() {
        let q = Queue::new("test-queue");
        let (tx, rx) = mpsc::channel();
        q.push(|| panic!("boom"));
        q.push(move || tx.send(()).unwrap());
        rx.recv_timeout(Duration::from_secs(5)).unwrap();
    }

    #[test]
    fn every_ordered_command_is_registered() {
        let bindings = std::fs::read_to_string(crate::BINDINGS_PATH).unwrap();
        for name in COMMANDS {
            assert!(
                bindings.contains(&format!(">(\"{name}\", ")),
                "{name} is not a registered command"
            );
        }
    }
}
