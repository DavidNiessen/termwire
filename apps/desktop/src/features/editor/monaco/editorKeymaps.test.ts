// SPDX-License-Identifier: GPL-3.0-or-later
import { beforeAll, describe, expect, it } from 'vitest';

import { intellijKeys, keymapBindings, keymapRemovals, type EditorKeymap } from '../keymaps';
import { EditorCommand } from './commands';
import { keymapRules, monacoKeybindings } from './editorKeymaps';
import type { MonacoApi } from './loader';

/** Monaco's command registry (not part of its public API, so loaded by a computed path). */
interface Registry {
  CommandsRegistry: { getCommands(): Map<string, unknown> };
}

/** Termwire's navigation history commands, defined in `EditorCommand` by their own module. */
const PENDING = new Set(['termwire.navigateBack', 'termwire.navigateForward']);

const KEYMAPS: EditorKeymap[] = ['default', 'vim', 'intellij'];
const PLATFORMS = [true, false];

let m: MonacoApi;
let commands: Map<string, unknown>;

beforeAll(async () => {
  m = await import('monaco-editor');
  const registry = 'monaco-editor/esm/vs/platform/commands/common/commands.js';
  commands = (
    (await import(/* @vite-ignore */ registry)) as Registry
  ).CommandsRegistry.getCommands();
}, 60_000);

/** Whether `id` names a command Monaco or Termwire has. */
function exists(id: string): boolean {
  if (id.startsWith('termwire.')) {
    return (Object.values(EditorCommand) as string[]).includes(id) || PENDING.has(id);
  }
  return commands.has(id);
}

describe('editor keymaps', () => {
  it('only name commands that exist in Monaco 0.58 or Termwire', () => {
    for (const keymap of KEYMAPS) {
      for (const apple of PLATFORMS) {
        for (const b of keymapBindings(keymap, apple)) {
          expect(exists(b.command), `${keymap} ${b.keys} → ${b.command}`).toBe(true);
        }
        for (const [keys, command] of keymapRemovals(keymap, apple)) {
          expect(commands.has(command), `${keymap} removes ${keys} → ${command}`).toBe(true);
        }
      }
    }
  });

  it('only use keys Monaco can bind', () => {
    for (const keymap of KEYMAPS) {
      for (const apple of PLATFORMS) {
        const all = [
          ...keymapBindings(keymap, apple).map((b) => b.keys),
          ...keymapRemovals(keymap, apple).map(([keys]) => keys),
        ];
        for (const keys of all) {
          expect(monacoKeybindings(m, keys, apple).length, `${keymap} ${keys}`).toBeGreaterThan(0);
        }
      }
    }
  });

  it("follows IntelliJ's macOS and Windows/Linux keymaps", () => {
    const command = (apple: boolean, keys: string) =>
      keymapBindings('intellij', apple)
        .filter((b) => b.keys === keys)
        .map((b) => b.command);
    expect(command(true, 'Ctrl+G')).toEqual(['editor.action.addSelectionToNextFindMatch']);
    expect(command(false, 'Alt+J')).toEqual(['editor.action.addSelectionToNextFindMatch']);
    expect(command(true, 'Mod+D')).toEqual(['editor.action.duplicateSelection']);
    expect(command(false, 'Ctrl+D')).toEqual(['editor.action.duplicateSelection']);
    expect(command(true, 'Alt+Up')).toEqual(['editor.action.smartSelect.expand']);
    expect(command(false, 'Ctrl+W')).toEqual(['editor.action.smartSelect.expand']);
    expect(command(true, 'Mod+B')).toEqual([EditorCommand.gotoDeclaration]);
    expect(command(true, 'Shift+F6')).toEqual([EditorCommand.rename]);
    expect(command(true, 'Mod+L')).toEqual(['editor.action.gotoLine']);
    expect(command(false, 'Ctrl+G')).toEqual(['editor.action.gotoLine']);
    // Reformat Code: the selection if there is one, else the file.
    expect(command(true, 'Mod+Alt+L')).toEqual([
      'editor.action.formatSelection',
      'editor.action.formatDocument',
    ]);
    // Every key Monaco runs is one the app leaves to the editor.
    for (const apple of PLATFORMS) {
      const kept = intellijKeys(apple);
      for (const b of keymapBindings('intellij', apple)) {
        if (b.keys !== 'F12') expect(kept, b.keys).toContain(b.keys);
      }
    }
  });

  it("puts Termwire's navigation on Monaco's keys in the standard keymap", () => {
    const rules = keymapRules(m, 'default', false);
    const f12: number = m.KeyCode.F12;
    expect(rules).toContainEqual({ keybinding: f12, command: '-editor.action.revealDefinition' });
    expect(rules.find((r) => r.keybinding === f12 && !r.command?.startsWith('-'))?.command).toBe(
      EditorCommand.gotoDeclaration,
    );
    const ctrlF12 = m.KeyMod.CtrlCmd | m.KeyCode.F12;
    expect(rules.filter((r) => r.keybinding === ctrlF12).map((r) => r.command)).toEqual([
      '-editor.action.goToImplementation',
      '-editor.action.revealDefinition',
      EditorCommand.gotoImplementation,
    ]);
    // Removals come before the keymap's own rules (a later rule wins in Monaco).
    const first = rules.findIndex((r) => !r.command?.startsWith('-'));
    expect(rules.slice(first).every((r) => !r.command?.startsWith('-'))).toBe(true);
  });

  it("maps ⌃ to Monaco's WinCtrl on Apple platforms and Ctrl to CtrlCmd elsewhere", () => {
    const { KeyMod, KeyCode } = m;
    expect(monacoKeybindings(m, 'Mod+Ctrl+G', true)).toEqual([
      KeyMod.CtrlCmd | KeyMod.WinCtrl | KeyCode.KeyG,
    ]);
    expect(monacoKeybindings(m, 'Ctrl+Alt+Shift+J', false)).toEqual([
      KeyMod.CtrlCmd | KeyMod.Alt | KeyMod.Shift | KeyCode.KeyJ,
    ]);
    // The keypad's keys too, as the app's shortcuts match them.
    expect(monacoKeybindings(m, 'Mod+-', true)).toEqual([
      KeyMod.CtrlCmd | KeyCode.Minus,
      KeyMod.CtrlCmd | KeyCode.NumpadSubtract,
    ]);
    expect(monacoKeybindings(m, 'Mod++', true)).toEqual([KeyMod.CtrlCmd | KeyCode.NumpadAdd]);
    expect(monacoKeybindings(m, 'Mod+Shift+8', true)).toEqual([
      KeyMod.CtrlCmd | KeyMod.Shift | KeyCode.Digit8,
    ]);
  });
});
