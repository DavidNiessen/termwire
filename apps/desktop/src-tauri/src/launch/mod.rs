// SPDX-License-Identifier: GPL-3.0-or-later
//! Tabs requested from outside the app: the command line of the first launch, a second launch
//! (forwarded by `tauri-plugin-single-instance`), `ssh://` links and, on macOS, files and
//! folders opened with Termwire (scripts run in a terminal, other files open in the editor).
//!
//! Requests wait in a queue until the UI takes them. The UI only does so while the vault is
//! unlocked: the lock screen covers every tab, and locking closes them, so a terminal opened
//! behind it would be killed on unlock anyway. Local terminals need no secrets, but they wait
//! too, so what a request opens is always in front of the user.

pub mod types;

#[cfg(desktop)]
pub mod args;
#[cfg(desktop)]
pub mod integration;
#[cfg(desktop)]
mod ssh_url;
#[cfg(desktop)]
pub mod wait;

#[cfg(desktop)]
pub use runtime::*;

#[cfg(desktop)]
mod runtime {
    use super::types::LaunchRequest;
    use parking_lot::Mutex;
    use std::collections::VecDeque;
    use tauri::{Emitter, Manager};

    /// Emitted (without payload) when requests were queued.
    pub const LAUNCH_EVENT: &str = "launch://request";
    /// Requests kept while the vault is locked; older ones are dropped.
    const MAX_QUEUED: usize = 16;

    /// Requests not yet taken by the UI.
    #[derive(Debug, Default)]
    pub struct LaunchQueue(Mutex<VecDeque<LaunchRequest>>);

    impl LaunchQueue {
        fn push(&self, requests: Vec<LaunchRequest>) {
            let mut q = self.0.lock();
            q.extend(requests);
            while q.len() > MAX_QUEUED {
                q.pop_front();
            }
        }

        /// Takes every queued request.
        pub fn take(&self) -> Vec<LaunchRequest> {
            self.0.lock().drain(..).collect()
        }
    }

    fn enqueue(app: &tauri::AppHandle, requests: Vec<LaunchRequest>) {
        if requests.is_empty() {
            return;
        }
        // Programs waiting for these files must not wait forever if the app quits first.
        if let Some(pending) = app.try_state::<super::wait::PendingMarkers>() {
            for r in &requests {
                if let LaunchRequest::Open { wait: Some(m), .. } = r {
                    pending.add(m);
                }
            }
        }
        if let Some(q) = app.try_state::<LaunchQueue>() {
            q.push(requests);
            let _ = app.emit(LAUNCH_EVENT, ());
        }
    }

    /// Handles a command line: that of this process, or one a second launch forwarded.
    pub fn handle_args(app: &tauri::AppHandle, argv: &[String], cwd: &str) {
        #[cfg(windows)]
        if let Some(request) = bare_launch(argv, cwd) {
            enqueue(app, vec![request]);
            return;
        }
        match super::args::parse(argv, cwd) {
            Ok(requests) => enqueue(app, requests),
            Err(e) => log::warn!("ignoring the command line: {e}"),
        }
    }

    /// `termwire` or `tw` typed into Explorer's address bar, Run or a shell: a tab in that
    /// folder (see [`super::args::bare_launch`]).
    #[cfg(windows)]
    fn bare_launch(argv: &[String], cwd: &str) -> Option<LaunchRequest> {
        let exe = std::env::current_exe().ok();
        let src = std::path::Path::new(env!("CARGO_MANIFEST_DIR"));
        // A development build (`pnpm dev`) starts in its source folder, not in its own.
        let dev = if cfg!(debug_assertions) {
            vec![Some(src), src.parent()]
        } else {
            Vec::new()
        };
        let own_dirs: Vec<String> = exe
            .as_deref()
            .and_then(std::path::Path::parent)
            .into_iter()
            .chain(dev.into_iter().flatten())
            .map(|d| d.to_string_lossy().into_owned())
            .collect();
        let own_dirs: Vec<&str> = own_dirs.iter().map(String::as_str).collect();
        let system_dir = std::env::var("SystemRoot")
            .or_else(|_| std::env::var("windir"))
            .ok();
        super::args::bare_launch(argv, cwd, &own_dirs, system_dir.as_deref())
    }

    /// Handles URLs macOS opened the app with: `ssh://` links and Finder files and folders.
    #[cfg(target_os = "macos")]
    pub fn handle_opened(app: &tauri::AppHandle, urls: &[tauri::Url]) {
        let requests = urls
            .iter()
            .take(MAX_QUEUED)
            .filter_map(|url| match opened(url) {
                Ok(r) => r,
                Err(e) => {
                    log::warn!("ignoring {}: {e}", url.scheme());
                    None
                }
            })
            .collect();
        enqueue(app, requests);
    }

    #[cfg(target_os = "macos")]
    fn opened(url: &tauri::Url) -> Result<Option<LaunchRequest>, String> {
        use std::os::unix::fs::PermissionsExt;
        if url.scheme().eq_ignore_ascii_case("ssh") {
            return super::ssh_url::parse(url.as_str()).map(Some);
        }
        if url.scheme() != "file" {
            return Err("unsupported URL".into());
        }
        let path = url.to_file_path().map_err(|()| "not a local file")?;
        let local =
            |program: Option<String>, cwd: Option<String>, confirm: bool| LaunchRequest::Local {
                program,
                args: Vec::new(),
                cwd,
                title: None,
                confirm,
            };
        if path.is_dir() {
            return Ok(Some(local(
                None,
                Some(path.to_string_lossy().into_owned()),
                false,
            )));
        }
        // Documents other than shell scripts (Termwire set as their default app, or "Open
        // With"): the editor.
        if !super::args::is_shell_script(&path) {
            return Ok(Some(LaunchRequest::Open {
                path: path.to_string_lossy().into_owned(),
                line: None,
                column: None,
                wait: None,
            }));
        }
        let meta = std::fs::metadata(&path).map_err(|e| e.to_string())?;
        let parent = path.parent().map(|p| p.to_string_lossy().into_owned());
        // Like Terminal.app: only executable scripts run; others open a shell next to them.
        if meta.permissions().mode() & 0o111 == 0 {
            log::info!("{} is not executable; opening its folder", path.display());
            return Ok(Some(local(None, parent, false)));
        }
        Ok(Some(local(
            Some(path.to_string_lossy().into_owned()),
            None,
            quarantined(&path),
        )))
    }

    /// Whether macOS marked `path` as downloaded from the internet.
    #[cfg(target_os = "macos")]
    fn quarantined(path: &std::path::Path) -> bool {
        std::process::Command::new("/usr/bin/xattr")
            .args(["-p", "com.apple.quarantine"])
            .arg(path)
            .output()
            .is_ok_and(|o| o.status.success())
    }
}
