// SPDX-License-Identifier: GPL-3.0-or-later
/** Editor preferences: the vault settings document `editor` (synced across devices). */
import { queryClient, useSettings } from '@/lib/queries';

export const EDITOR_SETTINGS_DOC = 'editor';

export type AutoSave = 'off' | 'afterDelay' | 'onFocusChange';
export type MarkdownMode = 'split' | 'preview' | 'editor';
export type TerminalLinks = 'modifier' | 'click' | 'off';

export interface EditorSettings {
  /** Font family; `null` uses the terminal's font. */
  fontFamily: string | null;
  fontSize: number;
  /** Line height in pixels (0: derived from the font size). */
  lineHeight: number;
  ligatures: boolean;
  tabSize: number;
  insertSpaces: boolean;
  /** Take indentation (tabs or spaces, width) from the file's content. */
  detectIndentation: boolean;
  wordWrap: 'off' | 'on' | 'bounded';
  minimap: boolean;
  lineNumbers: 'on' | 'relative' | 'off';
  renderWhitespace: 'none' | 'boundary' | 'selection' | 'trailing' | 'all';
  bracketPairColorization: boolean;
  guides: boolean;
  stickyScroll: boolean;
  cursorStyle: 'line' | 'block' | 'underline';
  cursorBlinking: 'blink' | 'smooth' | 'phase' | 'expand' | 'solid';
  smoothScrolling: boolean;
  autoSave: AutoSave;
  /** Milliseconds after the last change, for `afterDelay`. */
  autoSaveDelay: number;
  formatOnSave: boolean;
  trimTrailingWhitespace: boolean;
  insertFinalNewline: boolean;
  /** Syntax colours from the terminal theme (`terminal`) or the app's own palette (`app`). */
  colors: 'terminal' | 'app';
  /** Single-clicked files open in a preview tab that the next single-click replaces. */
  previewTabs: boolean;
  markdownMode: MarkdownMode;
  /** Files opened from SFTP and the Files tab open in Termwire, or in the system's default app. */
  openWith: 'termwire' | 'system';
  /** File names in terminal output open in the editor with Ctrl/⌘+click, a plain click, or not. */
  terminalLinks: TerminalLinks;
  /** Reopen the files that were open (as references, never their content) after unlocking. */
  restoreFiles: boolean;
  /** Files larger than this many megabytes open read-only. */
  largeFileMb: number;
  /** Key bindings of the editor: Monaco's own, or Vim's (normal, insert and visual modes). */
  keymap: 'default' | 'vim';
  /** Emmet abbreviations in HTML and CSS files. */
  emmet: boolean;
  /** Who last changed the cursor's line, faded after its end (files in a repository). */
  inlineBlame: boolean;
}

export const DEFAULT_EDITOR_SETTINGS: EditorSettings = {
  fontFamily: null,
  fontSize: 13,
  lineHeight: 0,
  ligatures: true,
  tabSize: 2,
  insertSpaces: true,
  detectIndentation: true,
  wordWrap: 'off',
  minimap: true,
  lineNumbers: 'on',
  renderWhitespace: 'selection',
  bracketPairColorization: true,
  guides: true,
  stickyScroll: true,
  cursorStyle: 'line',
  cursorBlinking: 'smooth',
  smoothScrolling: true,
  autoSave: 'off',
  autoSaveDelay: 1000,
  formatOnSave: false,
  trimTrailingWhitespace: false,
  insertFinalNewline: false,
  colors: 'terminal',
  previewTabs: true,
  markdownMode: 'split',
  openWith: 'termwire',
  terminalLinks: 'modifier',
  restoreFiles: true,
  largeFileMb: 8,
  keymap: 'default',
  emmet: true,
  inlineBlame: true,
};

/** The editor settings in effect (for code outside React; the defaults until they are loaded). */
export function currentEditorSettings(): EditorSettings {
  const stored = queryClient.getQueryData<Partial<EditorSettings>>([
    'settings',
    EDITOR_SETTINGS_DOC,
  ]);
  return { ...DEFAULT_EDITOR_SETTINGS, ...(stored ?? {}) };
}

/** The editor settings, live (React). */
export function useEditorSettings() {
  return useSettings<EditorSettings>(EDITOR_SETTINGS_DOC, DEFAULT_EDITOR_SETTINGS);
}
