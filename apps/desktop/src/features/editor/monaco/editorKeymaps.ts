// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * The code editor's keymap (Settings → Editor → Key bindings) applied to Monaco: the keys of
 * `keymaps.ts` become Monaco key binding rules, and Monaco's own keys they replace are removed.
 * The setting and the platform can change while the app runs, so the rules are swapped
 * whenever either does. Vim's keys are monaco-vim's (`vim.ts`); Monaco gets the standard
 * keymap's rules underneath.
 *
 * Also defines the two editor commands IntelliJ has and Monaco lacks: Toggle Case and the
 * column selection mode.
 */
import type { editor, IDisposable } from 'monaco-editor';

import { queryClient } from '@/lib/queries';

import { parseBinding, useKeymap } from '../../palette/shortcuts';
import {
  CLONE_CARET_MODIFIER,
  keymapBindings,
  keymapRemovals,
  type EditorKeymap,
} from '../keymaps';
import { currentEditorSettings, EDITOR_SETTINGS_DOC } from '../settings';
import { installCloneCaret, type CaretModifier } from './cloneCaret';
import { defineEditorCommand, EditorCommand } from './commands';
import type { MonacoApi } from './loader';

type KeyCodeName = keyof MonacoApi['KeyCode'];

/** Monaco's key codes for the named keys of app bindings (see `parseBinding`). */
const NAMED: Record<string, KeyCodeName[]> = {
  arrowup: ['UpArrow'],
  arrowdown: ['DownArrow'],
  arrowleft: ['LeftArrow'],
  arrowright: ['RightArrow'],
  enter: ['Enter'],
  backspace: ['Backspace'],
  delete: ['Delete'],
  insert: ['Insert'],
  escape: ['Escape'],
  tab: ['Tab'],
  home: ['Home'],
  end: ['End'],
  pageup: ['PageUp'],
  pagedown: ['PageDown'],
  ' ': ['Space'],
  // The app's bindings match these keys on the main keyboard and the keypad alike.
  '/': ['Slash', 'NumpadDivide'],
  '-': ['Minus', 'NumpadSubtract'],
  '+': ['NumpadAdd'],
  '=': ['Equal'],
  '[': ['BracketLeft'],
  ']': ['BracketRight'],
  '.': ['Period'],
  ',': ['Comma'],
  ';': ['Semicolon'],
  "'": ['Quote'],
  '`': ['Backquote'],
  '\\': ['Backslash'],
};

/** Monaco's key codes for normalized key `key` (empty if it has none). */
function keyCodeNames(key: string): KeyCodeName[] {
  if (/^[a-z]$/.test(key)) return [`Key${key.toUpperCase()}` as KeyCodeName];
  if (/^\d$/.test(key)) return [`Digit${key}` as KeyCodeName];
  if (/^f([1-9]|1[0-9])$/.test(key)) return [key.toUpperCase() as KeyCodeName];
  return NAMED[key] ?? [];
}

/**
 * Monaco's key bindings for app binding `keys` on an Apple (`apple`) or other platform: `Mod`
 * is ⌘ or Ctrl (Monaco's CtrlCmd); `Ctrl` is ⌃ on Apple platforms (Monaco's WinCtrl, which
 * elsewhere is the Windows key) and Ctrl elsewhere. Empty for a key Monaco cannot bind.
 */
export function monacoKeybindings(m: MonacoApi, keys: string, apple: boolean): number[] {
  const b = parseBinding(keys);
  if (!b) return [];
  const { KeyMod, KeyCode } = m;
  let mods = 0;
  if (b.mod) mods |= KeyMod.CtrlCmd;
  if (b.ctrl) mods |= apple ? KeyMod.WinCtrl : KeyMod.CtrlCmd;
  if (b.alt) mods |= KeyMod.Alt;
  if (b.shift) mods |= KeyMod.Shift;
  return keyCodeNames(b.key).map((name) => mods | KeyCode[name]);
}

/** The Monaco rules of `keymap`: its removals of Monaco's keys first, then its own. */
export function keymapRules(
  m: MonacoApi,
  keymap: EditorKeymap,
  apple: boolean,
): editor.IKeybindingRule[] {
  const removals = keymapRemovals(keymap, apple).flatMap(([keys, command]) =>
    monacoKeybindings(m, keys, apple).map((keybinding) => ({ keybinding, command: `-${command}` })),
  );
  const bindings = keymapBindings(keymap, apple).flatMap(({ keys, command, when }) =>
    monacoKeybindings(m, keys, apple).map((keybinding) => ({ keybinding, command, when })),
  );
  return [...removals, ...bindings];
}

// IntelliJ's Toggle Case: capitals if the text has a small letter, else small letters. An
// empty selection stands for the word at the caret, as in Monaco's own case commands.
defineEditorCommand(EditorCommand.toggleCase, (ed) => {
  const model = ed.getModel();
  if (!model) return;
  const text = (ed.getSelections() ?? [])
    .map((s) =>
      s.isEmpty()
        ? (model.getWordAtPosition(s.getPosition())?.word ?? '')
        : model.getValueInRange(s),
    )
    .join('');
  const upper = text !== text.toUpperCase();
  ed.trigger(
    'keyboard',
    upper ? 'editor.action.transformToUppercase' : 'editor.action.transformToLowercase',
    null,
  );
});

defineEditorCommand(EditorCommand.toggleColumnSelection, (ed) => {
  ed.updateOptions({ columnSelection: !ed.getRawOptions().columnSelection });
});

/** The keymap in effect, from the editor settings. */
function currentKeymap(): EditorKeymap {
  return currentEditorSettings().keymap;
}

let installed = false;

/** Applies the keymap's rules to Monaco (once) and keeps them in step with the setting. */
export function installEditorKeymaps(m: MonacoApi): void {
  if (installed) return;
  installed = true;
  let applied: { keymap: EditorKeymap; apple: boolean; rules: IDisposable } | null = null;
  const sync = () => {
    const keymap = currentKeymap();
    const { apple } = useKeymap.getState();
    if (applied?.keymap === keymap && applied.apple === apple) return;
    applied?.rules.dispose();
    applied = { keymap, apple, rules: m.editor.addKeybindingRules(keymapRules(m, keymap, apple)) };
  };
  sync();
  useKeymap.subscribe(sync);
  queryClient.getQueryCache().subscribe(({ query }) => {
    const [kind, name] = query.queryKey as unknown[];
    if (kind === 'settings' && name === EDITOR_SETTINGS_DOC) sync();
  });
  installCloneCaret(m, (): CaretModifier | null => {
    if (currentKeymap() !== 'intellij') return null;
    const mod = CLONE_CARET_MODIFIER[useKeymap.getState().apple ? 'apple' : 'other'];
    return mod === 'Alt' ? 'Alt' : 'Control';
  });
}
