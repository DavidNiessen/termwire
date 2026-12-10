// SPDX-License-Identifier: GPL-3.0-or-later
/** Editor preferences: the vault settings document `editor` (synced across devices). */
import { useMemo } from 'react';

import { queryClient, useSettings } from '@/lib/queries';

import type { EditorKeymap } from './keymaps';

export const EDITOR_SETTINGS_DOC = 'editor';

/** Bounds of the minimap's width, in columns. */
export const MINIMAP_MIN_COLUMNS = 20;
export const MINIMAP_MAX_COLUMNS = 240;

/**
 * When files save themselves (see `autoSave.ts`): never, when you leave them (another file,
 * pane, tab or app, running something, git), or also after a pause in typing (IntelliJ's way).
 */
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
  /** The minimap's width, in columns of text it shows (drag its edge to change it). */
  minimapWidth: number;
  /** The minimap's scale (1–3): larger is wider and taller. */
  minimapScale: number;
  lineNumbers: 'on' | 'relative' | 'off';
  renderWhitespace: 'none' | 'boundary' | 'selection' | 'trailing' | 'all';
  bracketPairColorization: boolean;
  guides: boolean;
  stickyScroll: boolean;
  cursorStyle: 'line' | 'block' | 'underline';
  cursorBlinking: 'blink' | 'smooth' | 'phase' | 'expand' | 'solid';
  smoothScrolling: boolean;
  autoSave: AutoSave;
  /**
   * The user picked `autoSave` (Settings → Editor). Until then the default applies: the whole
   * document is stored on every change, so an `off` stored by an older version is no choice.
   */
  autoSaveChosen: boolean;
  /** Milliseconds after the last change, for `afterDelay`. */
  autoSaveDelay: number;
  formatOnSave: boolean;
  trimTrailingWhitespace: boolean;
  insertFinalNewline: boolean;
  /** Single-clicked files open in a preview tab that the next single-click replaces. */
  previewTabs: boolean;
  markdownMode: MarkdownMode;
  /** Files opened from SFTP open in Termwire, or in the system's default app. */
  openWith: 'termwire' | 'system';
  /** File names in terminal output open in the editor with Ctrl/⌘+click, a plain click, or not. */
  terminalLinks: TerminalLinks;
  /** Reopen the files that were open (as references, never their content) after unlocking. */
  restoreFiles: boolean;
  /** Files larger than this many megabytes open read-only. */
  largeFileMb: number;
  /**
   * Key bindings of the editor: Monaco's own, Vim's (normal, insert and visual modes), or
   * IntelliJ IDEA's (its macOS keymap on Apple platforms, see `keymaps.ts`).
   */
  keymap: EditorKeymap;
  /** Emmet abbreviations in HTML and CSS files. */
  emmet: boolean;
  /** Who last changed the cursor's line, faded after its end (files in a repository). */
  inlineBlame: boolean;
  /**
   * Fetch the repositories that are open in the background every few minutes (never asking
   * for passwords).
   */
  autoFetch: boolean;
  /**
   * Hidden files (dot files, and on Windows files with the hidden attribute) in the project
   * explorer and file explorer tabs.
   */
  showHidden: boolean;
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
  minimap: false,
  minimapWidth: 120,
  minimapScale: 1,
  lineNumbers: 'on',
  renderWhitespace: 'selection',
  bracketPairColorization: true,
  guides: true,
  stickyScroll: true,
  cursorStyle: 'line',
  cursorBlinking: 'smooth',
  smoothScrolling: true,
  autoSave: 'afterDelay',
  autoSaveChosen: false,
  autoSaveDelay: 1000,
  formatOnSave: false,
  trimTrailingWhitespace: false,
  insertFinalNewline: false,
  previewTabs: true,
  markdownMode: 'split',
  openWith: 'termwire',
  terminalLinks: 'modifier',
  restoreFiles: true,
  largeFileMb: 8,
  keymap: 'default',
  emmet: true,
  inlineBlame: true,
  autoFetch: false,
  showHidden: true,
};

/**
 * Settings as stored, brought up to date: auto save is on unless the user turned it off (the
 * `off` that older versions stored as their default is no choice and gives way to it).
 */
export function migrateEditorSettings(s: EditorSettings): EditorSettings {
  if (s.autoSaveChosen || s.autoSave !== 'off') return s;
  return { ...s, autoSave: DEFAULT_EDITOR_SETTINGS.autoSave };
}

/** `patch` as stored: a change of the auto save mode is the user's choice from then on. */
export function editorSettingsPatch(patch: Partial<EditorSettings>): Partial<EditorSettings> {
  return 'autoSave' in patch ? { ...patch, autoSaveChosen: true } : patch;
}

/** The editor settings in effect (for code outside React; the defaults until they are loaded). */
export function currentEditorSettings(): EditorSettings {
  const stored = queryClient.getQueryData<Partial<EditorSettings>>([
    'settings',
    EDITOR_SETTINGS_DOC,
  ]);
  return migrateEditorSettings({ ...DEFAULT_EDITOR_SETTINGS, ...(stored ?? {}) });
}

/** The editor settings, live (React). */
export function useEditorSettings() {
  const {
    settings: stored,
    update,
    ...rest
  } = useSettings<EditorSettings>(EDITOR_SETTINGS_DOC, DEFAULT_EDITOR_SETTINGS);
  const settings = useMemo(() => migrateEditorSettings(stored), [stored]);
  return {
    ...rest,
    settings,
    update: (patch: Partial<EditorSettings>) => update(editorSettingsPatch(patch)),
  };
}
