// SPDX-License-Identifier: GPL-3.0-or-later
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { DEAD_KEY_SETTLE_MS, DeadKeyCommit } from './deadKeys';

/** The commit, and what reaches the shell: its own typing and the terminal's data let through. */
function setup() {
  const sent: string[] = [];
  const commit = new DeadKeyCommit((d) => sent.push(`commit:${d}`));
  /** The terminal types `data`. */
  const term = (data: string) => {
    if (!commit.data(data)) sent.push(data);
  };
  const down = (key: string, code: string, altKey = false) => commit.keydown({ key, code, altKey });
  const up = (code: string) => commit.keyup({ code });
  /** ~ on a German Mac: Option+N, a dead key, starts a composition showing ~. */
  const tilde = (meta = false) => {
    down('Alt', 'AltLeft', true);
    down('Dead', 'KeyN', true);
    commit.compositionstart(meta);
    commit.compositionupdate('~');
    up('KeyN');
    up('AltLeft');
  };
  return { sent, commit, term, down, up, tilde };
}

describe('DeadKeyCommit', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('types ~ and / once when / ends the composition (the macOS web view’s events)', () => {
    const { sent, commit, term, down, up, tilde } = setup();
    tilde();
    down('Shift', 'ShiftLeft');
    down('~/', 'Digit7');
    commit.compositionend('~');
    // xterm.js types the composition, then the keypress's character (the accent again)…
    term('~');
    term('~');
    // …and leaves out the key's own character, inserted with an input event.
    commit.input({ inputType: 'insertText', data: '/' });
    vi.advanceTimersByTime(0);
    expect(sent).toEqual(['commit:~/']);
    up('Digit7');
    up('ShiftLeft');
    // Typing goes on as usual.
    term('a');
    expect(sent).toEqual(['commit:~/', 'a']);
  });

  it('types the composition when it ended with the accent’s key up, before the next key', () => {
    const { sent, commit, term, down, up } = setup();
    down('Dead', 'KeyN', true);
    commit.compositionstart();
    commit.compositionupdate('~');
    up('KeyN');
    commit.compositionend('~');
    down('7', 'Digit7');
    commit.input({ inputType: 'insertText', data: '7' });
    term('~7');
    vi.advanceTimersByTime(0);
    up('Digit7');
    expect(sent).toEqual(['commit:~7']);
  });

  it('types what the accent combined into once', () => {
    const { sent, commit, term, down, up, tilde } = setup();
    tilde();
    down('n', 'KeyN');
    commit.compositionupdate('ñ');
    commit.compositionend('ñ');
    term('ñ');
    term('ñ');
    vi.advanceTimersByTime(0);
    up('KeyN');
    expect(sent).toEqual(['commit:ñ']);
  });

  it('types the accent alone after Space', () => {
    const { sent, commit, term, down, up, tilde } = setup();
    tilde();
    down(' ', 'Space');
    commit.compositionend('~');
    term('~');
    term('~');
    up('Space');
    expect(sent).toEqual(['commit:~']);
  });

  it('types the accent first, then a key that is not text', () => {
    const { sent, commit, term, down, tilde } = setup();
    tilde();
    down('Enter', 'Enter');
    term('~');
    term('\r');
    expect(sent).toEqual(['commit:~', '\r']);
    // The composition ends after: it was typed.
    commit.compositionend('~');
    vi.advanceTimersByTime(DEAD_KEY_SETTLE_MS);
    term('b');
    expect(sent).toEqual(['commit:~', '\r', 'b']);
  });

  it('types nothing when the composition is cancelled', () => {
    const { sent, commit, down, up, tilde } = setup();
    tilde();
    down('Backspace', 'Backspace');
    commit.compositionupdate('');
    commit.compositionend('');
    vi.advanceTimersByTime(0);
    up('Backspace');
    expect(sent).toEqual([]);
  });

  it('types a committed accent after a while when no key comes up', () => {
    const { sent, commit, term, down, up } = setup();
    down('Dead', 'KeyN', true);
    commit.compositionstart();
    commit.compositionupdate('~');
    up('KeyN');
    commit.compositionend('~');
    term('~');
    vi.advanceTimersByTime(DEAD_KEY_SETTLE_MS - 1);
    expect(sent).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(sent).toEqual(['commit:~']);
    term('x');
    expect(sent).toEqual(['commit:~', 'x']);
  });

  it('types the composition before the next key when keys overlap', () => {
    const { sent, commit, term, down, up, tilde } = setup();
    tilde();
    down('~/', 'Digit7');
    commit.compositionend('~');
    term('~');
    commit.input({ inputType: 'insertText', data: '/' });
    // h goes down before / comes up, and before the composition's text was typed.
    down('h', 'KeyH');
    term('h');
    up('Digit7');
    expect(sent).toEqual(['commit:~/', 'h']);
  });

  it('leaves a dead key taken as Meta to the terminal', () => {
    const { sent, commit, term, tilde } = setup();
    tilde(true);
    term('\x1bn');
    commit.compositionend('~');
    term('~');
    expect(sent).toEqual(['\x1bn', '~']);
  });

  it('leaves an input method’s compositions to the terminal', () => {
    const { sent, commit, term, down, up } = setup();
    down('Process', 'KeyN');
    commit.compositionstart();
    commit.compositionupdate('ㄴ');
    commit.compositionend('ㄴ');
    term('ㄴ');
    up('KeyN');
    expect(sent).toEqual(['ㄴ']);
  });

  it('types a composition before the next one starts', () => {
    const { sent, commit, term, down, tilde } = setup();
    tilde();
    // A second dead key ends the first composition and starts its own.
    down('Dead', 'KeyN', true);
    commit.compositionend('~');
    term('~');
    commit.compositionstart();
    expect(sent).toEqual(['commit:~']);
    commit.compositionupdate('~');
    down(' ', 'Space');
    commit.compositionend('~');
    term('~');
    commit.close();
    expect(sent).toEqual(['commit:~', 'commit:~']);
  });
});
