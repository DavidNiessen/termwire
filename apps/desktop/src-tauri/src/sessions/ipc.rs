// SPDX-License-Identifier: GPL-3.0-or-later
//! The channel a terminal tab gets its session's events on.
//!
//! Output goes raw (an `ArrayBuffer` in the UI, no base64 or JSON), every other event as
//! JSON, all on the one channel so the UI gets them in the order they were sent. A raw message
//! starts with a tag byte: [`TERMINAL`] for the terminal's own output, [`JOB`] for a
//! background block's (followed by the length of its id, one byte, and the id).

use super::SessionEvent;
use tauri::ipc::{Channel, CommandArg, CommandItem, InvokeError, InvokeResponseBody};

/// Raw message tag: the terminal's output follows.
pub const TERMINAL: u8 = 0;
/// Raw message tag: a background block's output follows, after its id.
pub const JOB: u8 = 1;

/// The UI end of a session (see the module docs). In the bindings, a `Channel<SessionEvent>`.
#[derive(Clone)]
pub struct SessionChannel(Channel<InvokeResponseBody>);

impl SessionChannel {
    /// Sends an event; `false` once the UI is gone.
    pub fn event(&self, event: &SessionEvent) -> bool {
        match serde_json::to_string(event) {
            Ok(json) => self.0.send(InvokeResponseBody::Json(json)).is_ok(),
            // Not the UI's fault: it is still there.
            Err(e) => {
                log::warn!("could not encode a session event: {e}");
                true
            }
        }
    }

    /// Sends a raw message (a header, see the module docs, and output); `false` once the UI
    /// is gone.
    pub fn raw(&self, message: Vec<u8>) -> bool {
        self.0.send(InvokeResponseBody::Raw(message)).is_ok()
    }

    /// A channel to `ui` instead of a webview (tests).
    #[cfg(test)]
    pub fn to(
        ui: impl Fn(InvokeResponseBody) -> tauri::Result<()> + Send + Sync + 'static,
    ) -> Self {
        Self(Channel::new(ui))
    }
}

/// The header of a raw message of background block `id`'s output (ids are short; longer ones
/// are cut, which the UI then does not know, and drops).
pub fn job_header(id: &str) -> Vec<u8> {
    let id = &id.as_bytes()[..id.len().min(usize::from(u8::MAX))];
    let mut header = Vec::with_capacity(2 + id.len());
    header.push(JOB);
    header.push(id.len() as u8);
    header.extend_from_slice(id);
    header
}

impl specta::Type for SessionChannel {
    fn definition(types: &mut specta::Types) -> specta::datatype::DataType {
        <Channel<SessionEvent> as specta::Type>::definition(types)
    }
}

impl<'de, R: tauri::Runtime> CommandArg<'de, R> for SessionChannel {
    fn from_command(command: CommandItem<'de, R>) -> Result<Self, InvokeError> {
        Channel::from_command(command).map(Self)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn job_headers_carry_the_id() {
        assert_eq!(job_header("ab"), [JOB, 2, b'a', b'b']);
        assert_eq!(job_header(&"x".repeat(300)).len(), 2 + 255);
    }
}
