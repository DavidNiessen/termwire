// SPDX-License-Identifier: GPL-3.0-or-later
// Prevents an additional console window on Windows in release builds.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    // Started by git or ssh to ask a question (`GIT_ASKPASS`): ask the running app.
    #[cfg(desktop)]
    if let Some(code) = termwire_lib::askpass::client_main() {
        std::process::exit(code);
    }
    // `termwire mcp`: stdio MCP server for AI agents, relaying to the running app.
    #[cfg(desktop)]
    if std::env::args_os().nth(1).is_some_and(|a| a == "mcp") {
        std::process::exit(termwire_lib::agent::proxy::run());
    }
    // `termwire session-host`: keeps local terminals running while the app is closed.
    #[cfg(desktop)]
    if std::env::args_os()
        .nth(1)
        .is_some_and(|a| a == termwire_lib::session_host::SUBCOMMAND)
    {
        std::process::exit(termwire_lib::session_host::run::run());
    }
    // `termwire --wait <file>…`: open files in the editor and return once they are closed.
    #[cfg(desktop)]
    if let Some(code) = termwire_lib::wait_if_requested() {
        std::process::exit(code);
    }
    termwire_lib::run();
}
