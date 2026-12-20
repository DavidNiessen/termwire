// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * What the app root needs from the editor (unsaved files when locking or closing, forgetting
 * everything once locked). Loaded with the unlocked app (see App.tsx): before that no file
 * can be open, so there is nothing to save, ask about or forget. With them the terminals'
 * output kept for the next start, saved before locking or closing too.
 */
export { autoSaveAll } from '@/features/editor/documents';
export { confirmUnsavedAll, guardWindowClose, resetEditorState } from '@/features/editor/lifecycle';
export { flushLogs as flushTerminalLogs } from '@/features/terminal/savedLog';
