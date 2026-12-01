// SPDX-License-Identifier: GPL-3.0-or-later
import { afterEach, describe, expect, it, vi } from 'vitest';

import { TmuxClient } from './client';

const enc = (s: string) => new TextEncoder().encode(s);
const dec = (b: Uint8Array) => new TextDecoder().decode(b);

afterEach(() => {
  vi.useRealTimers();
});

function setup() {
  const sent: string[] = [];
  const c = new TmuxClient((t) => sent.push(t));
  const lines = (...ls: string[]) => {
    for (const l of ls) c.handleLine(enc(l));
  };
  return { c, sent, lines };
}

describe('tmux client', () => {
  it('waits for the reply to its own start, then sizes and lists windows', () => {
    const { c, sent, lines } = setup();
    c.resize(100, 30);
    expect(sent).toEqual([]);
    lines('%begin 1 1 0', '%end 1 1 0');
    expect(sent).toEqual([
      'refresh-client -C 100x30\n',
      "list-windows -F '#{window_id}\t#{window_active}\t#{pane_id}\t#{window_layout}\t#{window_name}'\n",
    ]);
    lines('%begin 2 2 1', '%end 2 2 1');
    lines(
      '%begin 3 3 1',
      '@1\t0\t%1\tb25d,100x30,0,0,1\tbash',
      '@2\t1\t%3\t5e5a,100x30,0,0{50x30,0,0,2,49x30,51,0,3}\tlogs',
      '%end 3 3 1',
    );
    expect(c.state.active).toBe('@2');
    expect(c.state.windows.map((w) => [w.id, w.name, w.panes.length, w.activePane])).toEqual([
      ['@1', 'bash', 1, '%1'],
      ['@2', 'logs', 2, '%3'],
    ]);
  });

  it('follows layout changes, renames, closes and the active window', () => {
    const { c, lines } = setup();
    lines('%begin 1 1 0', '%end 1 1 0');
    lines('%begin 2 2 1', '@1\t1\t%1\taaaa,80x24,0,0,1\tbash', '%end 2 2 1');
    const changes = vi.fn();
    c.subscribe(changes);
    lines('%layout-change @1 bbbb,80x24,0,0{40x24,0,0,1,39x24,41,0,2} bbbb,80x24,0,0 *');
    expect(c.state.windows[0]?.panes.map((p) => p.pane)).toEqual(['%1', '%2']);
    lines('%window-renamed @1 vim');
    expect(c.state.windows[0]?.name).toBe('vim');
    lines('%window-pane-changed @1 %2');
    expect(c.state.windows[0]?.activePane).toBe('%2');
    lines('%window-close @1');
    expect(c.state.windows).toEqual([]);
    expect(changes).toHaveBeenCalledTimes(4);
  });

  it('loads a pane history, then writes only later output', () => {
    const { c, sent, lines } = setup();
    lines('%begin 1 1 0', '%end 1 1 0', '%begin 2 2 1', '%end 2 2 1');
    const got: string[] = [];
    c.attachPane('%1', (d) => got.push(dec(d)));
    expect(sent.slice(-2)).toEqual([
      'capture-pane -p -e -t %1 -S -2000\n',
      "display-message -p -t %1 '#{cursor_x} #{cursor_y}'\n",
    ]);
    // Output that the capture already contains is dropped.
    lines('%output %1 early');
    lines('%begin 3 3 1', 'line 1', '$ ', '', '', '%end 3 3 1');
    lines('%begin 4 4 1', '2 1', '%end 4 4 1');
    lines('%output %1 x\\015\\012');
    expect(got).toEqual(['line 1\r\n$ ', '\x1b[2;3H', 'x\r\n']);
  });

  it('starts anyway when tmux never replies to its own start', () => {
    vi.useFakeTimers();
    const { sent } = setup();
    vi.advanceTimersByTime(2500);
    expect(sent.length).toBe(1);
  });

  it('types keys as hex and runs window and pane commands', () => {
    const { c, sent } = setup();
    c.sendKeys('%1', 'ls\r');
    c.split('%1', 'right');
    c.newWindow();
    c.detach();
    expect(sent).toEqual([
      'send-keys -t %1 -H 6c 73 0d\n',
      'split-window -h -t %1\n',
      'new-window\n',
      'detach-client\n',
    ]);
  });
});
