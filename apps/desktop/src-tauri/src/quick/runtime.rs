// SPDX-License-Identifier: GPL-3.0-or-later
//! The quick terminal at run time: its hotkey, its window, showing and hiding it, and moving
//! and resizing it.
//!
//! Moving and resizing are the core's: the window reports pointer moves while its grab bar or
//! an edge is held, and the core reads the pointer itself and places the window (see
//! [`geometry::Drag`]), so it is never placed off screen, even for a moment. On Wayland the
//! compositor moves and resizes it instead (apps cannot place windows there).
//!
//! While the window shows, a watch keeps it wholly on a screen when screens are unplugged,
//! change resolution or scaling, or the OS moves it (Windows' Win+arrow keys).

use super::geometry::{self, Drag, Grip, Placement, Rect, Screen};
use super::hotkey::HotkeyProblem;
use super::{
    APPLE, HotkeySupport, LABEL, PLACEMENT_FILE, QuickTerminalDragMode, QuickTerminalScreen,
    QuickTerminalSettings, QuickTerminalStatus, SETTINGS_FILE,
};
use crate::error::{CmdError, CmdResult};
use parking_lot::Mutex;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, Instant};
use tauri::{
    AppHandle, Emitter, Manager, PhysicalPosition, PhysicalSize, WebviewUrl, WebviewWindow,
    WebviewWindowBuilder, WindowEvent,
};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, ShortcutState};

/// Emitted to the quick terminal's window each time it shows.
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
/// How often the watch checks that the visible window is wholly on a screen.
const WATCH_EVERY: Duration = Duration::from_millis(750);
/// How long the compositor's resizing (Wayland) must rest before the size is saved.
const SAVE_SIZE_AFTER: Duration = Duration::from_millis(400);

/// The quick terminal's settings and state (managed).
pub struct QuickTerminal {
    file: PathBuf,
    placement_file: PathBuf,
    support: HotkeySupport,
    /// Whether the compositor places windows (Wayland).
    compositor_places: bool,
    state: Mutex<State>,
    /// Shows and hides one at a time. Held across window calls, so only taken off the main
    /// thread (window calls may wait for it).
    busy: tokio::sync::Mutex<()>,
}

#[derive(Debug, Default)]
struct State {
    settings: QuickTerminalSettings,
    /// The profile an older version kept in the settings file, until a vault takes it over
    /// ([`vault_opened`]).
    pending_profile: Option<String>,
    /// The hotkey registered with the OS.
    registered: Option<String>,
    /// Why the saved hotkey is not registered.
    problem: Option<HotkeyProblem>,
    last_toggle: Option<Instant>,
    shown_at: Option<Instant>,
    /// Whether another Termwire window had the focus when it showed.
    was_active: bool,
    /// Where the user left the window (saved).
    placement: Option<Placement>,
    /// Where the window is now, as last placed or seen, while it shows.
    placed: Option<Rect>,
    /// The drag in progress.
    drag: Option<Drag>,
    /// Counts shows: a watch ends when the window hides or shows again.
    shows: u64,
    /// Counts the compositor's resizes (Wayland): only the last one of a burst is saved.
    resizes: u64,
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
        let bytes = std::fs::read(&file).ok();
        let settings = QuickTerminalSettings::from_json(bytes.as_deref(), APPLE);
        let pending_profile = super::pending_profile(bytes.as_deref());
        let placement_file = data_dir.join(PLACEMENT_FILE);
        let placement = std::fs::read(&placement_file)
            .ok()
            .and_then(|b| serde_json::from_slice::<Placement>(&b).ok())
            .filter(Placement::is_valid);
        Self {
            file,
            placement_file,
            support: super::hotkey_support(|k| std::env::var(k).ok()),
            compositor_places: super::compositor_places_windows(|k| std::env::var(k).ok()),
            state: Mutex::new(State {
                settings,
                pending_profile,
                placement,
                ..State::default()
            }),
            busy: tokio::sync::Mutex::new(()),
        }
    }

    fn settings(&self) -> QuickTerminalSettings {
        self.state.lock().settings.clone()
    }

    /// Writes `settings` (with the profile waiting for a vault) to the settings file.
    fn write(&self, settings: &QuickTerminalSettings, pending: Option<&str>) -> CmdResult<()> {
        let bytes = settings
            .to_json(pending)
            .map_err(|e| CmdError::internal(e.to_string()))?;
        crate::agent::endpoint::write_private(&self.file, &bytes)
            .map_err(|e| CmdError::internal(format!("could not save the settings: {e}")))
    }
}

/// A vault was unlocked: if an older version kept the quick terminal's profile in the settings
/// file and this vault has that profile (and chose none for the quick terminal), the vault's
/// profiles document takes it over and the file no longer holds it.
pub fn vault_opened(app: &AppHandle) {
    let Some(q) = quick(app) else { return };
    let Some(pending) = q.state.lock().pending_profile.clone() else {
        return;
    };
    let doc = crate::prefs::PROFILES;
    let adopted = app.state::<crate::state::AppState>().with_vault(|v| {
        let Some(adopted) = v
            .get_device_settings(doc)?
            .and_then(|current| super::adopt_profile(&current, &pending))
        else {
            return Ok(false);
        };
        v.put_settings(doc, &adopted, true)?;
        Ok(true)
    });
    match adopted {
        Ok(true) => {
            let settings = {
                let mut s = q.state.lock();
                s.pending_profile = None;
                s.settings.clone()
            };
            if let Err(e) = q.write(&settings, None) {
                log::warn!("could not update the quick terminal settings: {e}");
            }
            log::info!("moved the quick terminal's profile into the unlocked vault");
        }
        Ok(false) => {}
        Err(e) => log::warn!("could not move the quick terminal's profile into the vault: {e}"),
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
            hotkey: None,
            default_hotkey: super::default_hotkey().to_owned(),
            registered: false,
            problem: None,
            rejected: None,
            toggle_command: super::toggle_command(),
            placed: false,
            compositor_places: false,
        };
    };
    let s = q.state.lock();
    QuickTerminalStatus {
        supported: true,
        hotkeys: q.support,
        settings: s.settings.clone(),
        hotkey: s.settings.hotkey.keys().map(str::to_owned),
        default_hotkey: super::default_hotkey().to_owned(),
        registered: s.registered.is_some(),
        problem: s.problem,
        rejected: None,
        toggle_command: super::toggle_command(),
        placed: s.placement.is_some(),
        compositor_places: q.compositor_places,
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
    let pending = q.state.lock().pending_profile.clone();
    q.write(&clean, pending.as_deref())?;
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
        let wanted = s
            .settings
            .hotkey
            .keys()
            .filter(|_| s.settings.enabled)
            .map(str::to_owned);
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
                    focus(&w)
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

/// Moves a visible quick terminal to the screen its settings give it now.
async fn replace(app: &AppHandle) {
    let Some(q) = quick(app) else {
        return;
    };
    let _busy = q.busy.lock().await;
    if let Some(w) = app.get_webview_window(LABEL)
        && w.is_visible().unwrap_or(false)
        && let Err(e) = place(app, &q, &w, true)
    {
        log::warn!("could not place the quick terminal: {e}");
    }
}

/// Forgets where the user left the window: it shows centred again (Settings → Terminal).
pub fn reset_placement(app: &AppHandle) -> CmdResult<()> {
    let q = quick(app).ok_or_else(|| CmdError::internal("the quick terminal is not set up"))?;
    q.state.lock().placement = None;
    match std::fs::remove_file(&q.placement_file) {
        Ok(()) => {}
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
        Err(e) => {
            return Err(CmdError::internal(format!(
                "could not forget the quick terminal's place: {e}"
            )));
        }
    }
    let handle = app.clone();
    tauri::async_runtime::spawn(async move { replace(&handle).await });
    let _ = app.emit(CHANGED_EVENT, ());
    Ok(())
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

fn show_window(app: &AppHandle, q: &Arc<QuickTerminal>) -> tauri::Result<()> {
    let window = match app.get_webview_window(LABEL) {
        Some(w) => w,
        None => create(app, q)?,
    };
    // Whether the user was in another Termwire window: hiding goes back to it. Else (another
    // app had the focus) hiding gives the focus back to that app.
    let was_active = app
        .webview_windows()
        .values()
        .any(|w| w.label() != LABEL && w.is_focused().unwrap_or(false));
    place(app, q, &window, false)?;
    let shows = {
        let mut s = q.state.lock();
        s.was_active = was_active;
        s.shown_at = Some(Instant::now());
        s.drag = None;
        s.shows = s.shows.wrapping_add(1);
        s.shows
    };
    window.show()?;
    // Some window managers place a window themselves when it maps; and a move onto a screen
    // with other scaling lets the OS resize it: placed again, and checked.
    place(app, q, &window, true)?;
    focus(&window)?;
    app.emit_to(LABEL, SHOWN_EVENT, ())?;
    watch(app, q, shows);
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
    end_drag(app, q);
    let was_active = {
        let mut s = q.state.lock();
        s.shown_at = None;
        s.placed = None;
        // Ends the watch.
        s.shows = s.shows.wrapping_add(1);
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
        // The quick terminal's panel never activated the app, so the app the user was in still
        // is the active one and gets the keyboard back by itself, as it does elsewhere from the
        // window manager. Only a window shown the usual way (it could not be made a panel)
        // activated the app: macOS would then give the focus to the app's next window, and
        // hiding the app hands it back.
        #[cfg(target_os = "macos")]
        if !super::macos::is_panel() {
            let _ = app.hide();
        }
    }
    Ok(())
}

/// Gives the window the keyboard. On macOS without activating the app: activating it would
/// bring all of its windows to the front with the quick terminal (see `quick/macos.rs`).
fn focus(window: &WebviewWindow) -> tauri::Result<()> {
    #[cfg(target_os = "macos")]
    if super::macos::is_panel() {
        return super::macos::make_key(window);
    }
    window.set_focus()
}

/// Focus went to another window: hides the quick terminal if its settings say so.
fn on_blur(app: &AppHandle) {
    let Some(q) = quick(app) else {
        return;
    };
    // A drag cannot go on without the window (its button release would never come).
    end_drag(app, &q);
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
fn create(app: &AppHandle, q: &Arc<QuickTerminal>) -> tauri::Result<WebviewWindow> {
    let window = WebviewWindowBuilder::new(
        app,
        LABEL,
        WebviewUrl::App("index.html?window=quick".into()),
    )
    .title("Termwire")
    .decorations(false)
    // The core resizes it (from the window's edges, see `drag_start`); only on Wayland does
    // the compositor, which needs a resizable window for that.
    .resizable(q.compositor_places)
    .min_inner_size(geometry::MIN_WIDTH, geometry::MIN_HEIGHT)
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
        WindowEvent::Resized(size) => on_resized(&handle, *size),
        WindowEvent::Destroyed => {
            handle
                .state::<crate::sessions::SessionManager>()
                .close_window(LABEL);
        }
        _ => {}
    });
    #[cfg(target_os = "macos")]
    super::macos::make_panel(&window);
    Ok(window)
}

/// The screens, with their work areas.
fn screens(app: &AppHandle) -> Vec<Screen> {
    app.available_monitors()
        .unwrap_or_default()
        .iter()
        .map(|m| {
            let work = m.work_area();
            Screen {
                name: m.name().cloned(),
                work: Rect {
                    x: work.position.x,
                    y: work.position.y,
                    width: work.size.width,
                    height: work.size.height,
                },
                scale: m.scale_factor(),
            }
        })
        .filter(|s| s.work.width > 0 && s.work.height > 0)
        .collect()
}

/// The screen the quick terminal shows on, by its settings: the one it was left on, the one
/// with the mouse pointer or the main one (each falling back to the next).
fn choose_screen(
    app: &AppHandle,
    screens: &[Screen],
    settings: &QuickTerminalSettings,
    placement: Option<&Placement>,
) -> Option<Screen> {
    let last = || {
        let name = placement?.screen.as_deref()?;
        screens.iter().find(|s| s.name.as_deref() == Some(name))
    };
    let under_cursor = || {
        let p = app.cursor_position().ok()?;
        screens.iter().find(|s| s.work.contains(p.x, p.y))
    };
    let primary = || {
        let m = app.primary_monitor().ok().flatten()?;
        let p = m.position();
        let size = m.size();
        screens.iter().find(|s| {
            s.work.contains(
                f64::from(p.x) + f64::from(size.width) / 2.0,
                f64::from(p.y) + f64::from(size.height) / 2.0,
            )
        })
    };
    let chosen = match settings.screen {
        QuickTerminalScreen::Last => last().or_else(under_cursor),
        QuickTerminalScreen::Cursor => under_cursor(),
        QuickTerminalScreen::Primary => None,
    };
    chosen.or_else(primary).or_else(|| screens.first()).cloned()
}

/// Sizes and moves the window to where it shows: where the user left it (mapped onto the
/// chosen screen), else centred. `check`: reads back where it went, and corrects that.
fn place(
    app: &AppHandle,
    q: &QuickTerminal,
    window: &WebviewWindow,
    check: bool,
) -> tauri::Result<()> {
    let (settings, placement) = {
        let s = q.state.lock();
        (s.settings.clone(), s.placement.clone())
    };
    let screens = screens(app);
    let Some(screen) = choose_screen(app, &screens, &settings, placement.as_ref()) else {
        return Ok(());
    };
    let rect = placement
        .as_ref()
        .map_or_else(|| geometry::default_rect(&screen), |p| p.restore(&screen));
    apply(q, window, rect, check)
}

/// Puts the window at `rect`. `check`: reads back where it went, and corrects that once.
fn apply(q: &QuickTerminal, window: &WebviewWindow, rect: Rect, check: bool) -> tauri::Result<()> {
    let position = PhysicalPosition::new(rect.x, rect.y);
    let size = PhysicalSize::new(rect.width, rect.height);
    if q.compositor_places {
        // Only the size is ours on Wayland (a position would be ignored).
        window.set_size(size)?;
        q.state.lock().placed = Some(rect);
        return Ok(());
    }
    // Moved first: moving onto a screen with other scaling lets the OS resize the window to
    // keep its logical size (Windows), so the size comes after the move, and the move once
    // more after the size (which can shift it the same way).
    window.set_position(position)?;
    window.set_size(size)?;
    window.set_position(position)?;
    if check {
        if window.inner_size().is_ok_and(|s| s != size) {
            window.set_size(size)?;
        }
        if window.outer_position().is_ok_and(|p| p != position) {
            window.set_position(position)?;
        }
    }
    q.state.lock().placed = Some(rect);
    Ok(())
}

/// Where the window is now: as read from the OS (it may have moved it), else as last placed.
fn current_rect(q: &QuickTerminal, window: &WebviewWindow) -> Option<Rect> {
    match (window.outer_position(), window.inner_size()) {
        (Ok(p), Ok(s)) if s.width > 0 && s.height > 0 => Some(Rect {
            x: p.x,
            y: p.y,
            width: s.width,
            height: s.height,
        }),
        _ => q.state.lock().placed,
    }
}

/// Keeps the visible window wholly on a screen until it hides (or shows again): after a
/// screen was unplugged or changed resolution or scaling, or the OS moved it (snapping keys).
/// A move the OS made is kept as where the user left it.
fn watch(app: &AppHandle, q: &Arc<QuickTerminal>, shows: u64) {
    if q.compositor_places {
        return;
    }
    let app = app.clone();
    let q = q.clone();
    tauri::async_runtime::spawn(async move {
        loop {
            tokio::time::sleep(WATCH_EVERY).await;
            let _busy = q.busy.lock().await;
            let (placed, dragging) = {
                let s = q.state.lock();
                if s.shows != shows {
                    return;
                }
                (s.placed, s.drag.is_some())
            };
            let Some(window) = app.get_webview_window(LABEL) else {
                return;
            };
            if dragging || !window.is_visible().unwrap_or(false) {
                continue;
            }
            let Some(now) = current_rect(&q, &window) else {
                continue;
            };
            let screens = screens(&app);
            let Some(screen) = geometry::screen_of(&screens, &now) else {
                continue;
            };
            let fitted = geometry::fit(now, screen);
            if fitted != now
                && let Err(e) = apply(&q, &window, fitted, true)
            {
                log::warn!("could not keep the quick terminal on screen: {e}");
            }
            // Moved by the OS (not just put back on screen, nor off by a pixel or two of
            // rounding): remembered as where the user left it.
            if placed.is_none_or(|p| !geometry::near(&p, &fitted)) {
                q.state.lock().placed = Some(fitted);
                if fitted == now {
                    save_placement(&q, Placement::of(&fitted, screen));
                }
            }
        }
    });
}

/// Starts a drag on the quick terminal's grab bar or one of its edges (from its window, on a
/// press of the primary button).
pub fn drag_start(app: &AppHandle, grip: Grip) -> CmdResult<QuickTerminalDragMode> {
    let q = quick(app).ok_or_else(|| CmdError::internal("the quick terminal is not set up"))?;
    let window = app
        .get_webview_window(LABEL)
        .filter(|w| w.is_visible().unwrap_or(false));
    let Some(window) = window else {
        return Ok(QuickTerminalDragMode::None);
    };
    let fail = |e: tauri::Error| CmdError::internal(format!("could not move the window: {e}"));
    if q.compositor_places {
        let direction = match grip {
            Grip::Move => None,
            Grip::North => Some(tauri_runtime::ResizeDirection::North),
            Grip::South => Some(tauri_runtime::ResizeDirection::South),
            Grip::East => Some(tauri_runtime::ResizeDirection::East),
            Grip::West => Some(tauri_runtime::ResizeDirection::West),
            Grip::NorthEast => Some(tauri_runtime::ResizeDirection::NorthEast),
            Grip::NorthWest => Some(tauri_runtime::ResizeDirection::NorthWest),
            Grip::SouthEast => Some(tauri_runtime::ResizeDirection::SouthEast),
            Grip::SouthWest => Some(tauri_runtime::ResizeDirection::SouthWest),
        };
        match direction {
            None => window.start_dragging().map_err(fail)?,
            // Only the plain window has it (the webview window lacks it).
            Some(d) => window
                .as_ref()
                .window()
                .start_resize_dragging(d)
                .map_err(fail)?,
        }
        return Ok(QuickTerminalDragMode::Native);
    }
    let pointer = app.cursor_position().map_err(fail)?;
    let Some(start) = current_rect(&q, &window) else {
        return Ok(QuickTerminalDragMode::None);
    };
    let screens = screens(app);
    let scale = geometry::screen_of(&screens, &start).map_or(1.0, |s| s.scale);
    let mut s = q.state.lock();
    s.placed = Some(start);
    s.drag = Some(Drag::new(grip, start, scale, (pointer.x, pointer.y)));
    Ok(QuickTerminalDragMode::Tracked)
}

/// Follows the pointer during a drag (from the quick terminal's window, on pointer moves).
/// The pointer is read here, in screen pixels, not taken from the window.
pub fn drag_move(app: &AppHandle) -> CmdResult<()> {
    let Some(q) = quick(app) else {
        return Ok(());
    };
    let Some(drag) = q.state.lock().drag.clone() else {
        return Ok(());
    };
    let Some(window) = app.get_webview_window(LABEL) else {
        return Ok(());
    };
    let Ok(pointer) = app.cursor_position() else {
        return Ok(());
    };
    let screens = screens(app);
    let Some(rect) = drag.at(&screens, (pointer.x, pointer.y)) else {
        return Ok(());
    };
    if q.state.lock().placed == Some(rect) {
        return Ok(());
    }
    apply(&q, &window, rect, false)
        .map_err(|e| CmdError::internal(format!("could not move the window: {e}")))
}

/// Ends a drag (the button was released): the window settles where it is, and that is saved.
pub fn drag_end(app: &AppHandle) {
    if let Some(q) = quick(app) {
        end_drag(app, &q);
    }
}

fn end_drag(app: &AppHandle, q: &QuickTerminal) {
    let (drag, placed) = {
        let mut s = q.state.lock();
        (s.drag.take(), s.placed)
    };
    let (Some(_), Some(rect)) = (drag, placed) else {
        return;
    };
    let screens = screens(app);
    let Some(screen) = geometry::screen_of(&screens, &rect) else {
        return;
    };
    let rect = geometry::fit(rect, screen);
    if let Some(window) = app.get_webview_window(LABEL)
        && let Err(e) = apply(q, &window, rect, true)
    {
        log::warn!("could not place the quick terminal: {e}");
    }
    save_placement(q, Placement::of(&rect, screen));
}

/// The compositor resized the window (Wayland): its size is saved once the resizing rests.
fn on_resized(app: &AppHandle, size: PhysicalSize<u32>) {
    let Some(q) = quick(app) else {
        return;
    };
    if !q.compositor_places || size.width == 0 || size.height == 0 {
        return;
    }
    let resizes = {
        let mut s = q.state.lock();
        // Hidden, or the size the core gave it.
        if s.shown_at.is_none()
            || s.placed
                .is_some_and(|p| (p.width, p.height) == (size.width, size.height))
        {
            return;
        }
        s.resizes = s.resizes.wrapping_add(1);
        s.resizes
    };
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(SAVE_SIZE_AFTER).await;
        if q.state.lock().resizes != resizes {
            return;
        }
        let Some(window) = app.get_webview_window(LABEL) else {
            return;
        };
        let scale = window.scale_factor().unwrap_or(1.0);
        let Ok(size) = window.inner_size() else {
            return;
        };
        let rect = Rect {
            x: 0,
            y: 0,
            width: size.width,
            height: size.height,
        };
        // No screen to relate to: the size alone matters, kept in logical pixels.
        let screen = Screen {
            name: None,
            work: rect,
            scale,
        };
        save_placement(&q, Placement::of(&rect, &screen));
    });
}

/// Keeps where the user left the window, for the next show and the next start.
fn save_placement(q: &QuickTerminal, placement: Placement) {
    if !placement.is_valid() {
        return;
    }
    {
        let mut s = q.state.lock();
        if s.placement.as_ref() == Some(&placement) {
            return;
        }
        s.placement = Some(placement.clone());
    }
    match serde_json::to_vec_pretty(&placement) {
        Ok(bytes) => {
            if let Err(e) = crate::agent::endpoint::write_private(&q.placement_file, &bytes) {
                log::warn!("could not save where the quick terminal is: {e}");
            }
        }
        Err(e) => log::warn!("could not save where the quick terminal is: {e}"),
    }
}
