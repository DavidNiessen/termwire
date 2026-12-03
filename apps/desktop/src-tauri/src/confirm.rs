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
