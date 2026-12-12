// SPDX-License-Identifier: GPL-3.0-or-later
//! The quick terminal at run time: its hotkey, its window, showing and hiding it.

use super::geometry::{self, Rect};
use super::hotkey::HotkeyProblem;
use super::{
    APPLE, HotkeySupport, LABEL, QuickTerminalEdge, QuickTerminalScreen, QuickTerminalSettings,
    QuickTerminalStatus, SETTINGS_FILE,
};
use crate::error::{CmdError, CmdResult};
use parking_lot::Mutex;
use serde::Serialize;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, Instant};
use tauri::{
    AppHandle, Emitter, Manager, PhysicalPosition, PhysicalSize, WebviewUrl, WebviewWindow,
    WebviewWindowBuilder, WindowEvent,
};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, ShortcutState};

/// Emitted to the quick terminal's window each time it shows (payload: [`Shown`]).
pub const SHOWN_EVENT: &str = "quick://shown";
/// Emitted to the quick terminal's window when it hides.
pub const HIDDEN_EVENT: &str = "quick://hidden";
/// Emitted to every window when the settings change.
pub const CHANGED_EVENT: &str = "quick://changed";

/// Presses of the hotkey closer together than this are one (a held key repeats).
const KEY_REPEAT: Duration = Duration::from_millis(250);
/// Focus lost this soon after showing does not hide it (some window managers move the focus
/// around while a window maps).
const BLUR_GRACE: Duration = Duration::from_millis(400);

/// What the quick terminal's window is told when it shows.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct Shown {
    edge: QuickTerminalEdge,
}

/// The quick terminal's settings and state (managed).
pub struct QuickTerminal {
    file: PathBuf,
    support: HotkeySupport,
    state: Mutex<State>,
    /// Shows and hides one at a time. Held across window calls, so only taken off the main
    /// thread (window calls may wait for it).
    busy: tokio::sync::Mutex<()>,
}

#[derive(Debug, Default)]
struct State {
    settings: QuickTerminalSettings,
    /// The hotkey registered with the OS.
    registered: Option<String>,
    /// Why the saved hotkey is not registered.
    problem: Option<HotkeyProblem>,
    last_toggle: Option<Instant>,
    shown_at: Option<Instant>,
    /// Whether another Termwire window had the focus when it showed.
    was_active: bool,
}

impl std::fmt::Debug for QuickTerminal {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("QuickTerminal")
            .field("support", &self.support)
            .finish_non_exhaustive()
    }
}

impl QuickTerminal {
    fn new(data_dir: &Path) -> Self {
        let file = data_dir.join(SETTINGS_FILE);
        let settings =
            QuickTerminalSettings::from_json(std::fs::read(&file).ok().as_deref(), APPLE);
        Self {
            file,
            support: super::hotkey_support(|k| std::env::var(k).ok()),
            state: Mutex::new(State {
                settings,
                ..State::default()
            }),
            busy: tokio::sync::Mutex::new(()),
        }
    }

    fn settings(&self) -> QuickTerminalSettings {
        self.state.lock().settings.clone()
    }
}

fn quick(app: &AppHandle) -> Option<Arc<QuickTerminal>> {
    app.try_state::<Arc<QuickTerminal>>()
        .map(|s| s.inner().clone())
}

/// Sets the quick terminal up at start: loads its settings and registers its hotkey.
pub fn init(app: &AppHandle, data_dir: &Path) {
    let q = Arc::new(QuickTerminal::new(data_dir));
    app.manage(q);
    apply_hotkey(app);
    // The app quits when its main window closes: the hidden quick terminal goes with it (else
    // it would keep the app running with no window to show).
    if let Some(main) = app.get_webview_window("main") {
        let handle = app.clone();
        main.on_window_event(move |event| {
            if matches!(event, WindowEvent::Destroyed) {
                close_window(&handle);
            }
        });
    }
}

/// The settings and state for the UI.
pub fn status(app: &AppHandle) -> QuickTerminalStatus {
    let Some(q) = quick(app) else {
        return QuickTerminalStatus {
            supported: false,
            hotkeys: HotkeySupport::Unsupported,
            settings: QuickTerminalSettings::default(),
            registered: false,
            problem: None,
            rejected: None,
            toggle_command: super::toggle_command(),
        };
    };
    let s = q.state.lock();
    QuickTerminalStatus {
        supported: true,
        hotkeys: q.support,
        settings: s.settings.clone(),
        registered: s.registered.is_some(),
        problem: s.problem,
        rejected: None,
        toggle_command: super::toggle_command(),
    }
}

/// Saves new settings and applies them: the hotkey is registered again, a visible quick
/// terminal moves to its new place, and turning it off closes it and its shell.
pub fn save(app: &AppHandle, settings: QuickTerminalSettings) -> CmdResult<QuickTerminalStatus> {
    let q = quick(app).ok_or_else(|| CmdError::internal("the quick terminal is not set up"))?;
    let (mut clean, hotkey) = settings.sanitized(APPLE);
    let rejected = hotkey.err();
    if rejected.is_some() {
        // The previous hotkey stays.
        clean.hotkey = q.settings().hotkey;
    }
    let bytes = serde_json::to_vec_pretty(&clean).map_err(|e| CmdError::internal(e.to_string()))?;
    crate::agent::endpoint::write_private(&q.file, &bytes)
        .map_err(|e| CmdError::internal(format!("could not save the settings: {e}")))?;
    let enabled = clean.enabled;
    q.state.lock().settings = clean;
    apply_hotkey(app);
    if enabled {
        let handle = app.clone();
        tauri::async_runtime::spawn(async move { replace(&handle).await });
    } else {
        close_window(app);
    }
    let _ = app.emit(CHANGED_EVENT, ());
    let mut status = status(app);
    status.rejected = rejected;
    Ok(status)
}

/// Registers the saved hotkey (and releases the one registered before), recording why it
/// could not be registered.
fn apply_hotkey(app: &AppHandle) {
    let Some(q) = quick(app) else {
        return;
    };
    let (previous, wanted) = {
        let mut s = q.state.lock();
        let wanted = s.settings.hotkey.clone().filter(|_| s.settings.enabled);
        s.problem = None;
        (s.registered.take(), wanted)
    };
    let shortcuts = app.global_shortcut();
    if let Some(old) = previous
        && let Err(e) = shortcuts.unregister(old.as_str())
    {
        log::warn!("could not release the quick terminal's hotkey: {e}");
    }
    let Some(hotkey) = wanted else {
        return;
    };
    if q.support != HotkeySupport::Available {
        q.state.lock().problem = Some(HotkeyProblem::Unavailable);
        return;
    }
    let result = shortcuts.on_shortcut(hotkey.as_str(), |app, _, event| {
        if event.state == ShortcutState::Pressed {
            toggle(app);
        }
    });
    let mut s = q.state.lock();
    match result {
        Ok(()) => s.registered = Some(hotkey),
        Err(e) => {
            log::warn!("could not register the quick terminal's hotkey {hotkey}: {e}");
            s.problem = Some(HotkeyProblem::Taken);
        }
    }
}

/// Shows the quick terminal, or hides it if it has the focus (the hotkey, `--toggle-quick`,
/// the command palette). A visible one without the focus gets it.
pub fn toggle(app: &AppHandle) {
    let Some(q) = quick(app) else {
        return;
    };
    {
        let mut s = q.state.lock();
        if !s.settings.enabled {
            log::info!("the quick terminal is turned off (Settings → Terminal)");
            return;
        }
        let now = Instant::now();
        if s.last_toggle
            .is_some_and(|t| now.duration_since(t) < KEY_REPEAT)
        {
            return;
        }
        s.last_toggle = Some(now);
    }
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let _busy = q.busy.lock().await;
        let result = match app.get_webview_window(LABEL) {
            Some(w) if w.is_visible().unwrap_or(false) => {
                if w.is_focused().unwrap_or(false) {
                    hide_window(&app, &q, &w, true)
                } else {
                    q.state.lock().shown_at = Some(Instant::now());
                    w.set_focus()
                }
            }
            _ => show_window(&app, &q),
        };
        if let Err(e) = result {
            log::warn!("could not show or hide the quick terminal: {e}");
        }
    });
}

/// Hides the quick terminal (its shell keeps running).
pub fn hide(app: &AppHandle) {
    let Some(q) = quick(app) else {
        return;
    };
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let _busy = q.busy.lock().await;
        if let Some(w) = app.get_webview_window(LABEL)
            && w.is_visible().unwrap_or(false)
            && let Err(e) = hide_window(&app, &q, &w, true)
        {
            log::warn!("could not hide the quick terminal: {e}");
        }
    });
}

/// Hides the quick terminal and brings up the main window (to unlock the vault there).
pub fn open_main(app: &AppHandle) {
    let Some(q) = quick(app) else {
        return;
    };
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let _busy = q.busy.lock().await;
        if let Some(w) = app.get_webview_window(LABEL)
            && w.is_visible().unwrap_or(false)
        {
            let _ = hide_window(&app, &q, &w, false);
        }
        if let Some(main) = app.get_webview_window("main") {
            let _ = main.show();
            let _ = main.unminimize();
            let _ = main.set_focus();
        }
    });
}

/// Moves a visible quick terminal to the place its settings give it now.
async fn replace(app: &AppHandle) {
    let Some(q) = quick(app) else {
        return;
    };
    let _busy = q.busy.lock().await;
    if let Some(w) = app.get_webview_window(LABEL)
        && w.is_visible().unwrap_or(false)
    {
        let _ = place(app, &w, &q.settings());
    }
}

/// Closes the quick terminal's window and the sessions it opened.
fn close_window(app: &AppHandle) {
    if let Some(w) = app.get_webview_window(LABEL) {
        app.state::<crate::sessions::SessionManager>()
            .close_window(LABEL);
        if let Err(e) = w.destroy() {
            log::warn!("could not close the quick terminal: {e}");
        }
    }
}

fn show_window(app: &AppHandle, q: &QuickTerminal) -> tauri::Result<()> {
    let settings = q.settings();
    let window = match app.get_webview_window(LABEL) {
        Some(w) => w,
        None => create(app)?,
    };
    // Whether the user was in another Termwire window: hiding goes back to it. Else (another
    // app had the focus) hiding gives the focus back to that app.
    let was_active = app
        .webview_windows()
        .values()
        .any(|w| w.label() != LABEL && w.is_focused().unwrap_or(false));
    place(app, &window, &settings)?;
    {
        let mut s = q.state.lock();
        s.was_active = was_active;
        s.shown_at = Some(Instant::now());
    }
    window.show()?;
    // Some window managers place a window themselves when it maps.
    place(app, &window, &settings)?;
    window.set_focus()?;
    app.emit_to(
        LABEL,
        SHOWN_EVENT,
        Shown {
            edge: settings.edge,
        },
    )?;
    Ok(())
}

/// Hides the window. `give_back`: the focus goes back to where it was before it showed (not
/// when another window took it).
fn hide_window(
    app: &AppHandle,
    q: &QuickTerminal,
    window: &WebviewWindow,
    give_back: bool,
) -> tauri::Result<()> {
    let was_active = {
        let mut s = q.state.lock();
        s.shown_at = None;
        std::mem::take(&mut s.was_active)
    };
    window.hide()?;
    let _ = app.emit_to(LABEL, HIDDEN_EVENT, ());
    if !give_back {
        return Ok(());
    }
    if was_active {
        if let Some(main) = app.get_webview_window("main")
            && main.is_visible().unwrap_or(false)
        {
            let _ = main.set_focus();
        }
    } else {
        // macOS gives the focus to the app's next window, not back to the app that had it:
        // hiding the app hands it back. Elsewhere the window manager does that by itself.
        #[cfg(target_os = "macos")]
        let _ = app.hide();
    }
    Ok(())
}

/// Focus went to another window: hides the quick terminal if its settings say so.
fn on_blur(app: &AppHandle) {
    let Some(q) = quick(app) else {
        return;
    };
    {
        let s = q.state.lock();
        if !s.settings.hide_on_blur || s.shown_at.is_none_or(|t| t.elapsed() < BLUR_GRACE) {
            return;
        }
    }
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let _busy = q.busy.lock().await;
        let Some(w) = app.get_webview_window(LABEL) else {
            return;
        };
        // The focus may have come back meanwhile (a menu of the window itself).
        if w.is_visible().unwrap_or(false)
            && !w.is_focused().unwrap_or(false)
            && let Err(e) = hide_window(&app, &q, &w, false)
        {
            log::warn!("could not hide the quick terminal: {e}");
        }
    });
}

/// Creates the quick terminal's window (hidden).
fn create(app: &AppHandle) -> tauri::Result<WebviewWindow> {
    let window = WebviewWindowBuilder::new(
        app,
        LABEL,
        WebviewUrl::App("index.html?window=quick".into()),
    )
    .title("Termwire")
    .decorations(false)
    .resizable(false)
    .maximizable(false)
    .minimizable(false)
    .skip_taskbar(true)
    .always_on_top(true)
    .visible_on_all_workspaces(true)
    .visible(false)
    .focused(true)
    .inner_size(800.0, 400.0)
    .build()?;
    let handle = app.clone();
    window.on_window_event(move |event| match event {
        WindowEvent::Focused(false) => on_blur(&handle),
        // Alt+F4 and the like hide it: closing would end its shell.
        WindowEvent::CloseRequested { api, .. } => {
            api.prevent_close();
            hide(&handle);
        }
        WindowEvent::Destroyed => {
            handle
                .state::<crate::sessions::SessionManager>()
                .close_window(LABEL);
        }
        _ => {}
    });
    #[cfg(target_os = "macos")]
    super::macos::show_over_full_screen(&window);
    Ok(window)
}

/// Sizes and moves the window along its edge of the chosen screen.
fn place(
    app: &AppHandle,
    window: &WebviewWindow,
    settings: &QuickTerminalSettings,
) -> tauri::Result<()> {
    let Some(rect) = target(app, settings) else {
        return Ok(());
    };
    window.set_size(PhysicalSize::new(rect.width, rect.height))?;
    window.set_position(PhysicalPosition::new(rect.x, rect.y))
}

/// The quick terminal's rectangle: on the screen with the mouse pointer (or the main screen).
fn target(app: &AppHandle, settings: &QuickTerminalSettings) -> Option<Rect> {
    let monitors = app.available_monitors().unwrap_or_default();
    let bounds = |m: &tauri::Monitor| Rect {
        x: m.position().x,
        y: m.position().y,
        width: m.size().width,
        height: m.size().height,
    };
    let under_cursor = match settings.screen {
        QuickTerminalScreen::Cursor => app
            .cursor_position()
            .ok()
            .and_then(|p| monitors.iter().find(|m| bounds(m).contains(p.x, p.y))),
        QuickTerminalScreen::Primary => None,
    };
    let monitor = under_cursor
        .cloned()
        .or_else(|| app.primary_monitor().ok().flatten())
        .or_else(|| monitors.into_iter().next())?;
    let work = monitor.work_area();
    let work = Rect {
        x: work.position.x,
        y: work.position.y,
        width: work.size.width,
        height: work.size.height,
    };
    Some(geometry::place(work, settings.edge, settings.size))
}
