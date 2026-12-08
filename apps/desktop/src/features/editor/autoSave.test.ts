// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, it } from 'vitest';

import {
  autoSaveSkip,
  cleanupsFor,
  idleDelay,
  MIN_IDLE_MS,
  REMOTE_IDLE_MS,
  savesOn,
  type AutoSaveFacts,
} from './autoSave';
import {
  DEFAULT_EDITOR_SETTINGS,
  editorSettingsPatch,
  migrateEditorSettings,
  type EditorSettings,
} from './settings';
import type { EditorDoc } from './store';

const doc = (patch: Partial<EditorDoc> = {}): EditorDoc => ({
  id: 'd',
  ref: { source: { type: 'local' }, path: '/home/you/app.ts' },
  name: 'app.ts',
  viewer: 'text',
  diff: null,
  merge: null,
  pull: null,
  newPull: null,
  language: 'typescript',
  state: 'ready',
  error: null,
  dirty: true,
  saving: false,
  version: '10:1.0',
  encoding: 'utf8',
  eol: 'LF',
  readOnly: false,
  binary: false,
  tooLarge: false,
  size: 10,
  changedOnDisk: false,
  deleted: false,
  reveal: null,
  ...patch,
});

const facts = (patch: Partial<AutoSaveFacts> = {}): AutoSaveFacts => ({
  hasModel: true,
  binaryEditor: false,
  paused: false,
  ...patch,
});

describe('auto save', () => {
  it('is on by default, saving after a pause and when leaving a file', () => {
    expect(DEFAULT_EDITOR_SETTINGS.autoSave).toBe('afterDelay');
    expect(savesOn('afterDelay', 'idle')).toBe(true);
    expect(savesOn('afterDelay', 'focus')).toBe(true);
  });

  it('saves only on leaving the file with "when leaving the file", never when off', () => {
    expect(savesOn('onFocusChange', 'idle')).toBe(false);
    expect(savesOn('onFocusChange', 'focus')).toBe(true);
    expect(savesOn('off', 'idle')).toBe(false);
    expect(savesOn('off', 'focus')).toBe(false);
  });

  it('waits at least a moment, and longer for files on servers', () => {
    expect(idleDelay(1000, false)).toBe(1000);
    expect(idleDelay(0, false)).toBe(MIN_IDLE_MS);
    expect(idleDelay(Number.NaN, false)).toBe(MIN_IDLE_MS);
    expect(idleDelay(1000, true)).toBe(REMOTE_IDLE_MS);
    expect(idleDelay(10_000, true)).toBe(10_000);
  });

  it('saves a changed, loaded text file', () => {
    expect(autoSaveSkip(doc(), facts())).toBeNull();
    expect(
      autoSaveSkip(doc({ ref: { source: { type: 'remote', hostId: 'h' }, path: '/x' } }), facts()),
    ).toBeNull();
    expect(autoSaveSkip(doc({ viewer: 'markdown' }), facts())).toBeNull();
  });

  it('leaves alone what it must not save', () => {
    expect(autoSaveSkip(doc({ dirty: false }), facts())).toBe('clean');
    expect(autoSaveSkip(doc({ ref: null }), facts())).toBe('untitled');
    expect(autoSaveSkip(doc({ state: 'loading' }), facts())).toBe('notReady');
    expect(autoSaveSkip(doc(), facts({ hasModel: false }))).toBe('notReady');
    expect(autoSaveSkip(doc({ saving: true }), facts())).toBe('saving');
    expect(autoSaveSkip(doc({ readOnly: true }), facts())).toBe('readOnly');
    expect(autoSaveSkip(doc({ viewer: 'hex' }), facts())).toBe('notText');
    expect(autoSaveSkip(doc({ viewer: 'image' }), facts({ binaryEditor: true }))).toBe('notText');
    expect(autoSaveSkip(doc({ tooLarge: true }), facts())).toBe('notText');
    expect(autoSaveSkip(doc({ changedOnDisk: true }), facts())).toBe('changedOnDisk');
    expect(autoSaveSkip(doc({ deleted: true }), facts())).toBe('deleted');
    expect(autoSaveSkip(doc(), facts({ paused: true }))).toBe('paused');
  });

  it('never formats, and changes nothing while typing pauses', () => {
    const all = { formatOnSave: true, trimTrailingWhitespace: true, insertFinalNewline: true };
    const cursor = new Set([3]);
    expect(cleanupsFor(null, all, cursor)).toEqual({
      format: true,
      trimWhitespace: true,
      finalNewline: true,
      keepLines: new Set(),
    });
    expect(cleanupsFor('focus', all, cursor)).toEqual({
      format: false,
      trimWhitespace: true,
      finalNewline: true,
      keepLines: cursor,
    });
    expect(cleanupsFor('idle', all, cursor)).toEqual({
      format: false,
      trimWhitespace: false,
      finalNewline: false,
      keepLines: new Set(),
    });
  });
});

describe('auto save setting', () => {
  const stored = (patch: Partial<EditorSettings>): EditorSettings => ({
    ...DEFAULT_EDITOR_SETTINGS,
    ...patch,
  });

  it('turns on for users who never chose (an older version stored "off" as its default)', () => {
    expect(migrateEditorSettings(stored({ autoSave: 'off' })).autoSave).toBe('afterDelay');
    expect(migrateEditorSettings(stored({})).autoSave).toBe('afterDelay');
  });

  it('keeps what the user chose', () => {
    expect(migrateEditorSettings(stored({ autoSave: 'off', autoSaveChosen: true })).autoSave).toBe(
      'off',
    );
    // Not the old default: chosen by hand before the choice was recorded.
    expect(migrateEditorSettings(stored({ autoSave: 'onFocusChange' })).autoSave).toBe(
      'onFocusChange',
    );
  });

  it('records a change of the mode as a choice', () => {
    expect(editorSettingsPatch({ autoSave: 'off' })).toEqual({
      autoSave: 'off',
      autoSaveChosen: true,
    });
    expect(editorSettingsPatch({ fontSize: 14 })).toEqual({ fontSize: 14 });
  });
});
