// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, it } from 'vitest';

import { KeyOrder } from './keyOrder';

describe('keys read against the output that came before them', () => {
  it('runs at once when the terminal parsed all the output', () => {
    const order = new KeyOrder();
    order.output()();
    const sent: string[] = [];
    order.afterOutput(() => sent.push('shift-enter'));
    expect(sent).toEqual(['shift-enter']);
    expect(order.waiting()).toBe(false);
  });

  it('waits for the output that arrived before it, not for what comes after', () => {
    const order = new KeyOrder();
    const first = order.output();
    const second = order.output();
    expect(order.behind()).toBe(true);
    const sent: string[] = [];
    order.afterOutput(() => sent.push('shift-enter'));
    const later = order.output();
    first();
    expect(sent).toEqual([]);
    second();
    expect(sent).toEqual(['shift-enter']);
    // Still behind on what came after the key.
    expect(order.behind()).toBe(true);
    later();
    expect(order.behind()).toBe(false);
  });

  it('keeps keys typed meanwhile after it, and what it sends before them', () => {
    const order = new KeyOrder();
    const parsed = order.output();
    const sent: string[] = [];
    order.inOrder(() => sent.push('echo one'));
    order.afterOutput(() => {
      // What it sends goes at once (it is typed in its place)…
      order.inOrder(() => sent.push('newline'));
    });
    // …and the keys after it wait for it.
    order.inOrder(() => sent.push('echo two'));
    expect(sent).toEqual(['echo one']);
    expect(order.waiting()).toBe(true);
    parsed();
    expect(sent).toEqual(['echo one', 'newline', 'echo two']);
    expect(order.waiting()).toBe(false);
    order.inOrder(() => sent.push('!'));
    expect(sent.at(-1)).toBe('!');
  });

  it('runs a second key after the first, each after its own output', () => {
    const order = new KeyOrder();
    const a = order.output();
    const sent: string[] = [];
    order.afterOutput(() => sent.push('first'));
    const b = order.output();
    order.afterOutput(() => sent.push('second'));
    // Parsed out of turn (never in practice): the first still goes first.
    b();
    expect(sent).toEqual(['first', 'second']);
    a();
    expect(sent).toEqual(['first', 'second']);
  });

  it('lets what waits go when the output will not be parsed', () => {
    const order = new KeyOrder();
    order.output();
    const sent: string[] = [];
    order.afterOutput(() => sent.push('shift-enter'));
    order.inOrder(() => sent.push('x'));
    order.release();
    expect(sent).toEqual(['shift-enter', 'x']);
    expect(order.behind()).toBe(false);
  });

  it('counts output parsed once however often it is reported', () => {
    const order = new KeyOrder();
    const a = order.output();
    order.output();
    a();
    a();
    expect(order.behind()).toBe(true);
  });
});
