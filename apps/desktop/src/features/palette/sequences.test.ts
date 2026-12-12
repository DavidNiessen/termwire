// SPDX-License-Identifier: GPL-3.0-or-later
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  SequenceController,
  SequenceMatcher,
  compile,
  nextKeys,
  type KeyContext,
  type PendingView,
  type Step,
} from './sequences';
import { buildKeymap, type ShortcutOverrides, type ShortcutScope } from './shortcuts';

function key(
  k: string,
  code: string,
  mods: Partial<Pick<KeyboardEvent, 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey' | 'repeat'>> = {},
): KeyboardEvent {
  return new KeyboardEvent('keydown', { key: k, code, ...mods });
}

const ctrlA = () => key('a', 'KeyA', { ctrlKey: true });
const ctrlK = () => key('k', 'KeyK', { ctrlKey: true });
const percent = () => key('%', 'Digit5', { shiftKey: true });

/** Everywhere: a terminal and an editor both count, and every sequence may start. */
const anywhere: KeyContext = { inScope: () => true, mayStart: () => true };

function where(scopes: ShortcutScope[], mayStart = true): KeyContext {
  return { inScope: (s) => s === 'global' || scopes.includes(s), mayStart: () => mayStart };
}

function matcher(overrides: ShortcutOverrides = {}, leader = '', apple = false) {
  const m = new SequenceMatcher();
  m.setCompiled(compile(buildKeymap(apple, overrides, false, leader), apple, leader));
  return m;
}

const ran = (s: Step) => (s.kind === 'run' ? s.entry.id : null);

describe('key sequences', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('does nothing without sequences or a leader key', () => {
    const m = matcher();
    expect(m.feed(ctrlA(), false, anywhere)).toEqual({ kind: 'none' });
    expect(m.feed(ctrlK(), false, anywhere)).toEqual({ kind: 'none' });
    expect(m.pending).toBeNull();
  });

  it('runs a two-chord sequence and swallows its first key', () => {
    const m = matcher({ lock: ['Mod+K Mod+L'] });
    expect(m.feed(ctrlK(), false, anywhere).kind).toBe('wait');
    expect(m.pending?.pressed).toEqual(['Mod+K']);
    expect(ran(m.feed(key('l', 'KeyL', { ctrlKey: true }), false, anywhere))).toBe('lock');
    expect(m.pending).toBeNull();
  });

  it('runs a three-chord sequence', () => {
    const m = matcher({ lock: ['Alt+G Alt+O L'] });
    expect(m.feed(key('g', 'KeyG', { altKey: true }), false, anywhere).kind).toBe('wait');
    expect(m.feed(key('o', 'KeyO', { altKey: true }), false, anywhere).kind).toBe('wait');
    expect(m.pending?.pressed).toEqual(['Alt+G', 'Alt+O']);
    expect(ran(m.feed(key('l', 'KeyL'), false, anywhere))).toBe('lock');
  });

  it('cancels and swallows a key that continues no sequence', () => {
    const m = matcher({ lock: ['Mod+K Mod+L'] });
    m.feed(ctrlK(), false, anywhere);
    expect(m.feed(key('x', 'KeyX'), false, anywhere)).toEqual({ kind: 'cancel' });
    expect(m.pending).toBeNull();
    // The next key is an ordinary one again.
    expect(m.feed(key('x', 'KeyX'), false, anywhere)).toEqual({ kind: 'none' });
  });

  it('cancels with Esc', () => {
    const m = matcher({}, 'Ctrl+A');
    m.feed(ctrlA(), false, anywhere);
    expect(m.feed(key('Escape', 'Escape'), false, anywhere)).toEqual({ kind: 'cancel' });
    expect(m.pending).toBeNull();
  });

  it('waits through modifiers and a held key repeating', () => {
    const m = matcher({}, 'Ctrl+A');
    m.feed(ctrlA(), false, anywhere);
    // Shift on its way to %: the hint stays.
    expect(m.feed(key('Shift', 'ShiftLeft', { shiftKey: true }), false, anywhere)).toEqual({
      kind: 'none',
    });
    expect(m.feed(key('a', 'KeyA', { ctrlKey: true, repeat: true }), false, anywhere)).toEqual({
      kind: 'wait',
    });
    expect(ran(m.feed(percent(), false, anywhere))).toBe('splitRight');
  });

  it('runs the default leader bindings once a leader is set', () => {
    const m = matcher({}, 'Ctrl+A');
    expect(m.feed(ctrlA(), false, anywhere).kind).toBe('wait');
    expect(m.pending?.leader).toBe(true);
    expect(ran(m.feed(percent(), false, anywhere))).toBe('splitRight');
    m.feed(ctrlA(), false, anywhere);
    expect(ran(m.feed(key('"', 'Quote', { shiftKey: true }), false, anywhere))).toBe('splitDown');
    m.feed(ctrlA(), false, anywhere);
    expect(ran(m.feed(key('ArrowLeft', 'ArrowLeft'), false, anywhere))).toBe('focusPaneLeft');
    m.feed(ctrlA(), false, anywhere);
    // By the physical key on other layouts (a Russian layout's Z).
    expect(ran(m.feed(key('я', 'KeyZ'), false, anywhere))).toBe('zoomPane');
    m.feed(ctrlA(), false, anywhere);
    expect(ran(m.feed(key(',', 'Comma'), false, anywhere))).toBe('renameTab');
  });

  it('sends the leader itself when it is pressed twice', () => {
    const m = matcher({}, 'Ctrl+A');
    m.feed(ctrlA(), false, anywhere);
    expect(m.feed(ctrlA(), false, anywhere)).toEqual({ kind: 'pass' });
    expect(m.pending).toBeNull();
    // A leader with nothing bound after it still waits, so twice still sends it.
    const bare = matcher(
      { splitRight: [], splitDown: [], newTab: [], closeTab: [], zoomPane: [] },
      'Ctrl+Space',
    );
    expect(bare.feed(key(' ', 'Space', { ctrlKey: true }), false, anywhere).kind).toBe('wait');
    expect(bare.feed(key(' ', 'Space', { ctrlKey: true }), false, anywhere)).toEqual({
      kind: 'pass',
    });
  });

  it('wins over the editor and the shell, unlike other sequences', () => {
    // The leader starts where a sequence may not (the shell's Ctrl+A).
    const m = matcher({ lock: ['Mod+K Mod+L'] }, 'Ctrl+A');
    expect(m.feed(ctrlA(), false, where([], false)).kind).toBe('wait');
    m.cancel();
    expect(m.feed(ctrlK(), false, where([], false))).toEqual({ kind: 'none' });
  });

  it('starts only sequences of the scope the key was pressed in', () => {
    const m = matcher({ clear: ['Alt+Q C'], save: ['Alt+Q S'] });
    const altQ = () => key('q', 'KeyQ', { altKey: true });
    expect(m.feed(altQ(), false, where([]))).toEqual({ kind: 'none' });
    expect(m.feed(altQ(), false, where(['terminal'])).kind).toBe('wait');
    expect(m.pending?.candidates.map((c) => c.id)).toEqual(['clear']);
    expect(m.feed(key('s', 'KeyS'), false, anywhere)).toEqual({ kind: 'cancel' });
    m.feed(altQ(), false, where(['editor']));
    expect(ran(m.feed(key('s', 'KeyS'), false, anywhere))).toBe('save');
  });

  it('runs a complete sequence before a longer one that starts the same', () => {
    const m = matcher({ lock: ['Alt+Q L'], settings: ['Alt+Q L X'] });
    m.feed(key('q', 'KeyQ', { altKey: true }), false, anywhere);
    expect(ran(m.feed(key('l', 'KeyL'), false, anywhere))).toBe('lock');
  });

  it('uses ⌘ for Mod on Apple platforms', () => {
    const m = matcher({ lock: ['Mod+K Mod+L'] }, '', true);
    expect(m.feed(ctrlK(), true, anywhere)).toEqual({ kind: 'none' });
    expect(m.feed(key('k', 'KeyK', { metaKey: true }), true, anywhere).kind).toBe('wait');
    expect(ran(m.feed(key('l', 'KeyL', { metaKey: true }), true, anywhere))).toBe('lock');
  });

  it('ignores a key typed while an input method composes', () => {
    const m = matcher({}, 'Ctrl+A');
    const composing = new KeyboardEvent('keydown', {
      key: 'a',
      code: 'KeyA',
      ctrlKey: true,
      isComposing: true,
    });
    expect(m.feed(composing, false, anywhere)).toEqual({ kind: 'none' });
  });

  it('lists the keys that can follow, grouped by key', () => {
    const m = matcher({ lock: ['Leader L'], settings: ['Leader L X'] }, 'Ctrl+A');
    m.feed(ctrlA(), false, anywhere);
    const pending = m.pending;
    expect(pending).not.toBeNull();
    if (!pending) return;
    const next = nextKeys(pending);
    expect(next.find((n) => n.keys === 'L')).toEqual({ keys: 'L', action: 'lock', more: 1 });
    expect(next.find((n) => n.keys === '%')).toEqual({
      keys: '%',
      action: 'splitRight',
      more: 0,
    });
    // In the order of the actions: new tab first.
    expect(next[0]?.action).toBe('newTab');
  });

  it('ends a started sequence after the timeout, and publishes it for the hint', () => {
    vi.useFakeTimers();
    const shown: (PendingView | null)[] = [];
    const c = new SequenceController((p) => shown.push(p));
    c.configure(compile(buildKeymap(false, {}, false, 'Ctrl+A'), false, 'Ctrl+A'), 1500);
    expect(c.handle(ctrlA(), false, anywhere).kind).toBe('wait');
    expect(c.active).toBe(true);
    const view = shown.at(-1);
    expect(view?.pressed).toEqual(['Ctrl+A']);
    expect(view?.leaderText).toBe('Ctrl+A');
    expect(view?.timeout).toBe(1500);
    vi.advanceTimersByTime(1499);
    expect(c.active).toBe(true);
    vi.advanceTimersByTime(1);
    expect(c.active).toBe(false);
    expect(shown.at(-1)).toBeNull();
    // A key after the timeout is an ordinary one.
    expect(c.handle(percent(), false, anywhere)).toEqual({ kind: 'none' });
  });

  it('clears the hint when a sequence runs, is cancelled or is reconfigured', () => {
    vi.useFakeTimers();
    const shown: (PendingView | null)[] = [];
    const c = new SequenceController((p) => shown.push(p));
    const compiled = compile(buildKeymap(false, {}, false, 'Ctrl+A'), false, 'Ctrl+A');
    c.configure(compiled, 1000);
    c.handle(ctrlA(), false, anywhere);
    expect(ran(c.handle(percent(), false, anywhere))).toBe('splitRight');
    expect(shown.at(-1)).toBeNull();
    c.handle(ctrlA(), false, anywhere);
    c.cancel();
    expect(shown.at(-1)).toBeNull();
    c.handle(ctrlA(), false, anywhere);
    c.configure(compiled, 1000);
    expect(c.active).toBe(false);
    expect(shown.at(-1)).toBeNull();
    // No timer left behind.
    expect(vi.getTimerCount()).toBe(0);
    c.dispose();
  });

  it('restarts the timeout with every key of a sequence', () => {
    vi.useFakeTimers();
    const c = new SequenceController(() => undefined);
    c.configure(compile(buildKeymap(false, { lock: ['Alt+G Alt+O L'] }), false, ''), 1000);
    c.handle(key('g', 'KeyG', { altKey: true }), false, anywhere);
    vi.advanceTimersByTime(900);
    c.handle(key('o', 'KeyO', { altKey: true }), false, anywhere);
    vi.advanceTimersByTime(900);
    expect(c.active).toBe(true);
    expect(ran(c.handle(key('l', 'KeyL'), false, anywhere))).toBe('lock');
  });

  it('is idle with nothing to match', () => {
    const c = new SequenceController(() => undefined);
    c.configure(compile(buildKeymap(false), false, ''), 1500);
    expect(c.idle).toBe(true);
    c.configure(compile(buildKeymap(false), false, 'Ctrl+A'), 1500);
    expect(c.idle).toBe(false);
  });
});
