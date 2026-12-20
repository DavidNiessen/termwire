// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, it } from 'vitest';

import {
  SHORTCUTS,
  actionFor,
  bindingFromEvent,
  buildKeymap,
  canonicalBinding,
  configuredKeymap,
  conflicts,
  editorKeeps,
  expandLeader,
  intellijTakes,
  leaderSettings,
  matches,
  parseBinding,
  parseSequence,
  passKeyThrough,
  primaryBinding,
  sameBinding,
  validLeader,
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
    // Option composes another character on macOS; the key still counts.
    expect(matches(key('∑', 'KeyW', { metaKey: true, altKey: true }), 'Mod+Alt+W', true)).toBe(
      true,
    );
    expect(matches(key('Dead', 'KeyE', { ctrlKey: true, altKey: true }), 'Ctrl+Alt+E', true)).toBe(
      true,
    );
  });

  it('goes by the letter a Latin layout gives, not the key it is on', () => {
    // AZERTY has Z where QWERTY has W: ⌘Z / Ctrl+Z undoes, it does not close the tab.
    expect(matches(key('z', 'KeyW', { metaKey: true }), 'Mod+W', true)).toBe(false);
    expect(matches(key('z', 'KeyW', { metaKey: true }), 'Mod+Z', true)).toBe(true);
    expect(matches(key('z', 'KeyW', { ctrlKey: true }), 'Mod+W', false)).toBe(false);
    // Dvorak: X is on QWERTY's B, C on I.
    expect(matches(key('x', 'KeyB', { ctrlKey: true }), 'Mod+B', false)).toBe(false);
    expect(matches(key('c', 'KeyI', { ctrlKey: true }), 'Mod+I', false)).toBe(false);
    expect(matches(key('c', 'KeyI', { ctrlKey: true }), 'Mod+C', false)).toBe(true);
    // AZERTY keeps digits behind Shift; the digit key still counts.
    expect(matches(key('&', 'Digit1', { ctrlKey: true }), 'Mod+1', false)).toBe(true);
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

  it('has no conflicting defaults, with or without a leader key', () => {
    for (const apple of [false, true]) {
      expect([...conflicts(buildKeymap(apple), apple).keys()]).toEqual([]);
      for (const leader of ['Ctrl+A', 'Mod+Shift+A']) {
        expect([...conflicts(buildKeymap(apple, {}, false, leader), apple, leader).keys()]).toEqual(
          [],
        );
      }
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

  it('parses key sequences and keeps them out of single-key matching', () => {
    expect(parseSequence('Mod+K Mod+S')).toEqual(['Mod+K', 'Mod+S']);
    expect(parseSequence('Leader %')).toEqual(['Leader', '%']);
    expect(parseSequence('Leader Shift+5 X')).toEqual(['Leader', 'Shift+5', 'X']);
    expect(parseSequence('Mod+T')).toEqual(['Mod+T']);
    // At most three chords, `Leader` only first and never alone, every chord valid.
    expect(parseSequence('A B C D')).toBeNull();
    expect(parseSequence('X Leader')).toBeNull();
    expect(parseSequence('Leader')).toBeNull();
    expect(parseSequence('Mod+K Hyper+S')).toBeNull();
    expect(parseSequence('')).toBeNull();
    expect(parseBinding('Mod+K Mod+S')).toBeNull();
    expect(parseBinding('Leader')).toBeNull();
    // A single key press never matches a sequence (its first chord included).
    expect(matches(key('k', 'KeyK', { ctrlKey: true }), 'Mod+K Mod+S', false)).toBe(false);
    const keymap = buildKeymap(false, { palette: ['Mod+K Mod+P'] });
    expect(actionFor(key('k', 'KeyK', { ctrlKey: true }), keymap, false, 'global')).toBeNull();
  });

  it('adds the leader bindings only once a leader key is set', () => {
    const off = buildKeymap(false);
    expect(off.splitRight).toEqual(['Ctrl+Shift+D', 'Alt+Shift+=']);
    const on = buildKeymap(false, {}, false, 'Ctrl+A');
    expect(on.splitRight).toEqual(['Ctrl+Shift+D', 'Alt+Shift+=', 'Ctrl+A %']);
    expect(on.zoomPane).toContain('Ctrl+A Z');
    expect(on.renameTab).toContain('Ctrl+A ,');
    // As set: `Leader` stays, whether or not a leader is set.
    expect(configuredKeymap(false).splitRight).toContain('Leader %');
    // A user's own list replaces the defaults, leader ones included.
    expect(buildKeymap(false, { splitRight: ['Leader V'] }, false, 'Ctrl+A').splitRight).toEqual([
      'Ctrl+A V',
    ]);
    expect(expandLeader('Leader %', '')).toBeNull();
    expect(expandLeader('Mod+K Mod+S', '')).toBe('Mod+K Mod+S');
    expect(expandLeader('Leader %', 'Ctrl+Space')).toBe('Ctrl+Space %');
    // Malformed overrides (from a newer or broken document) are dropped.
    expect(buildKeymap(false, { newTab: ['A B C D', 'Mod+T'] }).newTab).toEqual(['Mod+T']);
  });

  it('only takes a leader key that types nothing', () => {
    expect(validLeader('Ctrl+A')).toBe(true);
    expect(validLeader('Ctrl+Space')).toBe(true);
    expect(validLeader('Alt+W')).toBe(true);
    expect(validLeader('F12')).toBe(true);
    expect(validLeader('A')).toBe(false);
    expect(validLeader('Shift+A')).toBe(false);
    expect(validLeader('Ctrl+Esc')).toBe(false);
    expect(validLeader('Ctrl+A B')).toBe(false);
    expect(leaderSettings({ key: 'Q', timeout: 50 })).toEqual({ key: '', timeout: 300 });
    expect(leaderSettings({ key: 'Ctrl+A', timeout: 2000 })).toEqual({
      key: 'Ctrl+A',
      timeout: 2000,
    });
    expect(leaderSettings(null)).toEqual({ key: '', timeout: 1500 });
    expect(leaderSettings({ timeout: Number.NaN }).timeout).toBe(1500);
    expect(leaderSettings({ timeout: 1e9 }).timeout).toBe(10_000);
  });

  it('finds sequences that start like another binding, and the leader used alone', () => {
    // Mod+K is the palette: Mod+K Mod+S makes it wait for a second key.
    const keymap = buildKeymap(false, { lock: ['Mod+K Mod+L'] });
    const c = conflicts(keymap, false);
    expect(c.get('c:k')?.prefix).toEqual(['lock']);
    expect(c.get('c:k c:l')?.prefix).toEqual(['palette']);
    // Mod and Ctrl are the same key outside Apple platforms, not on them.
    expect(canonicalBinding('Mod+T', false)).toBe(canonicalBinding('Ctrl+T', false));
    expect(canonicalBinding('Mod+T', true)).not.toBe(canonicalBinding('Ctrl+T', true));
    const same = conflicts(buildKeymap(false, { lock: ['Ctrl+K'] }), false);
    expect(same.get('c:k')?.same.sort()).toEqual(['lock', 'palette']);
    // Terminal and editor bindings never compete.
    const scoped = buildKeymap(false, { clear: ['Alt+Q Alt+S'], save: ['Alt+Q Alt+S'] });
    expect(conflicts(scoped, false).get('a:q a:s')).toBeUndefined();
    // Ctrl+Space as the leader: the suggestions' key never runs, the leader bindings are fine.
    const leader = conflicts(buildKeymap(false, {}, false, 'Ctrl+Space'), false, 'Ctrl+Space');
    expect(leader.get('c:space')?.leader).toBe(true);
    expect(leader.get('c:space :%')).toBeUndefined();
    // Ctrl+B outside Apple platforms is Mod+B (the project explorer, bookmarks) too.
    const ctrlB = conflicts(buildKeymap(false, {}, false, 'Ctrl+B'), false, 'Ctrl+B');
    expect(ctrlB.get('c:b')?.leader).toBe(true);
    expect(conflicts(buildKeymap(true, {}, false, 'Ctrl+B'), true, 'Ctrl+B').size).toBe(0);
  });

  it('shows a single key in menus before a sequence', () => {
    const keymap = buildKeymap(false, { lock: ['Ctrl+A L', 'Mod+Shift+L'] });
    expect(primaryBinding(keymap, 'lock')).toBe('Mod+Shift+L');
    expect(primaryBinding(buildKeymap(false, { lock: ['Ctrl+A L'] }), 'lock')).toBe('Ctrl+A L');
  });

  it('lets a passed-through key go past every shortcut', () => {
    const e = key('t', 'KeyT', { ctrlKey: true });
    passKeyThrough(e);
    expect(actionFor(e, buildKeymap(false), false, 'global')).toBeNull();
  });
});
