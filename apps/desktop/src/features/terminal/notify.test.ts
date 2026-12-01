// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, it } from 'vitest';

import { parseOsc777, parseOsc9, rateLimiter } from './notify';

describe('program notifications', () => {
  it('reads OSC 9 messages and leaves ConEmu commands alone', () => {
    expect(parseOsc9('Build done')).toEqual({ title: null, body: 'Build done' });
    expect(parseOsc9('9;C:\\Users\\me')).toBeNull();
    expect(parseOsc9('4;1;50')).toBeNull();
    expect(parseOsc9('')).toBeNull();
    expect(parseOsc9('  ')).toBeNull();
  });

  it('reads OSC 777 notify with a title and a body', () => {
    expect(parseOsc777('notify;make;all targets built')).toEqual({
      title: 'make',
      body: 'all targets built',
    });
    expect(parseOsc777('notify;only a title')).toEqual({ title: null, body: 'only a title' });
    expect(parseOsc777('notify;a;b;c')).toEqual({ title: 'a', body: 'b;c' });
    expect(parseOsc777('precmd')).toBeNull();
  });

  it('drops control characters and shortens long text', () => {
    expect(parseOsc9('a\x1b[31mb\x07c')?.body).toBe('a[31mbc');
    expect(parseOsc9('x'.repeat(500))?.body.length).toBe(240);
  });

  it('limits a burst', () => {
    const allow = rateLimiter(2, 1000);
    expect(allow(0)).toBe(true);
    expect(allow(10)).toBe(true);
    expect(allow(20)).toBe(false);
    expect(allow(1500)).toBe(true);
  });
});
