// SPDX-License-Identifier: GPL-3.0-or-later
//! The questions git and ssh ask while they talk to a remote (user names, passwords, key
//! passphrases, unknown host keys), answered in Termwire.
//!
//! Git runs without a terminal, so it asks the program named in `GIT_ASKPASS` (and ssh the
//! one in `SSH_ASKPASS`). For a network operation started in the app, both name the Termwire
//! executable itself, and three variables say where the app listens ([`ENV_ENDPOINT`]) and
//! which operation asks ([`ENV_ID`], with its random [`ENV_TOKEN`]). Started that way,
//! `termwire <question>` hands the question to the app and prints the answer for git or ssh
//! to read ([`client_main`]); it shows nothing itself.
//!
//! Guarantees:
//! * The app listens only while it runs, on a socket only the current user can open (a `0600`
//!   Unix socket in a private directory, checked against the peer's user id; on Windows a
//!   named pipe with a random name and a DACL for the current user, local clients only).
//! * The client sends a question only to a socket or pipe served by the current user.
//! * A question is accepted only with the id and token of an operation that is running, and
//!   only while it runs; anything else is dropped without showing anything.
//! * Questions show as the program's text in the app's prompt dialog, never as Termwire's
//!   own prompts. An answer goes back only to the client that asked, then is wiped.

use std::collections::HashMap;
use std::io;
use std::sync::Arc;
use std::time::Duration;

use parking_lot::Mutex;
use serde::{Deserialize, Serialize};
use tauri::AppHandle;
use tokio::io::{AsyncBufReadExt as _, AsyncRead, AsyncReadExt as _, AsyncWrite};
use tokio::io::{AsyncWriteExt as _, BufReader};
use tokio::sync::{mpsc, oneshot};
use zeroize::{Zeroize as _, Zeroizing};

use crate::agent::endpoint;
use crate::error::{CmdError, CmdResult};

/// Where the app listens for questions (a socket path or a pipe name).
pub(crate) const ENV_ENDPOINT: &str = "TERMWIRE_ASKPASS";
/// The id of the operation that asks.
pub(crate) const ENV_ID: &str = "TERMWIRE_ASKPASS_ID";
/// The operation's token: a question without it is dropped.
pub(crate) const ENV_TOKEN: &str = "TERMWIRE_ASKPASS_TOKEN";

/// How long the client may take to send its question.
const REQUEST_TIMEOUT: Duration = Duration::from_secs(5);
/// How long a question waits for its answer.
const ANSWER_TIMEOUT: Duration = Duration::from_mins(10);
/// The longest question accepted (with its JSON).
const MAX_REQUEST: u64 = 16 * 1024;
/// The longest answer accepted by the client.
const MAX_REPLY: u64 = 64 * 1024;
/// Questions an operation may have waiting.
const MAX_WAITING: usize = 4;

#[derive(Serialize, Deserialize)]
struct Request {
    id: String,
    token: String,
    /// The question as git or ssh wrote it.
    prompt: String,
    /// ssh's hint (`SSH_ASKPASS_PROMPT`): `confirm`, `none` or empty.
    #[serde(default)]
    hint: String,
}

#[derive(Serialize, Deserialize)]
struct Reply {
    /// `None`: no answer (cancelled), which fails the question.
    answer: Option<String>,
}

/// What kind of answer a question wants.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum QuestionKind {
    /// Text that may be shown as typed (a user name).
    Text,
    /// A secret (a password, a passphrase, a PIN, a token).
    Secret,
    /// Yes or no (an unknown host key, ssh asking to use a key).
    Confirm,
    /// Nothing to answer: ssh tells the user something while it waits (touch your security
    /// key) and stops the client when it is done.
    Notice,
}

/// The kind of `prompt`, from ssh's `hint` (`SSH_ASKPASS_PROMPT`) and the text.
pub(crate) fn classify(prompt: &str, hint: &str) -> QuestionKind {
    match hint {
        "confirm" => return QuestionKind::Confirm,
        "none" => return QuestionKind::Notice,
        _ => {}
    }
    let lower = prompt.to_ascii_lowercase();
    if lower.contains("(yes/no") {
        QuestionKind::Confirm
    } else if lower.trim_start().starts_with("username") {
        QuestionKind::Text
    } else {
        QuestionKind::Secret
    }
}

/// A question from git or ssh, for the operation that registered.
pub(crate) struct Question {
    pub prompt: String,
    pub kind: QuestionKind,
    /// The answer (`None`: cancelled). For [`QuestionKind::Confirm`], `Some` means yes.
    pub reply: oneshot::Sender<Option<String>>,
    /// Resolves when the question is over: answered, timed out or its client gone.
    pub over: oneshot::Receiver<()>,
}

struct Waiting {
    token: String,
    questions: mpsc::Sender<Question>,
}

type Ops = Arc<Mutex<HashMap<String, Waiting>>>;

/// The app's side: the listener (started with the first operation) and the operations that
/// may ask.
#[derive(Default)]
pub(crate) struct Askpass {
    /// Set once the listener runs; a failed start is tried again by the next operation.
    endpoint: tokio::sync::OnceCell<String>,
    ops: Ops,
}

/// An operation that may ask questions while this lives; [`Registration::env`] goes into the
/// environment of its git.
pub(crate) struct Registration {
    id: String,
    ops: Ops,
    pub env: Vec<(String, String)>,
}

impl Drop for Registration {
    fn drop(&mut self) {
        self.ops.lock().remove(&self.id);
    }
}

impl Askpass {
    /// Registers an operation: its questions arrive on the receiver.
    pub async fn register(
        &self,
        app: &AppHandle,
    ) -> CmdResult<(Registration, mpsc::Receiver<Question>)> {
        let endpoint = self
            .endpoint
            .get_or_try_init(|| async { listen(app, self.ops.clone()) })
            .await
            .map_err(|e| CmdError::internal(format!("cannot ask for passwords: {e}")))?
            .clone();
        let exe = std::env::current_exe()
            .map_err(|e| CmdError::internal(format!("cannot ask for passwords: {e}")))?;
        let exe = exe.to_string_lossy().into_owned();
        let id = uuid::Uuid::new_v4().simple().to_string();
        let token = random_token()?;
        let (tx, rx) = mpsc::channel(MAX_WAITING);
        self.ops.lock().insert(
            id.clone(),
            Waiting {
                token: token.clone(),
                questions: tx,
            },
        );
        let env = vec![
            ("GIT_ASKPASS".to_owned(), exe.clone()),
            ("SSH_ASKPASS".to_owned(), exe),
            // OpenSSH 8.4+: ask even without a display.
            ("SSH_ASKPASS_REQUIRE".to_owned(), "force".to_owned()),
            (ENV_ENDPOINT.to_owned(), endpoint),
            (ENV_ID.to_owned(), id.clone()),
            (ENV_TOKEN.to_owned(), token),
        ];
        Ok((
            Registration {
                id,
                ops: self.ops.clone(),
                env,
            },
            rx,
        ))
    }
}

fn random_token() -> CmdResult<String> {
    let mut raw = [0u8; 32];
    getrandom::fill(&mut raw).map_err(|e| CmdError::internal(e.to_string()))?;
    Ok(endpoint::hex(&raw))
}

/// Starts listening; the endpoint for [`ENV_ENDPOINT`].
#[cfg(unix)]
fn listen(app: &AppHandle, ops: Ops) -> io::Result<String> {
    use std::os::unix::fs::PermissionsExt as _;
    use tauri::Manager as _;
    let data_dir = app.path().app_data_dir().map_err(io::Error::other)?;
    std::fs::create_dir_all(&data_dir)?;
    let path = endpoint::named_socket_path(&data_dir, "askpass", "askpass.sock");
    endpoint::prepare_socket_dir(&data_dir, &path)?;
    // A stale socket from a crash; the single-instance plugin rules out a live one.
    let _ = std::fs::remove_file(&path);
    let listener = tokio::net::UnixListener::bind(&path)?;
    std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o600))?;
    let uid = endpoint::current_uid();
    tauri::async_runtime::spawn(async move {
        loop {
            let Ok((stream, _)) = listener.accept().await else {
                tokio::time::sleep(Duration::from_millis(100)).await;
                continue;
            };
            // On top of the file mode and the token: the same user only.
            if !stream.peer_cred().is_ok_and(|c| c.uid() == uid) {
                continue;
            }
            tauri::async_runtime::spawn(handle(ops.clone(), stream));
        }
    });
    Ok(path.to_string_lossy().into_owned())
}

/// Starts listening; the endpoint for [`ENV_ENDPOINT`].
#[cfg(windows)]
fn listen(_app: &AppHandle, ops: Ops) -> io::Result<String> {
    use tokio::net::windows::named_pipe::ServerOptions;
    let sid = crate::agent::win_security::current_user_sid()?;
    let mut raw = [0u8; 16];
    getrandom::fill(&mut raw).map_err(|e| io::Error::other(e.to_string()))?;
    let name = format!(
        r"\\.\pipe\{}.askpass.{sid}.{}",
        endpoint::IDENTIFIER,
        endpoint::hex(&raw)
    );
    // Only the current user (and SYSTEM) may open the pipe; nobody can have taken its
    // random name first (`first_pipe_instance`); remote clients are rejected.
    let mut security = crate::agent::win_security::PipeSecurity::current_user()?;
    let mut server = security.create(
        ServerOptions::new()
            .first_pipe_instance(true)
            .reject_remote_clients(true),
        &name,
    )?;
    let pipe = name.clone();
    tauri::async_runtime::spawn(async move {
        loop {
            let client =
                crate::agent::win_security::accept(&mut security, &mut server, &pipe).await;
            tauri::async_runtime::spawn(handle(ops.clone(), client));
        }
    });
    Ok(name)
}

#[cfg(not(any(unix, windows)))]
fn listen(_app: &AppHandle, _ops: Ops) -> io::Result<String> {
    Err(io::Error::other("not supported on this platform"))
}

/// One client: reads its question, hands it to its operation and writes the answer.
async fn handle<S>(ops: Ops, stream: S)
where
    S: AsyncRead + AsyncWrite + Unpin + Send + 'static,
{
    let (r, mut w) = tokio::io::split(stream);
    let mut reader = BufReader::new(r);
    let mut line = String::new();
    let read = tokio::time::timeout(
        REQUEST_TIMEOUT,
        (&mut reader).take(MAX_REQUEST).read_line(&mut line),
    )
    .await;
    if !matches!(read, Ok(Ok(n)) if n > 0) {
        return;
    }
    let Ok(req) = serde_json::from_str::<Request>(line.trim_end()) else {
        return;
    };
    let questions = {
        let ops = ops.lock();
        match ops.get(&req.id) {
            Some(w) if endpoint::token_eq(&w.token, &req.token) => w.questions.clone(),
            _ => {
                log::warn!("dropped a git or ssh question with an unknown operation or token");
                return;
            }
        }
    };
    let (reply_tx, reply_rx) = oneshot::channel();
    let (over_tx, over_rx) = oneshot::channel::<()>();
    let question = Question {
        kind: classify(&req.prompt, &req.hint),
        prompt: req.prompt,
        reply: reply_tx,
        over: over_rx,
    };
    if questions.try_send(question).is_err() {
        return;
    }
    let mut probe = [0u8; 1];
    let answer = tokio::select! {
        a = reply_rx => a.ok().flatten(),
        // The client went away (ssh stops it once a notice is over, git was stopped).
        _ = reader.read(&mut probe) => None,
        () = tokio::time::sleep(ANSWER_TIMEOUT) => None,
    };
    drop(over_tx);
    let mut reply = Reply { answer };
    // Room for the JSON at its longest (every character escaped as `\uXXXX`), so the buffer
    // never grows and leaves a copy of the answer behind.
    let room = reply.answer.as_ref().map_or(0, String::len) * 6 + 32;
    let mut out = Zeroizing::new(Vec::with_capacity(room));
    if serde_json::to_writer(&mut *out, &reply).is_ok() {
        out.push(b'\n');
        let _ = w.write_all(&out).await;
        let _ = w.flush().await;
    }
    reply.answer.zeroize();
}

// --- The client: `termwire <question>` started by git or ssh ------------------------------

/// When this process was started by git or ssh to ask a question (the variables of
/// [`Askpass::register`] are set and there is at most one argument): asks the app, prints the
/// answer and returns the exit code (0: answered; 1: no answer). `None` otherwise.
pub fn client_main() -> Option<i32> {
    let endpoint = std::env::var(ENV_ENDPOINT).ok()?;
    let id = std::env::var(ENV_ID).ok()?;
    let token = std::env::var(ENV_TOKEN).ok()?;
    let mut args = std::env::args_os().skip(1);
    let prompt = args
        .next()
        .map(|a| a.to_string_lossy().into_owned())
        .unwrap_or_default();
    if args.next().is_some() {
        return None;
    }
    let hint = std::env::var("SSH_ASKPASS_PROMPT").unwrap_or_default();
    let kind = classify(&prompt, &hint);
    let request = Request {
        id,
        token,
        prompt,
        hint,
    };
    Some(match ask(&endpoint, &request) {
        Ok(Some(mut answer)) => {
            use std::io::Write as _;
            // ssh reads a confirmation's "yes" from the output; git and ssh read the line.
            let text = if kind == QuestionKind::Confirm {
                "yes"
            } else {
                answer.as_str()
            };
            let mut out = std::io::stdout().lock();
            let ok = writeln!(out, "{text}").and_then(|()| out.flush()).is_ok();
            answer.zeroize();
            i32::from(!ok)
        }
        Ok(None) => 1,
        Err(e) => {
            eprintln!("termwire: cannot ask the app: {e}");
            1
        }
    })
}

fn ask(endpoint: &str, request: &Request) -> io::Result<Option<String>> {
    use std::io::{BufRead as _, Read as _, Write as _};
    let mut stream = connect(endpoint)?;
    let mut line = serde_json::to_string(request).map_err(io::Error::other)?;
    line.push('\n');
    stream.write_all(line.as_bytes())?;
    stream.flush()?;
    let mut reply = String::new();
    std::io::BufReader::new(stream)
        .take(MAX_REPLY)
        .read_line(&mut reply)?;
    let parsed: Reply = serde_json::from_str(reply.trim_end()).map_err(io::Error::other)?;
    reply.zeroize();
    Ok(parsed.answer)
}

/// Connects to the app, only when the socket is the current user's.
#[cfg(unix)]
fn connect(endpoint: &str) -> io::Result<std::os::unix::net::UnixStream> {
    let path = std::path::Path::new(endpoint);
    endpoint::check_socket_owner(path)?;
    std::os::unix::net::UnixStream::connect(path)
}

/// Connects to the app, only when the pipe is served by the current user.
#[cfg(windows)]
fn connect(endpoint: &str) -> io::Result<std::fs::File> {
    use std::os::windows::io::AsRawHandle as _;
    if !endpoint.starts_with(r"\\.\pipe\") {
        return Err(io::Error::other("not a local pipe"));
    }
    let mut tries = 0;
    let pipe = loop {
        match std::fs::OpenOptions::new()
            .read(true)
            .write(true)
            .open(endpoint)
        {
            Ok(pipe) => break pipe,
            // ERROR_PIPE_BUSY: every instance is in use; the app creates a new one.
            Err(e) if e.raw_os_error() == Some(231) && tries < 20 => {
                tries += 1;
                std::thread::sleep(Duration::from_millis(50));
            }
            Err(e) => return Err(e),
        }
    };
    match crate::agent::win_security::served_by_current_user(pipe.as_raw_handle()) {
        Ok(true) => Ok(pipe),
        _ => Err(io::Error::new(
            io::ErrorKind::PermissionDenied,
            "the pipe is served by another user",
        )),
    }
}

#[cfg(not(any(unix, windows)))]
fn connect(_endpoint: &str) -> io::Result<std::fs::File> {
    Err(io::Error::other("not supported on this platform"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn classifies_questions() {
        assert_eq!(
            classify("Username for 'https://github.com': ", ""),
            QuestionKind::Text
        );
        assert_eq!(
            classify("Password for 'https://ada@github.com': ", ""),
            QuestionKind::Secret
        );
        assert_eq!(
            classify("Enter passphrase for key '/home/ada/.ssh/id_ed25519': ", ""),
            QuestionKind::Secret
        );
        assert_eq!(
            classify(
                "The authenticity of host 'github.com' can't be established.\n\
                 Are you sure you want to continue connecting (yes/no/[fingerprint])? ",
                ""
            ),
            QuestionKind::Confirm
        );
        assert_eq!(
            classify("Allow use of key id_ed25519?", "confirm"),
            QuestionKind::Confirm
        );
        assert_eq!(
            classify("Confirm user presence for key ED25519-SK", "none"),
            QuestionKind::Notice
        );
    }

    #[tokio::test]
    async fn answers_only_running_operations_with_their_token() {
        let ops: Ops = Arc::default();
        let (tx, mut rx) = mpsc::channel(MAX_WAITING);
        ops.lock().insert(
            "op".to_owned(),
            Waiting {
                token: "secret".to_owned(),
                questions: tx,
            },
        );
        let ask = |token: &str| {
            let ops = ops.clone();
            let line = serde_json::to_string(&Request {
                id: "op".to_owned(),
                token: token.to_owned(),
                prompt: "Password for 'https://ada@example.com': ".to_owned(),
                hint: String::new(),
            })
            .expect("json");
            async move {
                let (client, server) = tokio::io::duplex(4096);
                let task = tokio::spawn(handle(ops, server));
                let (r, mut w) = tokio::io::split(client);
                w.write_all(format!("{line}\n").as_bytes())
                    .await
                    .expect("write");
                let mut reply = String::new();
                let mut r = BufReader::new(r);
                let _ = r.read_line(&mut reply).await;
                task.await.expect("task");
                reply
            }
        };

        // A wrong token: nothing is asked, the client gets no answer.
        assert_eq!(ask("guess").await, "");
        assert!(rx.try_recv().is_err());

        let answered = tokio::spawn(ask("secret"));
        let q = rx.recv().await.expect("question");
        assert_eq!(q.kind, QuestionKind::Secret);
        assert!(q.prompt.starts_with("Password for"));
        let _ = q.reply.send(Some("hunter2".to_owned()));
        let _ = q.over.await;
        let reply: Reply =
            serde_json::from_str(answered.await.expect("reply").trim_end()).expect("json reply");
        assert_eq!(reply.answer.as_deref(), Some("hunter2"));

        // Not running any more: dropped.
        ops.lock().clear();
        assert_eq!(ask("secret").await, "");
    }
}
