// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, it } from 'vitest';

import {
  cellAt,
  cellWidth,
  clickKeys,
  clipboardKey,
  deleteSelectionKeys,
  editorKey,
  historyOnArrowUp,
  indexAtCell,
  isComposingKey,
  isMacSelectAll,
  layOut,
  decidedOnKeydown,
  isShiftEnter,
  newlineKey,
  nextWordStart,
  offsetAt,
  prevWordStart,
  selectionKey,
  stepGrapheme,
} from './keys';

const key = (
  k: string,
  mods: Partial<Record<'ctrl' | 'shift' | 'alt' | 'meta', boolean>> = {},
) => ({
  type: 'keydown',
  key: k,
  code: `Key${k.toUpperCase()}`,
  ctrlKey: mods.ctrl ?? false,
  shiftKey: mods.shift ?? false,
  altKey: mods.alt ?? false,
  metaKey: mods.meta ?? false,
});

describe('isMacSelectAll', () => {
  it('is ⌘A alone', () => {
    expect(isMacSelectAll(key('a', { meta: true }))).toBe(true);
    // A layout without Latin letters (Russian): the A key.
    expect(isMacSelectAll({ ...key('a', { meta: true }), key: 'ф' })).toBe(true);
    expect(isMacSelectAll(key('a', { ctrl: true }))).toBe(false);
    expect(isMacSelectAll(key('A', { meta: true, shift: true }))).toBe(false);
    expect(isMacSelectAll(key('a', { meta: true, alt: true }))).toBe(false);
    expect(isMacSelectAll({ ...key('a', { meta: true }), type: 'keyup' })).toBe(false);
  });
});

describe('clipboard keys', () => {
  it('copies with Ctrl+C only while text is selected (Windows, Linux)', () => {
    expect(clipboardKey(key('c', { ctrl: true }), false, true)).toBe('copy');
    // No selection: ^C goes to the shell.
    expect(clipboardKey(key('c', { ctrl: true }), false, false)).toBeNull();
    expect(clipboardKey(key('C', { ctrl: true, shift: true }), false, true)).toBe('copy');
    expect(clipboardKey(key('C', { ctrl: true, shift: true }), false, false)).toBeNull();
    // AltGr (Ctrl+Alt) types characters.
    expect(clipboardKey(key('c', { ctrl: true, alt: true }), false, true)).toBeNull();
    expect(clipboardKey({ ...key('c', { ctrl: true }), type: 'keyup' }, false, true)).toBeNull();
  });

  it('pastes with Ctrl+V and leaves Ctrl+Shift+V to its shortcut', () => {
    expect(clipboardKey(key('v', { ctrl: true }), false, false)).toBe('paste');
    expect(clipboardKey(key('V', { ctrl: true, shift: true }), false, false)).toBeNull();
    expect(clipboardKey(key('v'), false, false)).toBeNull();
  });

  it('leaves Ctrl+V to a full-screen program, and ⌘V pastes there', () => {
    expect(clipboardKey(key('v', { ctrl: true }), false, false, true)).toBeNull();
    expect(clipboardKey(key('v', { meta: true }), true, false, true)).toBe('paste');
    // Copying a selection stays.
    expect(clipboardKey(key('c', { ctrl: true }), false, true, true)).toBe('copy');
  });

  it('follows the physical key on other alphabets', () => {
    expect(clipboardKey({ ...key('с', { ctrl: true }), code: 'KeyC' }, false, true)).toBe('copy');
  });

  it('keeps macOS as it is: ⌘C copies, ⌃C always interrupts', () => {
    expect(clipboardKey(key('c', { meta: true }), true, true)).toBe('copy');
    expect(clipboardKey(key('c', { meta: true }), true, false)).toBeNull();
    expect(clipboardKey(key('c', { ctrl: true }), true, true)).toBeNull();
    expect(clipboardKey(key('C', { ctrl: true, shift: true }), true, true)).toBe('copy');
    // ⌘V pastes (through the browser's paste event).
    expect(clipboardKey(key('v', { meta: true }), true, false)).toBe('paste');
    expect(clipboardKey(key('v', { ctrl: true }), true, false)).toBeNull();
  });
});

describe('selection keys', () => {
  const arrow = (k: string, mods: Partial<Record<'ctrl' | 'shift' | 'alt' | 'meta', boolean>>) => ({
    ...key(k, mods),
    code: k,
  });

  it('selects by character, word and line on Windows and Linux', () => {
    expect(selectionKey(arrow('ArrowLeft', { shift: true }), false)).toEqual({
      dir: -1,
      by: 'char',
    });
    expect(selectionKey(arrow('ArrowRight', { shift: true, ctrl: true }), false)).toEqual({
      dir: 1,
      by: 'word',
    });
    expect(selectionKey(arrow('Home', { shift: true }), false)).toEqual({ dir: -1, by: 'line' });
    expect(selectionKey(arrow('End', { shift: true }), false)).toEqual({ dir: 1, by: 'line' });
    expect(selectionKey(arrow('ArrowLeft', {}), false)).toBeNull();
    expect(selectionKey(arrow('ArrowLeft', { shift: true, alt: true }), false)).toBeNull();
  });

  it('selects with the macOS keys: ⇧ by character, ⌥⇧ by word, ⌘⇧ to the line ends', () => {
    expect(selectionKey(arrow('ArrowRight', { shift: true }), true)).toEqual({
      dir: 1,
      by: 'char',
    });
    expect(selectionKey(arrow('ArrowLeft', { shift: true, alt: true }), true)).toEqual({
      dir: -1,
      by: 'word',
    });
    expect(selectionKey(arrow('ArrowLeft', { shift: true, meta: true }), true)).toEqual({
      dir: -1,
      by: 'line',
    });
    expect(selectionKey(arrow('End', { shift: true }), true)).toEqual({ dir: 1, by: 'line' });
    // ⌃⇧ arrows and ⌘⌥⇧ arrows belong to shortcuts.
    expect(selectionKey(arrow('ArrowLeft', { shift: true, ctrl: true }), true)).toBeNull();
    expect(
      selectionKey(arrow('ArrowLeft', { shift: true, alt: true, meta: true }), true),
    ).toBeNull();
  });
});

describe('text-editor keys', () => {
  const ctx = (line: string | null, cursor = line?.length ?? 0, posix = true) => ({
    fullScreen: false,
    input: line === null ? null : { line, cursor },
    posix,
  });
  const press = (k: string, mods: Partial<Record<'ctrl' | 'shift' | 'alt' | 'meta', boolean>>) => ({
    ...key(k, mods),
    code: k.length === 1 ? `Key${k.toUpperCase()}` : k,
  });

  it('finds word boundaries like a text field', () => {
    expect(prevWordStart('git commit -m', 13)).toBe(12);
    expect(prevWordStart('git commit  ', 12)).toBe(4);
    expect(prevWordStart('cd C:\\Users\\me', 14)).toBe(12);
    expect(nextWordStart('git commit -m', 0)).toBe(4);
    expect(nextWordStart('git commit -m', 4)).toBe(11);
    expect(nextWordStart('ab', 2)).toBe(2);
  });

  it('selects everything with Ctrl+A, except in full-screen programs', () => {
    expect(editorKey(press('a', { ctrl: true }), ctx(null))).toEqual({ selectAll: true });
    expect(editorKey(press('a', { ctrl: true }), { ...ctx(null), fullScreen: true })).toBeNull();
    expect(editorKey(press('a', {}), ctx(null))).toBeNull();
  });

  it('turns word keys into plain keys when the line is known', () => {
    expect(editorKey(press('Backspace', { ctrl: true }), ctx('echo hello'))).toEqual({
      send: '\x7f'.repeat(5),
    });
    expect(editorKey(press('Delete', { ctrl: true }), ctx('echo hello', 0, false))).toEqual({
      send: '\x1b[3~'.repeat(5),
    });
    expect(editorKey(press('ArrowLeft', { ctrl: true }), ctx('dir C:\\', 7, false))).toEqual({
      send: '\x1b[D'.repeat(2),
    });
    // Characters, not UTF-16 units.
    expect(editorKey(press('Backspace', { ctrl: true }), ctx('echo 😀😀'))).toEqual({
      send: '\x7f\x7f',
    });
  });

  it('falls back to the POSIX word bindings without the line', () => {
    expect(editorKey(press('Backspace', { ctrl: true }), ctx(null))).toEqual({ send: '\x17' });
    expect(editorKey(press('ArrowRight', { ctrl: true }), ctx(null))).toEqual({ send: '\x1bf' });
    // cmd and PowerShell keep their own handling of the key.
    expect(editorKey(press('Backspace', { ctrl: true }), ctx(null, 0, false))).toBeNull();
    expect(editorKey(press('Backspace', { ctrl: true, alt: true }), ctx(null))).toBeNull();
  });
});

describe('cell width', () => {
  it('counts wide characters twice and combining marks not at all', () => {
    expect(cellWidth('ls -la')).toBe(6);
    expect(cellWidth('echo 日本')).toBe(9);
    expect(cellWidth('e\u0301')).toBe(1);
    expect(cellWidth('🚀')).toBe(2);
  });
});

describe('selections in the command line', () => {
  it('maps cells to offsets and steps by character', () => {
    expect(indexAtCell('ls -la', 3)).toBe(3);
    expect(indexAtCell('日本 x', 2)).toBe(1);
    expect(indexAtCell('ab', 9)).toBe(2);
    expect(stepGrapheme('a😀b', 1, 1)).toBe(3);
    expect(stepGrapheme('a😀b', 3, -1)).toBe(1);
    expect(stepGrapheme('ab', 0, -1)).toBe(0);
    expect(stepGrapheme('ab', 2, 1)).toBe(2);
  });

  it('deletes a selection with plain keys from anywhere on the line', () => {
    const line = 'git commit -m wip';
    // Cursor at the end, "commit " selected: back over " -m wip", delete 7.
    expect(deleteSelectionKeys({ line, cursor: 17 }, { start: 4, end: 11 })).toBe(
      '\x1b[D'.repeat(6) + '\x7f'.repeat(7),
    );
    // Cursor at the start: forward to the end of the selection first.
    expect(deleteSelectionKeys({ line, cursor: 0 }, { start: 0, end: 3 })).toBe(
      '\x1b[C'.repeat(3) + '\x7f'.repeat(3),
    );
  });
});

describe('Shift+Enter', () => {
  const at = { fullScreen: false, atPrompt: true };
  it('sends what each shell takes to add a line to the command', () => {
    // bash and zsh: the key their integration binds; fish and PowerShell: Alt+Enter.
    expect(newlineKey({ ...at, newline: 'key' })).toBe('\x1b[2426~');
    expect(newlineKey({ ...at, newline: 'alt' })).toBe('\x1b\r');
    // cmd, or a shell without integration (reports none): Enter as before.
    expect(newlineKey({ ...at, newline: null })).toBeNull();
  });

  it('stays Enter in full-screen programs and while a command runs', () => {
    expect(newlineKey({ ...at, fullScreen: true, newline: 'key' })).toBeNull();
    expect(newlineKey({ ...at, atPrompt: false, newline: 'key' })).toBeNull();
  });

  it('is Shift+Enter alone, without other modifiers', () => {
    expect(isShiftEnter(key('Enter', { shift: true }))).toBe(true);
    expect(isShiftEnter(key('Enter'))).toBe(false);
    expect(isShiftEnter(key('Enter', { shift: true, ctrl: true }))).toBe(false);
    expect(isShiftEnter(key('Enter', { shift: true, alt: true }))).toBe(false);
    expect(isShiftEnter(key('Enter', { shift: true, meta: true }))).toBe(false);
    expect(isShiftEnter({ ...key('Enter', { shift: true }), type: 'keyup' })).toBe(false);
  });
});

describe('keys the terminal decides on their keydown', () => {
  const linux = { mac: false, windows: false, optionIsMeta: false };
  const typed = (k: ReturnType<typeof key>, ctx = linux) =>
    decidedOnKeydown({ ...k, isComposing: false }, ctx);

  it('are keys that send or do something of their own', () => {
    expect(typed(key('r', { ctrl: true }))).toBe(true);
    expect(typed(key('Enter'))).toBe(true);
    expect(typed(key('Enter', { shift: true }))).toBe(true);
    expect(typed(key('ArrowUp'))).toBe(true);
    expect(typed(key('Tab'))).toBe(true);
    expect(typed(key('Escape'))).toBe(true);
    expect(typed(key('F5'))).toBe(true);
    // Alt+letter: Escape and the letter (Linux, Windows; Option as Meta on a Mac).
    expect(typed(key('b', { alt: true }))).toBe(true);
    expect(typed(key('b', { alt: true }), { ...linux, mac: true, optionIsMeta: true })).toBe(true);
  });

  it('are not text typed, which comes as input after the keydown', () => {
    expect(typed(key('a'))).toBe(false);
    expect(typed(key('A', { shift: true }))).toBe(false);
    expect(typed(key(' '))).toBe(false);
    expect(typed(key('é'))).toBe(false);
    // Option on a Mac, AltGr on Windows: a character of the keyboard's third level.
    expect(typed(key('ƒ', { alt: true }), { ...linux, mac: true })).toBe(false);
    expect(typed(key('@', { ctrl: true, alt: true }), { ...linux, windows: true })).toBe(false);
    expect(typed(key('Dead'))).toBe(false);
    expect(typed(key('Process'))).toBe(false);
    expect(decidedOnKeydown({ ...key('Enter'), isComposing: true }, linux)).toBe(false);
  });

  it('are not modifiers alone, nor a key let go', () => {
    expect(typed(key('Shift', { shift: true }))).toBe(false);
    expect(typed(key('Control', { ctrl: true }))).toBe(false);
    expect(typed({ ...key('Enter'), type: 'keyup' })).toBe(false);
  });
});

describe('click to move the cursor', () => {
  // `$ echo one` on row 5 (input from column 2), `echo two` on row 6, 20 columns.
  const input = {
    line: 'echo one\necho two',
    cursor: 17,
    starts: [
      { row: 5, col: 2 },
      { row: 6, col: 0 },
    ],
  };
  const LEFT = '\x1b[D';
  const RIGHT = '\x1b[C';

  it('finds the offset of a click in a command with several lines', () => {
    expect(offsetAt(input, 5, 6, 20)).toBe(4);
    expect(offsetAt(input, 6, 4, 20)).toBe(13);
    // Past the end of a line: its end; under the command: the end.
    expect(offsetAt(input, 5, 17, 20)).toBe(8);
    expect(offsetAt(input, 9, 3, 20)).toBe(17);
    // On the prompt, or above the command: nothing.
    expect(offsetAt(input, 5, 1, 20)).toBeNull();
    expect(offsetAt(input, 4, 6, 20)).toBeNull();
    expect(cellAt(input, 4, 20)).toBe(5 * 20 + 6);
    expect(cellAt(input, 13, 20)).toBe(6 * 20 + 4);
  });

  it('moves with arrow keys, over the line break', () => {
    expect(clickKeys(input, 5, 6, 20)).toBe(LEFT.repeat(13));
    expect(clickKeys(input, 6, 8, 20)).toBe('');
    expect(clickKeys({ ...input, cursor: 0 }, 6, 4, 20)).toBe(RIGHT.repeat(13));
    expect(clickKeys(input, 3, 0, 20)).toBeNull();
  });

  it('counts wide characters and wrapped rows as the terminal lays them out', () => {
    // `$ 日本 echo` wraps at 8 columns: `日本 e` on row 0, `cho` on row 1.
    const wide = { line: '日本 echo', cursor: 0, starts: [{ row: 0, col: 2 }] };
    expect(offsetAt(wide, 0, 6, 8)).toBe(2);
    expect(offsetAt(wide, 0, 5, 8)).toBe(2);
    expect(offsetAt(wide, 1, 1, 8)).toBe(5);
    expect(clickKeys(wide, 1, 1, 8)).toBe(RIGHT.repeat(5));
  });
});

describe('↑ and the command history', () => {
  it('opens it only with a plain ↑ at an empty, single-line command', () => {
    expect(historyOnArrowUp(key('ArrowUp'), '')).toBe(true);
    expect(historyOnArrowUp(key('ArrowUp'), '  ')).toBe(true);
    expect(historyOnArrowUp(key('ArrowUp'), 'ls')).toBe(false);
    // In a command of several lines, ↑ goes to the line above.
    expect(historyOnArrowUp(key('ArrowUp'), '\n')).toBe(false);
    expect(historyOnArrowUp(key('ArrowUp'), 'echo a \\\n')).toBe(false);
    expect(historyOnArrowUp(key('ArrowUp'), null)).toBe(false);
    expect(historyOnArrowUp(key('ArrowUp', { shift: true }), '')).toBe(false);
    expect(historyOnArrowUp(key('ArrowUp', { alt: true }), '')).toBe(false);
    expect(historyOnArrowUp(key('ArrowDown'), '')).toBe(false);
  });
});

describe('layOut', () => {
  it('starts each line after the first at the start of the row after the one before', () => {
    expect(layOut('ls', { row: 3, col: 5 }, 10)).toEqual([{ row: 3, col: 5 }]);
    // "abcde" ends on the last column: the break goes one row down, not two.
    expect(layOut('abcde\n\nx', { row: 3, col: 5 }, 10)).toEqual([
      { row: 3, col: 5 },
      { row: 4, col: 0 },
      { row: 5, col: 0 },
    ]);
    // A line that wraps takes the rows it fills.
    expect(layOut('abcdefg\nx', { row: 0, col: 5 }, 10)).toEqual([
      { row: 0, col: 5 },
      { row: 2, col: 0 },
    ]);
  });
});

describe('isComposingKey', () => {
  it('is a key an input method takes while composing', () => {
    expect(
      isComposingKey(new KeyboardEvent('keydown', { key: 'ArrowUp', isComposing: true })),
    ).toBe(true);
    expect(isComposingKey(new KeyboardEvent('keydown', { key: 'Process' }))).toBe(true);
    // WebKit: the key typed, with keyCode 229.
    // eslint-disable-next-line @typescript-eslint/no-deprecated
    expect(isComposingKey(new KeyboardEvent('keydown', { key: 'a', keyCode: 229 }))).toBe(true);
    // eslint-disable-next-line @typescript-eslint/no-deprecated
    expect(isComposingKey(new KeyboardEvent('keydown', { key: 'ArrowUp', keyCode: 38 }))).toBe(
      false,
    );
  });
});
