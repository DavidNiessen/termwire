// SPDX-License-Identifier: GPL-3.0-or-later
import { afterEach, describe, expect, it } from 'vitest';

import type { Card } from './blockView/controller';
import { plainText } from './blockView/snapshot';
import {
  backgroundCommands,
  createJobScreen,
  createJobTracker,
  jobLabel,
  MIN_COLS,
  reuseLines,
  sends,
  withEndedJob,
  type JobInfo,
  type JobScreen,
} from './jobs';

const info = (id: string, command: string, more: Partial<JobInfo> = {}): JobInfo => ({
  id,
  command,
  cwd: '/src',
  startedAt: 1000,
  reattached: false,
  ...more,
});

/** A screen that only counts what is done with it. */
function fakeScreen(): JobScreen & { disposed: boolean } {
  const s = {
    disposed: false,
    write: () => undefined,
    resize: () => undefined,
    setScrollback: () => undefined,
    lines: () => [],
    rows: () => 0,
    subscribe: () => () => undefined,
    version: () => 0,
    settled: () => Promise.resolve(),
    dispose: () => {
      s.disposed = true;
    },
  };
  return s;
}

describe('background commands of a line', () => {
  it('finds each command of the line that ends in &', () => {
    expect(backgroundCommands('pnpm dev &')).toEqual(['pnpm dev']);
    expect(backgroundCommands('pnpm dev&')).toEqual(['pnpm dev']);
    expect(backgroundCommands('a & b &')).toEqual(['a', 'b']);
    expect(backgroundCommands('a & b')).toEqual(['a']);
    expect(backgroundCommands('make; sleep 5 &')).toEqual(['sleep 5']);
    expect(backgroundCommands('cd web && npm start &')).toEqual(['cd web && npm start']);
    expect(backgroundCommands('ls\ntail -f log &')).toEqual(['tail -f log']);
  });

  it('leaves out what only looks like one', () => {
    expect(backgroundCommands('ls')).toEqual([]);
    expect(backgroundCommands('a && b')).toEqual([]);
    expect(backgroundCommands('make 2>&1 | tee log')).toEqual([]);
    expect(backgroundCommands('make &> log')).toEqual([]);
    expect(backgroundCommands('make |& tee log')).toEqual([]);
    expect(backgroundCommands('echo \'a &\' "b &" c\\&')).toEqual([]);
    expect(backgroundCommands('(sleep 1 &); for i in 1 2; do x & done')).toEqual([]);
    expect(backgroundCommands('& ./build.ps1')).toEqual([]);
    // The group as a whole is sent: as typed.
    expect(backgroundCommands('(sleep 1; echo done) &')).toEqual(['(sleep 1; echo done)']);
    expect(backgroundCommands('{ a; b; } &')).toEqual(['{ a; b; }']);
    expect(backgroundCommands('for f in *.c; do cc $f & done &')).toEqual([
      'for f in *.c; do cc $f & done',
    ]);
    expect(backgroundCommands('if make; then ./run & fi')).toEqual([]);
    // Reserved words only where a command starts.
    expect(backgroundCommands('echo if & echo done &')).toEqual(['echo if', 'echo done']);
    expect(backgroundCommands('while true; do if x; then y & fi; done &')).toEqual([
      'while true; do if x; then y & fi; done',
    ]);
  });

  it('tells a block by what its line sends, spaces aside', () => {
    expect(sends({ id: 1, command: 'pnpm  dev &' }, 'pnpm dev')).toBe(true);
    expect(sends({ id: 1, command: 'a & b &' }, 'b')).toBe(true);
    expect(sends({ id: 1, command: 'pnpm dev' }, 'pnpm dev')).toBe(false);
    expect(sends({ id: 1, command: 'pnpm dev & x' }, 'x')).toBe(false);
  });

  it('shows the command without its &', () => {
    expect(jobLabel({ command: 'pnpm dev &' })).toBe('pnpm dev');
    expect(jobLabel({ command: 'pnpm dev' })).toBe('pnpm dev');
  });
});

describe('background blocks', () => {
  it('starts one with the newest block whose line sent it', () => {
    const t = createJobTracker(() => 5);
    const blocks = [
      { id: 7, command: 'ls' },
      { id: 6, command: 'pnpm dev &' },
      { id: 2, command: 'pnpm dev &' },
    ];
    const job = t.started(info('j1', 'pnpm dev', { startedAt: null }), fakeScreen(), blocks);
    expect(job).toMatchObject({ id: 'j1', command: 'pnpm dev', blockId: 6, startedAt: 5 });
    expect(t.running()).toEqual([job]);
  });

  it('gives each of a line’s commands that line’s block', () => {
    const t = createJobTracker();
    const blocks = [{ id: 3, command: 'a & b &' }];
    t.started(info('j1', 'a'), fakeScreen(), blocks);
    t.started(info('j2', 'b'), fakeScreen(), blocks);
    expect(t.running().map((j) => j.blockId)).toEqual([3, 3]);
  });

  it('takes the block once it is known: its line, else the next one to finish', () => {
    const t = createJobTracker();
    t.started(info('j1', 'pnpm dev'), fakeScreen(), [{ id: 1, command: 'ls' }]);
    t.started(info('j2', 'serve'), fakeScreen(), []);
    expect(t.running().map((j) => j.blockId)).toEqual([null, null]);
    // Its line started: that one.
    expect(t.blockStarted({ id: 2, command: 'pnpm dev &' })).toBe(true);
    expect(t.running().map((j) => j.blockId)).toEqual([2, null]);
    // Another block started: not one that sent it.
    expect(t.blockStarted({ id: 3, command: 'make' })).toBe(false);
    // A block finished (an alias, a line the core wrote otherwise): the one that ran.
    expect(t.blockFinished({ id: 2, command: 'pnpm dev &' })).toBe(true);
    expect(t.running().map((j) => j.blockId)).toEqual([2, 2]);
    // Known now: it stays.
    expect(t.blockFinished({ id: 4, command: 'serve &' })).toBe(false);
  });

  it('gives one that came back with its terminal no block', () => {
    const t = createJobTracker();
    const job = t.started(info('j1', 'pnpm dev', { reattached: true }), fakeScreen(), [
      { id: 1, command: 'pnpm dev &' },
    ]);
    expect(job.blockId).toBeNull();
    expect(t.blockFinished({ id: 2, command: 'ls' })).toBe(false);
  });

  it('marks one stopping, and ends it only when told', () => {
    const t = createJobTracker();
    t.started(info('j1', 'a'), fakeScreen(), []);
    t.started(info('j2', 'b'), fakeScreen(), []);
    expect(t.stopping('j1', 'interrupt')?.stopping).toBe('interrupt');
    expect(t.stopping('j1', 'kill')?.stopping).toBe('kill');
    expect(t.stopping('nope', 'kill')).toBeNull();
    expect(t.running().map((j) => [j.id, j.stopping])).toEqual([
      ['j1', 'kill'],
      ['j2', null],
    ]);
    expect(t.ended('j1')?.id).toBe('j1');
    expect(t.ended('j1')).toBeNull();
    expect(t.running().map((j) => j.id)).toEqual(['j2']);
    expect(t.endAll().map((j) => j.id)).toEqual(['j2']);
    expect(t.running()).toEqual([]);
  });

  it('takes an id sent again in place of the first', () => {
    const t = createJobTracker();
    const first = fakeScreen();
    t.started(info('j1', 'a'), first, []);
    const again = t.started(info('j1', 'a', { reattached: true }), fakeScreen(), []);
    expect(t.running()).toEqual([again]);
    expect(first.disposed).toBe(true);
  });

  it('adds what an ended one wrote as a background block, with its command and status', () => {
    const cards: Card[] = [];
    const output = [{ runs: [{ text: 'built', style: {} }] }];
    const job = { command: 'make', cwd: '/src', startedAt: 10 };
    expect(withEndedJob(cards, -1, job, [], 0, 20)).toBe(cards);
    const [card] = withEndedJob(cards, -1, job, output, 2, 20);
    expect(card).toMatchObject({
      key: -1,
      kind: 'background',
      command: 'make',
      exit: 2,
      startedAt: 10,
      finishedAt: 20,
      outputText: 'built',
    });
  });
});

describe('the screen of a background block', () => {
  let screen: JobScreen | null = null;
  afterEach(() => {
    screen?.dispose();
    screen = null;
  });
  const open = (cols = 80, rows = 24, scrollback = 1000) => {
    const s = createJobScreen({ cols, rows, scrollback, options: () => ({ brightBold: false }) });
    screen = s;
    return s;
  };
  const write = async (s: JobScreen, text: string) => {
    s.write(new TextEncoder().encode(text));
    await s.settled();
  };

  it('shows what was written as a terminal would, in its colours', async () => {
    const s = open();
    let calls = 0;
    s.subscribe(() => calls++);
    await write(s, '\x1b[32mready\x1b[0m on port 5173\r\n');
    // A progress bar drawn again in place.
    await write(s, 'building 10%\rbuilding 50%\rbuilding 100%\r\n');
    const lines = s.lines();
    expect(plainText(lines)).toBe('ready on port 5173\nbuilding 100%');
    expect(lines[0]?.runs[0]).toEqual({ text: 'ready', style: { fg: 2 } });
    expect(calls).toBeGreaterThan(0);
  });

  it('keeps as much as the scrollback setting says', async () => {
    const s = open(80, 10, 5);
    await write(s, Array.from({ length: 40 }, (_, i) => `line ${String(i)}`).join('\r\n'));
    const lines = s.lines();
    expect(lines).toHaveLength(15);
    expect(plainText(lines).split('\n').at(-1)).toBe('line 39');
  });

  it('gives the last rows only, from the start of a line', async () => {
    const s = open(40, 10, 100);
    await write(s, Array.from({ length: 30 }, (_, i) => `line ${String(i)}`).join('\r\n'));
    expect(s.rows()).toBe(30);
    expect(plainText(s.lines(3))).toBe('line 27\nline 28\nline 29');
    // A line the terminal wrapped is whole.
    await write(s, `\r\n${'y'.repeat(50)}`);
    expect(plainText(s.lines(1))).toBe('y'.repeat(50));
  });

  it('is at least as large as the hidden terminal', async () => {
    const s = open(10, 2);
    await write(s, 'x'.repeat(MIN_COLS));
    expect(s.lines()).toHaveLength(1);
    s.resize(MIN_COLS + 10, 20);
    await write(s, '\r\n');
    expect(plainText(s.lines())).toBe('x'.repeat(MIN_COLS));
  });
});

describe('lines taken again', () => {
  const line = (text: string, fg?: number) => ({ runs: [{ text, style: fg ? { fg } : {} }] });

  it('keep the objects of lines that did not change, each once', () => {
    const prev = [line('a'), line(''), line(''), line('b', 1)];
    const next = [line(''), line(''), line('b', 1), line('c'), line('')];
    const out = reuseLines(prev, next);
    expect(out[0]).toBe(prev[1]);
    expect(out[1]).toBe(prev[2]);
    expect(out[2]).toBe(prev[3]);
    expect(out[3]).toBe(next[3]);
    // Both blank lines of before are taken: this one is new.
    expect(out[4]).toBe(next[4]);
    // Same text, other colour: not the same line.
    expect(reuseLines([line('b', 2)], [line('b', 1)])[0]?.runs[0]?.style).toEqual({ fg: 1 });
  });
});
