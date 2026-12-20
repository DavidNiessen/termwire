// SPDX-License-Identifier: GPL-3.0-or-later
//! Optional local AI command generation, and code edits and explanations for the editor. The
//! model runs on this device; the only network access is the one-time, hash-verified model
//! download when the user enables the feature.

use crate::error::{CmdError, CmdResult, ErrorCode};
use local_ai::{CancellationToken, CommandContext, EngineOptions, ModelManager, ModelStatus};
use parking_lot::Mutex;
use serde::{Deserialize, Serialize};
use specta::Type;
use std::collections::HashMap;
use std::sync::Arc;
use tauri::State;

#[derive(Debug, Clone, Copy, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum AiState {
    NotInstalled,
    Downloading,
    Installed,
    Loading,
    Ready,
    Error,
}

#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct AiStatus {
    pub state: AiState,
    pub model_name: String,
    pub license: String,
    pub downloaded: f64,
    pub total: f64,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct AiSuggestion {
    pub command: String,
    pub explanation: String,
    pub risk: String,
}

/// What the editor asks the model to write: the instruction and the code around the cursor.
#[derive(Debug, Clone, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct AiCodeRequest {
    pub instruction: String,
    /// Monaco language id of the document.
    pub language_id: String,
    /// The document's file name (no directory).
    pub file_name: String,
    /// The selected code the answer replaces; empty to insert at the cursor.
    pub selection: String,
    /// Code before the selection (the UI sends a bounded part; it is capped again here).
    pub before: String,
    /// Code after the selection.
    pub after: String,
}

/// Code proposed for the editor. It is shown for review and never applied by the core.
#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct AiCodeEdit {
    pub code: String,
    pub explanation: String,
}

/// Local AI state shared by the commands.
pub struct AiManager {
    manager: Option<Arc<ModelManager>>,
    cancel: Mutex<Option<CancellationToken>>,
    /// The download task, which may still be stopping after it was cancelled. Install and
    /// remove hold this while they wait for it.
    install: tokio::sync::Mutex<Option<Install>>,
    /// Running generations by the id the UI gave them, so it can cancel one.
    requests: Mutex<HashMap<String, CancellationToken>>,
    progress: Arc<Mutex<Option<(u64, u64)>>>,
    error: Arc<Mutex<Option<String>>>,
}

impl AiManager {
    pub fn new(data_dir: &std::path::Path) -> Self {
        Self {
            manager: ModelManager::new(data_dir).ok().map(Arc::new),
            cancel: Mutex::new(None),
            install: tokio::sync::Mutex::default(),
            requests: Mutex::default(),
            progress: Arc::default(),
            error: Arc::default(),
        }
    }

    fn manager(&self) -> CmdResult<Arc<ModelManager>> {
        self.manager
            .clone()
            .ok_or_else(|| CmdError::new(ErrorCode::Unsupported, "local AI is unavailable"))
    }
}

struct Install {
    token: CancellationToken,
    task: tauri::async_runtime::JoinHandle<()>,
}

impl Install {
    /// Cancels the download and waits until it stopped.
    async fn stop(self) {
        self.token.cancel();
        let _ = self.task.await;
    }
}

fn model() -> &'static local_ai::ModelEntry {
    ModelManager::default_model()
}

/// Model installation status.
#[tauri::command]
#[specta::specta]
pub fn ai_status(ai: State<'_, AiManager>) -> AiStatus {
    let m = model();
    let mut status = AiStatus {
        state: AiState::NotInstalled,
        model_name: m.display_name.to_owned(),
        license: m.license.to_owned(),
        downloaded: 0.0,
        total: m.size as f64,
        error: ai.error.lock().clone(),
    };
    if !local_ai::is_available() {
        status.state = AiState::Error;
        status.error = Some("this build was compiled without local AI".into());
        return status;
    }
    if let Some((done, total)) = *ai.progress.lock() {
        status.state = AiState::Downloading;
        status.downloaded = done as f64;
        status.total = total as f64;
        return status;
    }
    if let Ok(mgr) = ai.manager() {
        status.state = match mgr.status(m) {
            ModelStatus::NotInstalled => AiState::NotInstalled,
            ModelStatus::Downloading { progress } => {
                status.downloaded = progress.downloaded as f64;
                AiState::Downloading
            }
            ModelStatus::Installed { .. } => AiState::Installed,
            ModelStatus::Loading => AiState::Loading,
            ModelStatus::Ready => AiState::Ready,
            ModelStatus::Error { message } => {
                status.error = Some(message);
                AiState::Error
            }
            #[allow(unreachable_patterns)]
            _ => AiState::Error,
        };
    }
    status
}

/// Starts downloading and verifying the model in the background.
#[tauri::command]
#[specta::specta]
pub async fn ai_install(ai: State<'_, AiManager>) -> CmdResult<()> {
    let mgr = ai.manager()?;
    let mut install = ai.install.lock().await;
    if let Some(i) = install.as_ref()
        && !i.token.is_cancelled()
        && !i.task.inner().is_finished()
    {
        return Ok(());
    }
    // A cancelled download may still be stopping: it is done before a new one starts.
    if let Some(old) = install.take() {
        old.stop().await;
    }
    let token = CancellationToken::new();
    *ai.cancel.lock() = Some(token.clone());
    *ai.progress.lock() = Some((0, model().size));
    *ai.error.lock() = None;
    let progress = ai.progress.clone();
    let error = ai.error.clone();
    let t = token.clone();
    let task = tauri::async_runtime::spawn(async move {
        let p = progress.clone();
        let result = mgr
            .install(
                model(),
                move |pr| {
                    *p.lock() = Some((pr.downloaded, pr.total));
                },
                &t,
            )
            .await;
        *progress.lock() = None;
        if let Err(e) = result
            && !t.is_cancelled()
        {
            *error.lock() = Some(e.to_string());
        }
    });
    *install = Some(Install { token, task });
    Ok(())
}

/// Cancels a running download (the partial file is kept for resuming).
#[tauri::command]
#[specta::specta]
pub fn ai_cancel(ai: State<'_, AiManager>) {
    if let Some(t) = ai.cancel.lock().take() {
        t.cancel();
    }
}

/// Deletes the downloaded model.
#[tauri::command]
#[specta::specta]
pub async fn ai_remove(ai: State<'_, AiManager>) -> CmdResult<()> {
    let mgr = ai.manager()?;
    // A download still running would write the model again.
    let mut install = ai.install.lock().await;
    if let Some(old) = install.take() {
        old.stop().await;
    }
    // Deletes a large file and waits for the engine to let go of it.
    crate::commands::run_blocking(move || {
        mgr.unload();
        mgr.remove(model())
            .map_err(|e| CmdError::internal(e.to_string()))
    })
    .await
}

async fn engine(ai: &AiManager) -> CmdResult<Arc<local_ai::Engine>> {
    let mgr = ai.manager()?;
    if let Some(e) = mgr.engine() {
        return Ok(e);
    }
    mgr.load(model(), EngineOptions::default())
        .await
        .map_err(|e| CmdError::new(ErrorCode::Unsupported, e.to_string()))
}

fn risk(command: &str) -> String {
    use term_intel::risk::RiskLevel;
    match term_intel::risk::assess_risk(command).level {
        RiskLevel::Low => "low",
        RiskLevel::Medium => "medium",
        RiskLevel::High => "high",
        _ => "critical",
    }
    .to_owned()
}

/// Context about a terminal session for the model: its host's OS, the working directory and
/// the most recent commands.
fn session_context(app: &tauri::AppHandle, session_id: Option<&str>) -> CommandContext {
    use tauri::Manager;
    let mut ctx = CommandContext::default();
    let Some((info, blocks)) =
        session_id.and_then(|id| app.state::<crate::sessions::SessionManager>().get(id))
    else {
        return ctx;
    };
    {
        let b = blocks.lock();
        ctx.cwd = b.cwd().map(str::to_owned);
        ctx.recent_commands = b
            .recent(8)
            .into_iter()
            .map(|x| x.command)
            .filter(|c| !c.trim().is_empty())
            .collect();
    }
    if info.kind == "local" {
        // The terminal profile's shell (and Linux for WSL), as described when it opened.
        ctx.os = info
            .os
            .clone()
            .or_else(|| Some(std::env::consts::OS.replace("macos", "macOS")));
        ctx.shell.clone_from(&info.shell);
    } else if let Some(host) = info.host_id.as_deref().and_then(|h| {
        app.state::<crate::state::AppState>()
            .with_vault(|v| Ok(v.get::<core_model::Host>(h)?))
            .ok()
            .flatten()
    }) {
        let os = format!("{:?}", host.os);
        if os != "Unknown" {
            ctx.os = Some(os);
        }
    }
    ctx
}

/// Removes a generation's cancellation token once it is done, however it ends.
struct RequestGuard<'a> {
    ai: &'a AiManager,
    id: Option<String>,
}

impl Drop for RequestGuard<'_> {
    fn drop(&mut self) {
        if let Some(id) = &self.id {
            self.ai.requests.lock().remove(id);
        }
    }
}

/// Runs one generation with the loaded (or then loaded) engine. With `request_id`,
/// [`ai_cancel_request`] can stop it; it then fails as cancelled.
async fn generation<T, F, Fut>(ai: &AiManager, request_id: Option<String>, run: F) -> CmdResult<T>
where
    F: FnOnce(Arc<local_ai::Engine>, CancellationToken) -> Fut,
    Fut: std::future::Future<Output = local_ai::Result<T>>,
{
    let token = CancellationToken::new();
    if let Some(id) = &request_id {
        ai.requests.lock().insert(id.clone(), token.clone());
    }
    let _guard = RequestGuard { ai, id: request_id };
    let engine = engine(ai).await?;
    if token.is_cancelled() {
        return Err(CmdError::new(ErrorCode::Cancelled, "cancelled"));
    }
    run(engine, token).await.map_err(|e| match e {
        local_ai::Error::Cancelled => CmdError::new(ErrorCode::Cancelled, "cancelled"),
        local_ai::Error::InvalidRequest(m) => CmdError::new(ErrorCode::Invalid, m),
        e => CmdError::internal(e.to_string()),
    })
}

async fn suggest(
    ai: &AiManager,
    prompt: String,
    context: CommandContext,
    request_id: Option<String>,
) -> CmdResult<AiSuggestion> {
    let request = local_ai::GenerateRequest { prompt, context };
    let s = generation(ai, request_id, |engine, token| async move {
        engine.generate(&request, &token).await
    })
    .await?;
    Ok(AiSuggestion {
        risk: risk(&s.command),
        command: s.command,
        explanation: s.explanation,
    })
}

/// Generates one shell command for a natural-language request. Never executes anything.
/// With `session_id`, the terminal's OS, directory and recent commands are given as context.
/// With `request_id`, [`ai_cancel_request`] can stop it (it then fails as cancelled).
#[tauri::command]
#[specta::specta]
pub async fn ai_generate_command(
    app: tauri::AppHandle,
    ai: State<'_, AiManager>,
    prompt: String,
    session_id: Option<String>,
    selection: Option<String>,
    request_id: Option<String>,
) -> CmdResult<AiSuggestion> {
    let mut context = session_context(&app, session_id.as_deref());
    // Selected output is context, never the command itself: secrets in it are masked.
    context.selection = selection
        .filter(|s| !s.trim().is_empty())
        .map(|s| term_intel::redact::redact(&s));
    suggest(&ai, prompt, context, request_id).await
}

/// Stops a command generation started with this `request_id`, if it is still running.
#[tauri::command]
#[specta::specta]
pub fn ai_cancel_request(ai: State<'_, AiManager>, request_id: String) {
    if let Some(token) = ai.requests.lock().remove(&request_id) {
        token.cancel();
    }
}

/// Lines of a failed command's output given to the model.
const FIX_OUTPUT_LINES: usize = 40;

/// Suggests a corrected command for the most recent command of a terminal that failed (by
/// its exit status), from the command and the end of its output. Never executes anything.
#[tauri::command]
#[specta::specta]
pub async fn ai_fix_command(
    app: tauri::AppHandle,
    ai: State<'_, AiManager>,
    session_id: String,
    request_id: Option<String>,
) -> CmdResult<AiSuggestion> {
    use tauri::Manager;
    let (_, blocks) = app
        .state::<crate::sessions::SessionManager>()
        .get(&session_id)
        .ok_or_else(|| CmdError::new(ErrorCode::NotFound, "session not found"))?;
    let failed = blocks
        .lock()
        .blocks()
        .iter()
        .rev()
        .take(5)
        .find(|b| b.exit.is_some_and(|e| e != 0))
        .cloned()
        .ok_or_else(|| CmdError::new(ErrorCode::NotFound, "no failed command to fix"))?;
    let lines: Vec<&str> = failed.output.lines().collect();
    let tail = lines[lines.len().saturating_sub(FIX_OUTPUT_LINES)..].join("\n");
    let prompt = format!(
        "This command failed with exit status {}: {}\nFix it: give the corrected command.",
        failed.exit.unwrap_or(1),
        failed.command
    );
    let mut context = session_context(&app, Some(&session_id));
    context.selection = Some(term_intel::redact::redact(&tail)).filter(|t| !t.trim().is_empty());
    suggest(&ai, prompt, context, request_id).await
}

/// Generates a snippet script from a description.
#[tauri::command]
#[specta::specta]
pub async fn ai_generate_snippet(
    ai: State<'_, AiManager>,
    description: String,
) -> CmdResult<String> {
    let engine = engine(&ai).await?;
    let s = engine
        .generate_snippet(
            &local_ai::SnippetRequest {
                description,
                context: CommandContext::default(),
            },
            &CancellationToken::new(),
        )
        .await
        .map_err(|e| CmdError::internal(e.to_string()))?;
    Ok(s.script)
}

/// Proposes code for the editor: a replacement for the selection, or code to insert at the
/// cursor, with a one-line explanation. Nothing is applied: the editor shows the proposal for
/// the user to accept or discard. The code around the selection is context only, so secrets
/// Termwire recognises in it are masked; the selection itself is what gets rewritten and is
/// given as it is. With `request_id`, [`ai_cancel_request`] can stop it.
#[tauri::command]
#[specta::specta]
pub async fn ai_edit_code(
    ai: State<'_, AiManager>,
    request: AiCodeRequest,
    request_id: Option<String>,
) -> CmdResult<AiCodeEdit> {
    let request = local_ai::CodeEditRequest {
        instruction: request.instruction,
        language: request.language_id,
        file_name: request.file_name,
        selection: request.selection,
        before: term_intel::redact::redact(&request.before),
        after: term_intel::redact::redact(&request.after),
    };
    let edit = generation(&ai, request_id, |engine, token| async move {
        engine.edit_code(&request, &token).await
    })
    .await?;
    Ok(AiCodeEdit {
        code: edit.code,
        explanation: edit.explanation,
    })
}

/// Explains a piece of code in a few plain sentences. Secrets Termwire recognises in the code
/// are masked first (an explanation does not need them). With `request_id`,
/// [`ai_cancel_request`] can stop it.
#[tauri::command]
#[specta::specta]
pub async fn ai_explain_code(
    ai: State<'_, AiManager>,
    language_id: String,
    file_name: String,
    code: String,
    request_id: Option<String>,
) -> CmdResult<String> {
    let request = local_ai::ExplainRequest {
        language: language_id,
        file_name,
        code: term_intel::redact::redact(&code),
    };
    let explanation = generation(&ai, request_id, |engine, token| async move {
        engine.explain_code(&request, &token).await
    })
    .await?;
    Ok(explanation.text)
}
