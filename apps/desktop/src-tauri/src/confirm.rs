// SPDX-License-Identifier: GPL-3.0-or-later
//! Confirmations the core asks for itself, in a native dialog. The webview cannot answer them,
//! so a compromised UI cannot approve what they guard (see `docs/security/app-isolation.md`).

use tauri::AppHandle;
use tauri_plugin_dialog::{DialogExt as _, MessageDialogButtons, MessageDialogKind};

/// Asks `message` in a native dialog; `true` only when the user picks `ok`.
pub async fn native_confirm(app: &AppHandle, title: &str, message: &str, ok: &str) -> bool {
    let (tx, rx) = tokio::sync::oneshot::channel();
    app.dialog()
        .message(message)
        .title(title)
        .kind(MessageDialogKind::Warning)
        .buttons(MessageDialogButtons::OkCancelCustom(
            ok.to_owned(),
            "Cancel".to_owned(),
        ))
        .show(move |yes| {
            let _ = tx.send(yes);
        });
    rx.await.unwrap_or(false)
}

/// Text from elsewhere (a terminal, a server) for a dialog: control, bidirectional and
/// zero-width characters made visible as `?`, and at most `max` characters.
pub fn shown(text: &str, max: usize) -> String {
    let hidden = |c: char| {
        c.is_control()
            || matches!(c, '\u{200B}'..='\u{200F}' | '\u{202A}'..='\u{202E}' | '\u{2066}'..='\u{2069}' | '\u{FEFF}')
    };
    let mut out: String = text
        .trim()
        .chars()
        .map(|c| if hidden(c) { '?' } else { c })
        .take(max)
        .collect();
    if text.trim().chars().count() > max {
        out.push('…');
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn shown_text_hides_nothing() {
        assert_eq!(shown("  Password: ", 80), "Password:");
        assert_eq!(shown("a\u{202E}b\x1b[31mc", 80), "a?b?[31mc");
        assert_eq!(shown("abcdef", 3), "abc…");
    }
}
