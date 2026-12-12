// SPDX-License-Identifier: GPL-3.0-or-later
/** Event names emitted by the agent module in the core (`src-tauri/src/agent/mod.rs`). */
export const APPROVAL_EVENT = 'agent://approval';
export const APPROVAL_DONE_EVENT = 'agent://approval-done';
export const AUDIT_EVENT = 'agent://audit';
export const OPEN_TERMINAL_EVENT = 'agent://open-terminal';
/** An agent typed into a terminal: show its tab (payload: the session id). */
export const SHOW_SESSION_EVENT = 'agent://show-session';
/** An agent asks the editor for something (payload: `AgentEditorRequest`). */
export const EDITOR_EVENT = 'agent://editor';
/** An editor request is no longer wanted (payload: its id); an open proposal closes. */
export const EDITOR_DONE_EVENT = 'agent://editor-done';
/** Open a terminal for `tw run` or `run_in_terminal` (payload: `RunTerminalRequest`). */
export const RUN_TERMINAL_EVENT = 'agent://run-terminal';
/** Close the terminal `tw close` or `close_terminal` named (payload: its session id). */
export const CLOSE_TERMINAL_EVENT = 'agent://close-terminal';
/** Type at a terminal's prompt as if typed there (payload: `TypeAtPrompt`). */
export const TYPE_AT_PROMPT_EVENT = 'agent://type-at-prompt';
