// SPDX-License-Identifier: GPL-3.0-or-later
//! macOS: the quick terminal is a non-activating panel that joins every Space.
//!
//! Showing a window with focus normally activates its app ([`tauri::WebviewWindow::set_focus`]
//! calls `activateIgnoringOtherApps:`), and activating an app brings all of its windows to the
//! front: the main window would come up behind the quick terminal, on top of the app the user
//! was in. Spotlight-style windows avoid that by being an `NSPanel` with the
//! `NSWindowStyleMaskNonactivatingPanel` style: such a panel takes the keyboard while its app
//! stays in the background, and when it hides the keyboard goes back to the app that had it.
//!
//! Tao only makes `NSWindow`s, so [`make_panel`] turns the quick terminal's window into a panel
//! once, right after it is created, by changing its class to [`QuickPanel`] (a subclass of
//! `NSPanel`). AppKit only honours the non-activating style on panels (on a plain window it
//! logs "NSWindow does not support nonactivating panel styleMask" and ignores it).
//!
//! Tauri's "visible on all workspaces" sets only `CanJoinAllSpaces`; a window also needs
//! `FullScreenAuxiliary` to appear over an app in full screen.
#![allow(unsafe_code)]

use std::sync::atomic::{AtomicBool, Ordering};

use objc2::runtime::{AnyClass, AnyObject, NSObject, NSObjectProtocol};
use objc2::{ClassType, MainThreadOnly, define_class};
use objc2_app_kit::{
    NSPanel, NSResponder, NSWindow, NSWindowCollectionBehavior, NSWindowStyleMask,
};

define_class!(
    // SAFETY: `NSPanel` may be subclassed and has no requirements for subclasses. The class adds
    // no instance variables and no `dealloc`, so it can take over an object allocated as tao's
    // window class (see `make_panel`).
    #[unsafe(super(NSPanel, NSWindow, NSResponder, NSObject))]
    #[thread_kind = MainThreadOnly]
    #[name = "TermwireQuickPanel"]
    struct QuickPanel;

    impl QuickPanel {
        /// A borderless window cannot take the keyboard unless it says it can.
        #[unsafe(method(canBecomeKeyWindow))]
        fn can_become_key_window(&self) -> bool {
            true
        }

        /// The main window stays the app's main window (its menus keep acting on it).
        #[unsafe(method(canBecomeMainWindow))]
        fn can_become_main_window(&self) -> bool {
            false
        }
    }
);

/// Whether the quick terminal's window is a non-activating panel. If it could not be made one,
/// it is shown the way other windows are: with its app activated.
static IS_PANEL: AtomicBool = AtomicBool::new(false);

/// Whether the quick terminal shows without activating the app (see the module docs).
pub fn is_panel() -> bool {
    IS_PANEL.load(Ordering::Acquire)
}

/// Makes `window` a non-activating panel that shows over full-screen apps and on every Space.
/// Call it once, while the window is hidden. Runs on the main thread.
pub fn make_panel(window: &tauri::WebviewWindow) {
    let target = window.clone();
    let _ = window.run_on_main_thread(move || {
        IS_PANEL.store(false, Ordering::Release);
        let Some(ns_window) = ns_window(&target) else {
            log::warn!("the quick terminal has no NSWindow: it activates the app when it shows");
            return;
        };
        let behavior = ns_window.collectionBehavior()
            | NSWindowCollectionBehavior::CanJoinAllSpaces
            | NSWindowCollectionBehavior::FullScreenAuxiliary;
        ns_window.setCollectionBehavior(behavior);

        if !ns_window.isKindOfClass(QuickPanel::class()) {
            let from = AnyObject::class(ns_window);
            if !can_become_panel(from) {
                log::warn!(
                    "the quick terminal's window class {} cannot become a panel: it activates \
                     the app when it shows",
                    from.name().to_string_lossy()
                );
                return;
            }
            // SAFETY: on the main thread, before AppKit or tao have shown the window. The new
            // class is an `NSWindow` subclass whose instances need no more memory than the
            // window's own class allocated (checked above), and it overrides no method tao's
            // class relies on except `canBecomeKeyWindow`/`canBecomeMainWindow` (tao answers
            // them with its `focusable` setting, which the quick terminal never turns off).
            // Tao keeps reading its own instance variables at their offsets in the same
            // object, which `QuickPanel` leaves alone (it has none).
            unsafe {
                objc2::ffi::object_setClass(
                    std::ptr::from_ref::<NSWindow>(ns_window)
                        .cast_mut()
                        .cast::<AnyObject>(),
                    QuickPanel::class(),
                );
            }
        }
        // SAFETY: the window's class is now `QuickPanel`, an `NSPanel`.
        let panel: &NSPanel = unsafe { &*std::ptr::from_ref::<NSWindow>(ns_window).cast() };
        panel.setStyleMask(panel.styleMask() | NSWindowStyleMask::NonactivatingPanel);
        // A panel hides when its app deactivates by default; the quick terminal hides by its
        // own settings (on blur, or never).
        panel.setHidesOnDeactivate(false);
        panel.setBecomesKeyOnlyIfNeeded(false);
        panel.setFloatingPanel(true);
        IS_PANEL.store(true, Ordering::Release);
    });
}

/// Brings the panel to the front with the keyboard, without activating the app (which would
/// bring all of its windows to the front too). Runs on the main thread.
pub fn make_key(window: &tauri::WebviewWindow) -> tauri::Result<()> {
    let target = window.clone();
    window.run_on_main_thread(move || {
        if let Some(ns_window) = ns_window(&target) {
            // `orderFrontRegardless`: in front even while another app is active.
            ns_window.orderFrontRegardless();
            ns_window.makeKeyWindow();
        }
    })
}

/// Whether instances of `class` (the window's class, allocated by tao) may take on the class
/// [`QuickPanel`]: both must be windows, and a panel must fit in the memory of `class`.
fn can_become_panel(class: &AnyClass) -> bool {
    let window = NSWindow::class();
    let panel = QuickPanel::class();
    let mut c = Some(class);
    let mut is_window = false;
    while let Some(k) = c {
        if std::ptr::eq(k, window) {
            is_window = true;
            break;
        }
        c = k.superclass();
    }
    is_window && panel.instance_size() <= class.instance_size()
}

/// The window's `NSWindow`, on the main thread.
fn ns_window(window: &tauri::WebviewWindow) -> Option<&NSWindow> {
    let ptr = window.ns_window().ok()?;
    if ptr.is_null() {
        return None;
    }
    // SAFETY: `ns_window` returns the window's live `NSWindow`, retained by the window (which the
    // caller keeps alive for longer than the reference is used), and callers run on the main
    // thread as AppKit requires.
    Some(unsafe { &*ptr.cast::<NSWindow>() })
}
