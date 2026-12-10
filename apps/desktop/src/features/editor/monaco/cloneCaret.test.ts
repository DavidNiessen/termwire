// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, it } from 'vitest';

import { doublePressTracker, type CaretModifier } from './cloneCaret';

function press(
  type: 'keydown' | 'keyup',
  key: string,
  mods: Partial<Pick<KeyboardEvent, 'ctrlKey' | 'altKey' | 'shiftKey' | 'metaKey'>> = {},
) {
  return new KeyboardEvent(type, { key, ...mods });
}

/** A tracker on a clock the test moves. */
function setup(modifier: CaretModifier) {
  let time = 0;
  const tracker = doublePressTracker(() => time);
  const held = modifier === 'Alt' ? { altKey: true } : { ctrlKey: true };
  return {
    wait: (ms: number) => (time += ms),
    down: () => tracker.keydown(press('keydown', modifier, held), modifier),
    up: () => tracker.keyup(press('keyup', modifier), modifier),
    arrow: (key: 'ArrowUp' | 'ArrowDown', mods = held) =>
      tracker.keydown(press('keydown', key, mods), modifier),
    other: (key: string) => tracker.keydown(press('keydown', key, held), modifier),
  };
}

describe('clone caret (double press)', () => {
  it('clones the caret after the modifier is pressed twice and held', () => {
    const t = setup('Alt');
    t.down();
    t.up();
    t.wait(150);
    t.down();
    expect(t.arrow('ArrowUp')).toBe('up');
    // More arrows while it is held add more carets.
    expect(t.arrow('ArrowDown')).toBe('down');
    t.up();
    // A single press afterwards is a plain ⌥↑ again.
    t.down();
    expect(t.arrow('ArrowUp')).toBeNull();
  });

  it('leaves a single press and a slow second press alone', () => {
    const t = setup('Control');
    t.down();
    expect(t.arrow('ArrowUp')).toBeNull();
    t.up();
    t.wait(1000);
    t.down();
    expect(t.arrow('ArrowUp')).toBeNull();
  });

  it('needs the first press on its own and no other modifier', () => {
    const t = setup('Alt');
    t.down();
    t.other('x');
    t.up();
    t.down();
    expect(t.arrow('ArrowUp')).toBeNull();
    t.up();
    t.down();
    t.up();
    t.down();
    expect(t.arrow('ArrowUp', { altKey: true, shiftKey: true } as never)).toBeNull();
  });
});
