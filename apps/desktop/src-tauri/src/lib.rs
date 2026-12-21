// SPDX-License-Identifier: GPL-3.0-or-later
//! Termwire application core.
//!
//! The Rust side owns every secret and every network connection. The web UI talks to it only
//! through the typed commands registered below (bindings are generated with tauri-specta).

// Only `agent/win_security.rs` (Win32 calls for the agent pipe, Windows only) allows it.
#![deny(unsafe_code)]
// Tauri commands receive owned arguments and keep uniform `Result` signatures by design;
// several matched enums come from `#[non_exhaustive]` engine crates.
#![allow(
    clippy::needless_pass_by_value,
    clippy::unnecessary_wraps,
    clippy::match_wildcard_for_single_variants,
    clippy::items_after_statements
)]

pub mod agent;
pub mod askpass;
mod commands;
mod confirm;
mod control;
mod error;
mod fs_watch;
mod git_watch;
mod keystore;
mod launch;
mod lsp;
mod media;
mod mobile;
mod net;
mod password_routes;
mod prefs;
mod quick;
#[cfg(desktop)]
mod screen_lock;
#[cfg(desktop)]
pub mod session_host;
mod sessions;
mod shell_env;
#[cfg(desktop)]
mod sleep;
mod state;
mod sync_git;
mod trust;
mod unlock;

use commands::{
    agent as agent_cmd, ai, archive, complete, containers, data, editor, entities, files, fonts,
    forwarding, git, github, keys, launch as launch_cmd, logs, platform, ports, quick as quick_cmd,
    runbooks, search, sessions as session_cmd, sync as sync_cmd, update, vault as vault_cmd,
};
use state::AppState;
use tauri::{Emitter, Manager};
use tauri_specta::{Builder, collect_commands};

/// Builds the typed command registry. Also used by the binding generator test.
pub fn specta_builder() -> Builder<tauri::Wry> {
    Builder::<tauri::Wry>::new()
        .commands(collect_commands![
            platform::platform_info,
            fonts::system_fonts,
            vault_cmd::vault_status,
            vault_cmd::vault_startup,
            vault_cmd::vault_select,
            vault_cmd::vault_create,
            vault_cmd::vault_unlock,
            vault_cmd::vault_lock,
            vault_cmd::vault_set_password,
            vault_cmd::vault_remove_password,
            vault_cmd::vault_set_device_unlock,
            vault_cmd::vault_set_pin,
            vault_cmd::vault_add_passkey,
            vault_cmd::vault_remove_unlock_method,
            vault_cmd::vault_set_two_factor,
            vault_cmd::vault_new_recovery_codes,
            vault_cmd::vault_remove_recovery_codes,
            vault_cmd::vault_save_recovery_codes,
            vault_cmd::vault_delete,
            vault_cmd::vault_set_auto_unlock,
            vault_cmd::vault_set_session_unlock,
            vault_cmd::vault_rotate_key,
            entities::list_hosts,
            entities::save_host,
            entities::delete_host,
            entities::resolve_host,
            entities::list_groups,
            entities::save_group,
            entities::delete_group,
            entities::list_identities,
            entities::save_identity,
            entities::delete_identity,
            entities::list_keys,
            entities::save_key_meta,
            entities::delete_key_meta,
            entities::list_snippets,
            entities::save_snippet,
            entities::delete_snippet,
            entities::list_packages,
            entities::save_package,
            entities::delete_package,
            entities::list_forwards,
            entities::save_forward,
            entities::delete_forward,
            entities::list_known_hosts,
            entities::save_known_host,
            entities::delete_known_host,
            entities::list_runbooks,
            entities::save_runbook,
            runbooks::delete_runbook,
            runbooks::list_runbook_runs,
            runbooks::delete_runbook_run,
            runbooks::runbook_start,
            runbooks::runbook_respond,
            runbooks::runbook_cancel,
            entities::store_secret,
            entities::delete_secret,
            entities::get_settings,
            entities::save_settings,
            entities::delete_settings,
            entities::list_settings,
            session_cmd::session_open,
            session_cmd::session_write,
            session_cmd::session_ack,
            session_cmd::session_has_password,
            session_cmd::session_fill_password,
            session_cmd::session_resize,
            session_cmd::job_stop,
            session_cmd::session_close,
            session_cmd::session_respond,
            session_cmd::session_status_seen,
            session_cmd::session_host_list,
            session_cmd::session_host_end,
            keys::key_generate,
            keys::key_import,
            keys::key_pick_file,
            keys::key_import_picked,
            keys::key_discard_picked,
            keys::key_enroll_fido2,
            keys::key_import_fido2_resident,
            keys::key_create_hardware,
            data::default_ssh_config_path,
            data::import_file,
            data::cloud_add_integration,
            data::cloud_sync,
            sync_cmd::sync_list_targets,
            sync_cmd::sync_add_target,
            sync_cmd::sync_remove_target,
            sync_cmd::sync_now,
            sync_cmd::sync_export_file,
            sync_cmd::sync_import_file,
            sync_cmd::sync_start_pairing,
            sync_cmd::sync_accept_pairing,
            sync_cmd::sync_cancel_pairing,
            logs::list_logs,
            logs::log_bookmark,
            logs::log_delete,
            logs::log_delete_all,
            logs::log_read,
            logs::logs_search,
            logs::log_export,
            logs::history_list,
            logs::history_remove,
            complete::term_complete,
            complete::term_commands,
            complete::term_command_shapes,
            complete::term_context,
            complete::term_assess_risk,
            complete::term_vitals,
            complete::term_integration_bootstrap,
            complete::term_integration_send,
            containers::containers_discover,
            containers::containers_namespaces,
            containers::containers_pods,
            files::fs_list,
            files::fs_mkdir,
            files::fs_rename,
            files::fs_move,
            files::fs_chmod,
            files::fs_remove,
            files::fs_watch,
            files::fs_watch_reset,
            files::fs_edit,
            files::fs_download,
            files::transfer_start,
            files::transfer_list,
            files::transfer_cancel,
            files::transfer_clear_finished,
            editor::fs_stat,
            editor::fs_resolve,
            editor::fs_read_text,
            editor::fs_read_lines,
            editor::fs_stage_text,
            editor::fs_write_text,
            editor::fs_read_range,
            archive::archive_list,
            archive::archive_read_entry,
            archive::archive_extract,
            media::media_token,
            lsp::lsp_servers,
            lsp::lsp_start,
            lsp::lsp_send,
            lsp::lsp_stop,
            lsp::lsp_managed_status,
            lsp::lsp_install,
            lsp::lsp_install_cancel,
            lsp::lsp_uninstall,
            lsp::lsp_uninstall_all,
            search::fs_find,
            search::fs_search,
            search::fs_search_cancel,
            git::git_status,
            git::git_watch,
            git::git_watch_reset,
            git::git_original,
            git::git_original_at,
            git::git_blame,
            git::git_log_file,
            git::git_stage,
            git::git_unstage,
            git::git_discard,
            git::git_commit,
            git::git_repo_code,
            git::git_branches,
            git::git_switch,
            git::git_stash_push,
            git::remote::git_remotes,
            git::remote::git_remote_add,
            git::remote::git_remote_remove,
            git::remote::git_remote_rename,
            git::remote::git_fetch,
            git::remote::git_fetch_pull,
            git::remote::git_pull,
            git::remote::git_push,
            git::remote::git_publish,
            git::remote::git_stop,
            git::remote::git_remote_branch_delete,
            git::clone::git_clone,
            git::clone::git_clone_checkout,
            git::branch::git_merge,
            git::branch::git_fast_forward,
            git::branch::git_rebase,
            git::branch::git_operation_step,
            git::branch::git_branch_rename,
            git::branch::git_branch_delete,
            git::stash::git_stashes,
            git::stash::git_stash_show,
            git::stash::git_stash_apply,
            git::stash::git_stash_drop,
            git::stash::git_stash_clear,
            git::tags::git_tags,
            git::tags::git_tag_create,
            git::tags::git_tag_delete,
            git::tags::git_tag_push,
            git::tags::git_tag_delete_remote,
            git::history::git_log,
            git::history::git_commit_show,
            git::history::git_compare,
            git::conflict::git_conflict,
            git::conflict::git_resolve,
            github::github_status,
            github::pulls::github_pulls,
            github::pulls::github_pull,
            github::pulls::github_pull_files,
            github::pulls::github_file,
            github::create::github_repo_info,
            github::create::github_branches,
            github::create::github_open_pull_of,
            github::create::github_create_pull,
            github::account::github_my_repos,
            github::account::github_owners,
            github::account::github_create_repo,
            github::account::github_fork,
            github::review::github_comment,
            github::review::github_review,
            github::review::github_reviewer_candidates,
            github::review::github_request_reviewers,
            github::review::github_merge,
            github::review::github_delete_branch,
            github::review::github_update_branch,
            github::review::github_set_pull_open,
            github::review::github_set_draft,
            forwarding::forward_status,
            forwarding::forward_start,
            forwarding::forward_stop,
            ports::ports_listening,
            ports::ports_local_listening,
            ports::ports_forward,
            ports::ports_forwards,
            ports::ports_stop,
            ai::ai_status,
            ai::ai_install,
            ai::ai_cancel,
            ai::ai_remove,
            ai::ai_generate_command,
            ai::ai_fix_command,
            ai::ai_cancel_request,
            ai::ai_generate_snippet,
            ai::ai_edit_code,
            ai::ai_explain_code,
            update::update_check,
            update::update_install,
            net::prompt_respond,
            keys::key_export_to_host,
            files::fs_upload_edit,
            session_cmd::serial_list_ports,
            session_cmd::terminal_profiles_detect,
            agent_cmd::agent_status,
            agent_cmd::agent_save_settings,
            agent_cmd::agent_respond,
            agent_cmd::agent_audit_log,
            agent_cmd::agent_rotate_token,
            agent_cmd::agent_disconnect_all,
            agent_cmd::agent_editor_respond,
            agent_cmd::agent_run_terminal_failed,
            launch_cmd::launch_take_pending,
            launch_cmd::default_terminal_status,
            launch_cmd::default_terminal_set,
            launch_cmd::default_terminal_open_settings,
            launch_cmd::file_associations_status,
            launch_cmd::file_associations_set,
            quick_cmd::quick_terminal_status,
            quick_cmd::quick_terminal_save,
            quick_cmd::quick_terminal_toggle,
            quick_cmd::quick_terminal_hide,
            quick_cmd::quick_terminal_open_main,
            quick_cmd::quick_terminal_drag_start,
            quick_cmd::quick_terminal_drag_move,
            quick_cmd::quick_terminal_drag_end,
            quick_cmd::quick_terminal_reset_placement,
        ])
        // Sent as event payloads rather than command results.
        .typ::<agent::AgentApprovalRequest>()
        .typ::<agent::RunTerminalRequest>()
        .typ::<agent::TypeAtPrompt>()
        .typ::<agent::tools::editor::AgentEditorRequest>()
        .typ::<runbooks::RunbookRunEvent>()
        .typ::<lsp::LspPrefs>()
        .typ::<git_watch::GitChanged>()
}

/// Path of the generated TypeScript bindings, relative to the crate root.
pub const BINDINGS_PATH: &str = "../src/lib/ipc/bindings.ts";

/// Writes the TypeScript bindings for all commands.
pub fn export_bindings(path: &str) -> Result<(), String> {
    specta_builder()
        .export(
            specta_typescript::Typescript::default().header("// @ts-nocheck\n/* eslint-disable */\n// SPDX-License-Identifier: GPL-3.0-or-later\n// Generated by tauri-specta. Do not edit by hand: run `cargo test -p termwire export_bindings`."),
            path,
        )
        .map_err(|e| e.to_string())
}

/// Sets up the main window. `show`: shows it (a first launch with `--toggle-quick` shows only
/// the quick terminal).
#[cfg(desktop)]
fn configure_window(app: &tauri::App, show: bool) {
    let Some(window) = app.get_webview_window("main") else {
        return;
    };
    #[cfg(any(target_os = "windows", target_os = "linux"))]
    {
        // We draw our own title bar on Windows and Linux.
        if std::env::var_os("TERMWIRE_NATIVE_DECORATIONS").is_none() {
            let _ = window.set_decorations(false);
        }
    }
    #[cfg(target_os = "macos")]
    {
        use window_vibrancy::{NSVisualEffectMaterial, apply_vibrancy};
        let _ = apply_vibrancy(&window, NSVisualEffectMaterial::Sidebar, None, None);
    }
    #[cfg(target_os = "windows")]
    {
        let _ = window_vibrancy::apply_mica(&window, None);
    }
    if show {
        let _ = window.show();
    }
}

/// `termwire --wait <file>…` (see [`launch::wait`]): `Some(exit code)` when the command line
/// asked to wait, after waiting; `None` to start the app as usual.
#[cfg(desktop)]
pub fn wait_if_requested() -> Option<i32> {
    let argv: Vec<String> = std::env::args_os()
        .map(|a| a.to_string_lossy().into_owned())
        .collect();
    launch::wait::requested(&argv).then(|| launch::wait::run(&argv))
}

/// Runs the application.
#[allow(clippy::missing_panics_doc)]
#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = specta_builder();

    #[cfg(debug_assertions)]
    if let Err(e) = export_bindings(BINDINGS_PATH) {
        eprintln!("failed to export TypeScript bindings: {e}");
    }

    // Desktop adds plugins below; mobile does not.
    #[cfg_attr(mobile, allow(unused_mut))]
    let mut app = tauri::Builder::default();

    #[cfg(desktop)]
    {
        app = app
            .plugin(tauri_plugin_single_instance::init(|app, args, cwd| {
                // `termwire --toggle-quick` (bound to a key where apps cannot register one).
                if quick::wants_toggle(&args) && quick::status(app).settings.enabled {
                    quick::toggle(app);
                    return;
                }
                // A second launch (`termwire -e htop`, an ssh:// link): open its tabs here.
                launch::handle_args(app, &args, &cwd);
                if let Some(w) = app.get_webview_window("main") {
                    // It is hidden after a first launch that showed only the quick terminal.
                    let _ = w.show();
                    let _ = w.unminimize();
                    let _ = w.set_focus();
                }
            }))
            .plugin(tauri_plugin_global_shortcut::Builder::new().build())
            .plugin(
                tauri_plugin_window_state::Builder::new()
                    .with_state_flags(
                        tauri_plugin_window_state::StateFlags::all()
                            & !tauri_plugin_window_state::StateFlags::DECORATIONS
                            & !tauri_plugin_window_state::StateFlags::VISIBLE,
                    )
                    // The quick terminal's place comes from its settings.
                    .with_denylist(&[quick::LABEL])
                    .build(),
            )
            .plugin(tauri_plugin_updater::Builder::new().build());
    }

    app.plugin(
        tauri_plugin_log::Builder::new()
            .level(if cfg!(debug_assertions) {
                log::LevelFilter::Debug
            } else {
                log::LevelFilter::Info
            })
            .build(),
    )
    .register_asynchronous_uri_scheme_protocol(media::SCHEME, media::handle)
    .plugin(tauri_plugin_opener::init())
    .plugin(tauri_plugin_dialog::init())
    .plugin(tauri_plugin_clipboard_manager::init())
    .plugin(tauri_plugin_os::init())
    .plugin(tauri_plugin_process::init())
    .plugin(tauri_plugin_termwire_mobile::init())
    .invoke_handler(commands::ordered::invoke_handler(builder.invoke_handler()))
    .setup(move |app| {
        platform::prepare();
        vault_cmd::prepare_capabilities();
        builder.mount_events(app);
        let data_dir = app.path().app_data_dir()?;
        std::fs::create_dir_all(&data_dir)?;
        app.manage(AppState::new(data_dir.clone()));
        app.manage(sessions::SessionManager::default());
        app.manage(sessions::jobs::Jobs::default());
        app.manage(net::PromptBroker::default());
        app.manage(askpass::Askpass::default());
        app.manage(git::remote::GitOps::default());
        app.manage(net::ConnectionPool::default());
        app.manage(forwarding::ForwardManager::default());
        app.manage(ports::PortsState::default());
        let handle = app.handle().clone();
        app.manage(files::FilesState::new(move || {
            let _ = handle.emit(files::TRANSFERS_EVENT, ());
        }));
        app.manage(containers::ContainersState::default());
        app.manage(editor::EditorState::default());
        app.manage(archive::ArchiveState::default());
        app.manage(media::MediaState::default());
        app.manage(lsp::LspState::default());
        app.manage(fs_watch::FsWatch::default());
        app.manage(git_watch::GitWatch::default());
        app.manage(lsp::LspInstalls::new(&app.path().app_data_dir()?));
        app.manage(search::SearchState::default());
        app.manage(complete::CompletionState::default());
        app.manage(logs::LogState::default());
        app.manage(runbooks::RunbookManager::default());
        complete::watch_vault(app.handle());
        // Parsed on first use otherwise, by the first terminal (several MB of JSON).
        std::thread::spawn(complete::prewarm_specs);
        app.manage(ai::AiManager::new(&app.path().app_data_dir()?));
        mobile::init(app.handle());
        app.manage(std::sync::Arc::new(agent::AgentState::new(
            &data_dir,
            app.state::<AppState>().vault.clone(),
        )));
        agent::start(app.handle());
        #[cfg(desktop)]
        {
            app.manage(session_host::Hosts::new(data_dir.clone()));
            app.manage(launch::LaunchQueue::default());
            app.manage(launch::wait::PendingMarkers::default());
            let argv: Vec<String> = std::env::args_os()
                .map(|a| a.to_string_lossy().into_owned())
                .collect();
            let cwd = std::env::current_dir()
                .map(|d| d.to_string_lossy().into_owned())
                .unwrap_or_default();
            quick::init(app.handle(), &data_dir);
            // `termwire --toggle-quick` started the app: only the quick terminal shows (if it
            // is on; the main window shows when it is needed, e.g. to unlock).
            let quick_only =
                quick::wants_toggle(&argv) && quick::status(app.handle()).settings.enabled;
            if quick_only {
                quick::toggle(app.handle());
            } else {
                launch::handle_args(app.handle(), &argv, &cwd);
            }
            std::thread::spawn(launch::integration::upgrade);
            // The login shell's environment (git, gh and language servers need it) takes a
            // while to read: start now rather than when the first of them asks.
            std::thread::spawn(shell_env::prewarm);
            configure_window(app, !quick_only);
            sleep::start(app.handle());
        }
        Ok(())
    })
    .build(tauri::generate_context!())
    .expect("error while building termwire")
    .run(|app, event| {
        // Finder files and folders, and ssh:// links, arrive as Apple events on macOS.
        #[cfg(target_os = "macos")]
        if let tauri::RunEvent::Opened { urls } = &event {
            launch::handle_opened(app, urls);
        }
        // Quitting: local terminals in the session host are left running there (and the
        // vault's other sessions end as they do on exit).
        if let tauri::RunEvent::ExitRequested { .. } = &event {
            app.state::<sessions::SessionManager>().close_all();
        }
        if let tauri::RunEvent::Exit = &event {
            app.state::<lsp::LspState>()
                .stop_all_and_wait(std::time::Duration::from_millis(500));
            // A local model still loaded when the process exits makes llama.cpp abort on macOS
            // (its Metal device is torn down by a static destructor): free it first.
            if !local_ai::shutdown(std::time::Duration::from_secs(3)) {
                tracing::warn!("local AI model still loaded at exit");
            }
            #[cfg(desktop)]
            if let Some(pending) = app.try_state::<launch::wait::PendingMarkers>() {
                pending.release_all();
            }
        }
        let _ = (app, event);
    });
}

#[cfg(test)]
mod tests {
    /// Regenerates the TypeScript bindings. CI fails if the committed file is stale.
    #[test]
    fn export_bindings() {
        super::export_bindings(super::BINDINGS_PATH).unwrap_or_else(|e| panic!("{e}"));
    }
}
