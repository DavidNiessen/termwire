// SPDX-License-Identifier: GPL-3.0-or-later
//! macOS: the quick terminal joins every Space, including those of apps in full screen.
//!
//! Tauri's "visible on all workspaces" sets only `CanJoinAllSpaces`; a window also needs
//! `FullScreenAuxiliary` to appear over an app in full screen.
#![allow(unsafe_code)]

use objc2_app_kit::{NSWindow, NSWindowCollectionBehavior};

/// Lets `window` show over full-screen apps and on every Space. Runs on the main thread.
pub fn show_over_full_screen(window: &tauri::WebviewWindow) {
    let target = window.clone();
    let _ = window.run_on_main_thread(move || {
        let Ok(ptr) = target.ns_window() else {
            return;
        };
        if ptr.is_null() {
            return;
        }
        // SAFETY: `ns_window` returns the window's live `NSWindow` (retained by the window,
        // which `target` keeps alive), and this runs on the main thread as AppKit requires.
        let ns_window: &NSWindow = unsafe { &*ptr.cast::<NSWindow>() };
        let behavior = ns_window.collectionBehavior()
            | NSWindowCollectionBehavior::CanJoinAllSpaces
            | NSWindowCollectionBehavior::FullScreenAuxiliary;
        ns_window.setCollectionBehavior(behavior);
    });
}
