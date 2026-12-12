// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Monaco's key bindings, adjusted to the app's shortcuts.
 *
 * App shortcuts are handled before Monaco sees the key (`useShortcuts` listens on the window in
 * the capture phase), so Mod+K opens the command palette in the editor too and Monaco's Mod+K
 * chords (Ctrl+K Ctrl+C and the like, from VS Code) can no longer start. Their bindings are
 * removed while the app has Mod+K, so that Monaco's command list (F1) and the editor's menu do
 * not show keys that do nothing. The commands stay in F1; the common ones have keys of their
 * own: toggle line comment (Mod+/), fold and unfold (Ctrl+Shift+[ and ], ⌘⌥[ and ] on macOS)
 * and format document (Shift+Alt+F); fold all and unfold all are in the command palette.
 */
import type { IDisposable } from 'monaco-editor';

import { SHORTCUTS, actionFor, bindingChords, matches, useKeymap } from '../../palette/shortcuts';
import { installEditorKeymaps } from './editorKeymaps';
import type { MonacoApi } from './loader';

/** Monaco's commands bound to a Mod+K chord, with the second key of their chord. */
function modKChords(m: MonacoApi): [command: string, second: number][] {
  const { KeyMod, KeyCode } = m;
  const mod = (k: number) => KeyMod.CtrlCmd | k;
  return [
    ['editor.action.addCommentLine', mod(KeyCode.KeyC)],
    ['editor.action.removeCommentLine', mod(KeyCode.KeyU)],
    ['editor.action.formatSelection', mod(KeyCode.KeyF)],
    ['editor.action.trimTrailingWhitespace', mod(KeyCode.KeyX)],
    ['editor.action.moveSelectionToNextFindMatch', mod(KeyCode.KeyD)],
    ['editor.action.setSelectionAnchor', mod(KeyCode.KeyB)],
    ['editor.action.selectFromAnchorToCursor', mod(KeyCode.KeyK)],
    ['editor.action.showHover', mod(KeyCode.KeyI)],
    ['workbench.action.showHover', mod(KeyCode.KeyI)],
    ['editor.action.revealDefinitionAside', KeyCode.F12],
    ['editor.action.revealDefinitionAside', mod(KeyCode.F12)],
    ['togglePeekWidgetFocus', KeyCode.F2],
    ['editor.toggleFold', mod(KeyCode.KeyL)],
    ['editor.toggleFoldRecursively', mod(KeyMod.Shift | KeyCode.KeyL)],
    ['editor.foldRecursively', mod(KeyCode.BracketLeft)],
    ['editor.unfoldRecursively', mod(KeyCode.BracketRight)],
    ['editor.foldAll', mod(KeyCode.Digit0)],
    ['editor.unfoldAll', mod(KeyCode.KeyJ)],
    ['editor.foldAllBlockComments', mod(KeyCode.Slash)],
    ['editor.foldAllMarkerRegions', mod(KeyCode.Digit8)],
    ['editor.unfoldAllMarkerRegions', mod(KeyCode.Digit9)],
    ['editor.foldAllExcept', mod(KeyCode.Minus)],
    ['editor.unfoldAllExcept', mod(KeyCode.Equal)],
    ['editor.createFoldingRangeFromSelection', mod(KeyCode.Comma)],
    ['editor.removeManualFoldingRanges', mod(KeyCode.Period)],
    ...[1, 2, 3, 4, 5, 6, 7].map((n): [string, number] => [
      `editor.foldLevel${n}`,
      mod(KeyCode.Digit0 + n),
    ]),
  ];
}

/**
 * Whether Mod+K runs an app shortcut, is the leader key or starts a key sequence in the editor
 * (so it never reaches Monaco).
 */
function appHasModK(): boolean {
  const { keymap, apple, leader } = useKeymap.getState();
  const e = new KeyboardEvent('keydown', {
    key: 'k',
    code: 'KeyK',
    ctrlKey: !apple,
    metaKey: apple,
  });
  if (
    actionFor(e, keymap, apple, 'global') !== null ||
    actionFor(e, keymap, apple, 'editor') !== null
  ) {
    return true;
  }
  if (leader.key && matches(e, leader.key, apple)) return true;
  return SHORTCUTS.some(
    (s) =>
      s.scope !== 'terminal' &&
      keymap[s.id].some((k) => {
        const chords = bindingChords(k);
        return chords.length > 1 && matches(e, chords[0] ?? '', apple);
      }),
  );
}

let installed = false;

/** Adjusts Monaco's key bindings (once) and keeps them in step with the app's shortcuts. */
export function installKeybindings(m: MonacoApi): void {
  if (installed) return;
  installed = true;
  const removals = modKChords(m).map(([command, second]) => ({
    keybinding: m.KeyMod.chord(m.KeyMod.CtrlCmd | m.KeyCode.KeyK, second),
    command: `-${command}`,
  }));
  let removed: IDisposable | null = null;
  const sync = () => {
    const want = appHasModK();
    if (want && !removed) removed = m.editor.addKeybindingRules(removals);
    else if (!want && removed) {
      removed.dispose();
      removed = null;
    }
  };
  sync();
  useKeymap.subscribe(sync);
  installEditorKeymaps(m);
}
