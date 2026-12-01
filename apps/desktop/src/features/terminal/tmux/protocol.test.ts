// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, it } from 'vitest';

import {
  ControlSplitter,
  decodeOutput,
  lineText,
  parseLayout,
  parseLine,
  quote,
  sendKeysCommands,
  type SplitPart,
} from './protocol';

const enc = (s: string) => new TextEncoder().encode(s);
const show = (parts: SplitPart[]) =>
  parts.map((p) =>
    p.kind === 'terminal'
      ? `T:${lineText(p.data)}`
      : p.kind === 'line'
        ? `L:${lineText(p.line)}`
        : p.kind,
  );

describe('control mode splitter', () => {
  it('splits terminal output from control lines, across chunks', () => {
    const s = new ControlSplitter();
    expect(show(s.feed(enc('$ tmux -CC\r\n\x1bP10')))).toEqual(['T:$ tmux -CC\r\n']);
    expect(show(s.feed(enc('00p%begin 1 2 1\r\n%end 1 2 1\r\n%outp')))).toEqual([
      'enter',
      'L:%begin 1 2 1',
      'L:%end 1 2 1',
    ]);
    expect(s.active).toBe(true);
    expect(show(s.feed(enc('ut %1 hi\\015\\012\n%exit\n\x1b')))).toEqual([
      'L:%output %1 hi\\015\\012',
      'L:%exit',
    ]);
    expect(show(s.feed(enc('\\[exited]\r\n$ ')))).toEqual(['exit', 'T:[exited]\r\n$ ']);
    expect(s.active).toBe(false);
  });

  it('passes through output without control mode untouched', () => {
    const s = new ControlSplitter();
    expect(show(s.feed(enc('plain \x1bP+q\x1b\\ text')))).toEqual(['T:plain \x1bP+q\x1b\\ text']);
  });
});

describe('control lines', () => {
  it('decodes %output data with octal escapes as bytes', () => {
    const n = parseLine(enc('%output %3 a\\033[31mb\\134 ü'));
    expect(n.kind).toBe('output');
    if (n.kind !== 'output') return;
    expect(n.pane).toBe('%3');
    expect(lineText(n.data)).toBe('a\x1b[31mb\\ ü');
    expect([...decodeOutput(enc('\\101\\9'))]).toEqual([65, 92, 57]);
  });

  it('reads notifications', () => {
    expect(parseLine(enc('%begin 1363006971 2 1'))).toEqual({ kind: 'begin', flags: 1 });
    expect(parseLine(enc('%error 1 2 1'))).toEqual({ kind: 'end', error: true });
    expect(parseLine(enc('%window-renamed @2 my logs'))).toEqual({
      kind: 'windowRenamed',
      window: '@2',
      name: 'my logs',
    });
    expect(parseLine(enc('%layout-change @1 b25d,80x24,0,0,1 b25d,80x24,0,0,1 *'))).toEqual({
      kind: 'layoutChange',
      window: '@1',
      layout: 'b25d,80x24,0,0,1',
    });
    expect(parseLine(enc('%session-window-changed $1 @3'))).toEqual({
      kind: 'sessionWindowChanged',
      window: '@3',
    });
    expect(parseLine(enc('%exit detached'))).toEqual({ kind: 'exit', reason: 'detached' });
    expect(parseLine(enc('@1\tbash')).kind).toBe('other');
  });
});

describe('layouts', () => {
  it('reads single panes and nested splits', () => {
    expect(parseLayout('b25d,80x24,0,0,1')).toEqual([
      { pane: '%1', x: 0, y: 0, width: 80, height: 24 },
    ]);
    expect(
      parseLayout('5e5a,80x24,0,0{40x24,0,0,1,39x24,41,0[39x12,41,0,2,39x11,41,13,3]}'),
    ).toEqual([
      { pane: '%1', x: 0, y: 0, width: 40, height: 24 },
      { pane: '%2', x: 41, y: 0, width: 39, height: 12 },
      { pane: '%3', x: 41, y: 13, width: 39, height: 11 },
    ]);
    expect(parseLayout('')).toEqual([]);
  });
});

describe('commands', () => {
  it('quotes arguments and types keys as hex', () => {
    expect(quote("it's")).toBe("'it'\\''s'");
    expect(sendKeysCommands('%1', 'ls\r')).toEqual(['send-keys -t %1 -H 6c 73 0d']);
    expect(sendKeysCommands('%2', 'ü')).toEqual(['send-keys -t %2 -H c3 bc']);
    expect(sendKeysCommands('%1', 'x'.repeat(1500)).length).toBe(2);
  });
});
