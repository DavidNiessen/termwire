// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, it } from 'vitest';

import {
  SHORTCUTS,
  actionFor,
  bindingFromEvent,
  buildKeymap,
  conflicts,
  editorKeeps,
  intellijTakes,
  matches,
  parseBinding,
  sameBinding,
} from './shortcuts';

function key(
  k: string,
  code: string,
  mods: Partial<Pick<KeyboardEvent, 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey'>> = {},
): KeyboardEvent {
  return new KeyboardEvent('keydown', { key: k, code, ...mods });
}

describe('shortcuts', () => {
  it('maps Mod to Cmd on Apple platforms and Ctrl elsewhere', () => {
    expect(matches(key('t', 'KeyT', { metaKey: true }), 'Mod+T', true)).toBe(true);
    expect(matches(key('t', 'KeyT', { ctrlKey: true }), 'Mod+T', true)).toBe(false);
    expect(matches(key('t', 'KeyT', { ctrlKey: true }), 'Mod+T', false)).toBe(true);
    expect(matches(key('t', 'KeyT', { metaKey: true }), 'Mod+T', false)).toBe(false);
    // Ctrl is the Control key on every platform.
    expect(matches(key('r', 'KeyR', { ctrlKey: true }), 'Ctrl+R', true)).toBe(true);
    expect(matches(key('r', 'KeyR', { ctrlKey: true }), 'Ctrl+R', false)).toBe(true);
  });

  it('requires the exact modifiers', () => {
    expect(matches(key('W', 'KeyW', { ctrlKey: true, shiftKey: true }), 'Mod+W', false)).toBe(
      false,
    );
    expect(matches(key('W', 'KeyW', { ctrlKey: true, shiftKey: true }), 'Mod+Shift+W', false)).toBe(
      true,
    );
    expect(matches(key('w', 'KeyW', { ctrlKey: true, altKey: true }), 'Mod+W', false)).toBe(false);
  });

  it('matches by physical key on other layouts', () => {
    // A German or Russian layout still has W where QWERTY has it.
    expect(matches(key('ц', 'KeyW', { ctrlKey: true }), 'Mod+W', false)).toBe(true);
    expect(
      matches(key('}', 'BracketRight', { metaKey: true, shiftKey: true }), 'Mod+Shift+]', true),
    ).toBe(true);
  });

  it('understands named and shifted keys', () => {
    expect(matches(key(' ', 'Space', { ctrlKey: true }), 'Ctrl+Space', false)).toBe(true);
    // Shift+Space is a different key press, not a shifted symbol.
    expect(matches(key(' ', 'Space', { ctrlKey: true, shiftKey: true }), 'Ctrl+Space', false)).toBe(
      false,
    );
    expect(matches(key('ArrowUp', 'ArrowUp', { metaKey: true }), 'Mod+Up', true)).toBe(true);
    expect(matches(key('+', 'Equal', { ctrlKey: true, shiftKey: true }), 'Mod++', false)).toBe(
      true,
    );
    expect(matches(key('=', 'Equal', { ctrlKey: true }), 'Mod+=', false)).toBe(true);
    expect(matches(key('Tab', 'Tab', { ctrlKey: true }), 'Ctrl+Tab', true)).toBe(true);
    expect(matches(key('`', 'Backquote', { ctrlKey: true }), 'Ctrl+`', false)).toBe(true);
  });

  it('rejects malformed bindings', () => {
    expect(parseBinding('Hyper+T')).toBeNull();
    expect(parseBinding('Ctrl+')).toBeNull();
    expect(parseBinding('Shift')).toBeNull();
    expect(parseBinding('Mod++')?.key).toBe('+');
  });

  it('applies overrides and finds actions by scope', () => {
    const keymap = buildKeymap(false, { newTab: ['Ctrl+Shift+T'], closeTab: [] });
    expect(keymap.newTab).toEqual(['Ctrl+Shift+T']);
    expect(keymap.closeTab).toEqual([]);
    const e = key('T', 'KeyT', { ctrlKey: true, shiftKey: true });
    expect(actionFor(e, keymap, false, 'global')).toBe('newTab');
    expect(actionFor(key('w', 'KeyW', { ctrlKey: true }), keymap, false, 'global')).toBeNull();
    expect(actionFor(key('r', 'KeyR', { ctrlKey: true }), keymap, false, 'terminal')).toBe(
      'historySearch',
    );
    expect(actionFor(key('r', 'KeyR', { ctrlKey: true }), keymap, false, 'global')).toBeNull();
  });

  it('opens and closes tabs with Ctrl+T / Ctrl+W, and Cmd on macOS', () => {
    for (const apple of [false, true]) {
      const keymap = buildKeymap(apple);
      const mod = apple ? { metaKey: true } : { ctrlKey: true };
      expect(actionFor(key('t', 'KeyT', mod), keymap, apple, 'global')).toBe('newTab');
      expect(actionFor(key('w', 'KeyW', mod), keymap, apple, 'global')).toBe('closeTab');
      // As in other terminal apps, Ctrl+Shift+T opens a tab outside Apple platforms (Ctrl+T
      // goes to the shell in a terminal); there Ctrl+Alt+Shift+T reopens one.
      expect(actionFor(key('T', 'KeyT', { ...mod, shiftKey: true }), keymap, apple, 'global')).toBe(
        apple ? 'reopenTab' : 'newTab',
      );
    }
    const reopen = key('T', 'KeyT', { ctrlKey: true, altKey: true, shiftKey: true });
    expect(actionFor(reopen, buildKeymap(false), false, 'global')).toBe('reopenTab');
  });

  it('finds with Ctrl+F, with or without the text editor shortcuts', () => {
    const ctrlF = key('f', 'KeyF', { ctrlKey: true });
    // As in VS Code's terminal: Ctrl+F finds (not readline's forward-char).
    expect(actionFor(ctrlF, buildKeymap(false), false, 'terminal')).toBe('search');
    const editor = buildKeymap(false, {}, true);
    expect(editor.search).toEqual(['Ctrl+F']);
    expect(actionFor(ctrlF, editor, false, 'terminal')).toBe('search');
    // A changed shortcut is kept as set; macOS has ⌘F already.
    expect(buildKeymap(false, { search: ['Ctrl+Shift+F'] }, true).search).toEqual(['Ctrl+Shift+F']);
    expect(buildKeymap(true, {}, true).search).toEqual(['Mod+F']);
    // Ctrl+Shift+F is Find in files, not the terminal's search.
    const ctrlShiftF = key('F', 'KeyF', { ctrlKey: true, shiftKey: true });
    expect(actionFor(ctrlShiftF, editor, false, 'terminal')).toBeNull();
    expect(actionFor(ctrlShiftF, editor, false, 'editor')).toBe('findInFiles');
    expect(actionFor(key('b', 'KeyB', { ctrlKey: true }), editor, false, 'terminal')).toBe(
      'bookmarkBlock',
    );
  });

  it('records bindings from key presses', () => {
    expect(bindingFromEvent(key('t', 'KeyT', { metaKey: true, shiftKey: true }), true)).toBe(
      'Mod+Shift+T',
    );
    expect(bindingFromEvent(key('r', 'KeyR', { ctrlKey: true }), true)).toBe('Ctrl+R');
    expect(bindingFromEvent(key('ArrowUp', 'ArrowUp', { ctrlKey: true }), false)).toBe('Mod+Up');
    expect(bindingFromEvent(key('Control', 'ControlLeft', { ctrlKey: true }), false)).toBeNull();
    // Recorded bindings match the event they were recorded from.
    const e = key('k', 'KeyK', { ctrlKey: true, altKey: true });
    const b = bindingFromEvent(e, false);
    expect(b && matches(e, b, false)).toBe(true);
  });

  it('has no conflicting defaults', () => {
    for (const apple of [false, true]) {
      expect([...conflicts(buildKeymap(apple)).keys()]).toEqual([]);
    }
    expect(new Set(SHORTCUTS.map((s) => s.id)).size).toBe(SHORTCUTS.length);
  });

  it('leaves the code editor its editing keys and takes the rest', () => {
    document.body.innerHTML = `
      <div class="monaco-editor"><textarea id="plain"></textarea></div>
      <div data-vim><div class="monaco-editor"><textarea id="vim"></textarea></div></div>
      <input id="other" />`;
    const at = (id: string, e: KeyboardEvent) => {
      Object.defineProperty(e, 'target', { value: document.getElementById(id) });
      return e;
    };
    const ctrl = (k: string, code: string, mods = {}) => key(k, code, { ctrlKey: true, ...mods });
    const cmd = (k: string, code: string, mods = {}) => key(k, code, { metaKey: true, ...mods });
    // Mod+K, tab and pane keys go to the app, also from the editor.
    expect(editorKeeps(at('plain', ctrl('k', 'KeyK')), false)).toBe(false);
    expect(editorKeeps(at('plain', cmd('k', 'KeyK')), true)).toBe(false);
    expect(editorKeeps(at('plain', ctrl('D', 'KeyD', { shiftKey: true })), false)).toBe(false);
    expect(editorKeeps(at('plain', key('ArrowLeft', 'ArrowLeft', { altKey: true })), false)).toBe(
      false,
    );
    expect(editorKeeps(at('plain', cmd('}', 'BracketRight', { shiftKey: true })), true)).toBe(
      false,
    );
    // Editing keys stay with the editor.
    expect(editorKeeps(at('plain', cmd('d', 'KeyD')), true)).toBe(true);
    expect(editorKeeps(at('plain', cmd(']', 'BracketRight')), true)).toBe(true);
    expect(editorKeeps(at('plain', ctrl('L', 'KeyL', { shiftKey: true })), false)).toBe(true);
    expect(editorKeeps(at('plain', ctrl('.', 'Period')), false)).toBe(true);
    expect(editorKeeps(at('plain', key('ArrowUp', 'ArrowUp', { altKey: true })), false)).toBe(true);
    expect(
      editorKeeps(
        at('plain', key('ArrowRight', 'ArrowRight', { altKey: true, shiftKey: true })),
        false,
      ),
    ).toBe(true);
    // Vim keeps its control keys; without Vim they are app shortcuts (Ctrl+O opens a file).
    expect(editorKeeps(at('vim', ctrl('o', 'KeyO')), false)).toBe(true);
    expect(editorKeeps(at('vim', ctrl('r', 'KeyR')), true)).toBe(true);
    expect(editorKeeps(at('vim', ctrl('k', 'KeyK')), false)).toBe(false);
    expect(editorKeeps(at('vim', ctrl('w', 'KeyW')), false)).toBe(false);
    expect(editorKeeps(at('plain', ctrl('o', 'KeyO')), false)).toBe(false);
    // Outside the code editor nothing is kept.
    expect(editorKeeps(at('other', key('ArrowUp', 'ArrowUp', { altKey: true })), false)).toBe(
      false,
    );
  });

  it('gives the code editor the keys IntelliJ uses while its keymap is on', () => {
    document.body.innerHTML = `
      <div class="monaco-editor"><textarea id="plain"></textarea></div>
      <div data-keymap="intellij"><div class="monaco-editor"><textarea id="ij"></textarea></div></div>
      <div data-keymap="intellij"><input id="beside" /></div>`;
    const at = (id: string, e: KeyboardEvent) => {
      Object.defineProperty(e, 'target', { value: document.getElementById(id) });
      return e;
    };
    const ctrl = (k: string, code: string, mods = {}) => key(k, code, { ctrlKey: true, ...mods });
    const cmd = (k: string, code: string, mods = {}) => key(k, code, { metaKey: true, ...mods });
    // macOS: ⌘B goes to the declaration (not the sidebar), ⌘P shows parameter info (not quick
    // open), ⌃G adds the next occurrence, ⇧F6 renames (not the previous region), ⌘[ goes back.
    expect(editorKeeps(at('ij', cmd('b', 'KeyB')), true)).toBe(true);
    expect(editorKeeps(at('ij', cmd('p', 'KeyP')), true)).toBe(true);
    expect(editorKeeps(at('ij', ctrl('g', 'KeyG')), true)).toBe(true);
    expect(editorKeeps(at('ij', key('F6', 'F6', { shiftKey: true })), true)).toBe(true);
    expect(editorKeeps(at('ij', cmd('[', 'BracketLeft')), true)).toBe(true);
    expect(editorKeeps(at('ij', cmd('Backspace', 'Backspace')), true)).toBe(true);
    // ⌘W closes the tab in IntelliJ on macOS too; the command palette stays the app's.
    expect(editorKeeps(at('ij', cmd('w', 'KeyW')), true)).toBe(false);
    expect(editorKeeps(at('ij', cmd('k', 'KeyK')), true)).toBe(false);
    expect(editorKeeps(at('ij', cmd('F', 'KeyF', { shiftKey: true })), true)).toBe(false);
    // Windows and Linux: Ctrl+W extends the selection, Alt+J adds the next occurrence, Ctrl+P
    // and Ctrl+Shift+J are parameter info and join lines.
    expect(editorKeeps(at('ij', ctrl('w', 'KeyW')), false)).toBe(true);
    expect(editorKeeps(at('ij', ctrl('W', 'KeyW', { shiftKey: true })), false)).toBe(true);
    expect(editorKeeps(at('ij', key('j', 'KeyJ', { altKey: true })), false)).toBe(true);
    expect(editorKeeps(at('ij', ctrl('p', 'KeyP')), false)).toBe(true);
    expect(editorKeeps(at('ij', ctrl('J', 'KeyJ', { shiftKey: true })), false)).toBe(true);
    expect(editorKeeps(at('ij', ctrl('ArrowLeft', 'ArrowLeft', { altKey: true })), false)).toBe(
      true,
    );
    expect(editorKeeps(at('ij', ctrl('k', 'KeyK')), false)).toBe(false);
    expect(editorKeeps(at('ij', ctrl('Tab', 'Tab')), false)).toBe(false);
    // Without the keymap, and outside the code editor, the app keeps them.
    expect(editorKeeps(at('plain', cmd('b', 'KeyB')), true)).toBe(false);
    expect(editorKeeps(at('plain', ctrl('w', 'KeyW')), false)).toBe(false);
    expect(editorKeeps(at('beside', cmd('b', 'KeyB')), true)).toBe(false);
  });

  it('tells which app keys IntelliJ takes in the code editor', () => {
    expect(sameBinding('Mod+B', 'Ctrl+B', false)).toBe(true);
    expect(sameBinding('Mod+B', 'Ctrl+B', true)).toBe(false);
    expect(sameBinding('Mod+Shift+W', 'Shift+Mod+w', true)).toBe(true);
    const keymap = buildKeymap(true);
    expect(keymap.toggleSidebar.some((k) => intellijTakes(k, true))).toBe(true);
    expect(keymap.quickOpen.some((k) => intellijTakes(k, true))).toBe(true);
    expect(keymap.closeTab.some((k) => intellijTakes(k, true))).toBe(false);
    expect(keymap.palette.some((k) => intellijTakes(k, true))).toBe(false);
    const other = buildKeymap(false);
    expect(other.closeTab.every((k) => intellijTakes(k, false))).toBe(true);
    expect(other.save.some((k) => intellijTakes(k, false))).toBe(false);
  });
});
