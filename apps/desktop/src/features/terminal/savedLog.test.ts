// SPDX-License-Identifier: GPL-3.0-or-later
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { Card } from './blockView/controller';
import {
  flushLogs,
  LogSaver,
  logDoc,
  logOf,
  onFlushLogs,
  restoredCards,
  SAVE_IDLE_MS,
  SAVE_MAX_WAIT_MS,
  savedAt,
  type SavedLog,
} from './savedLog';

const line = (text: string) => ({ runs: [{ text, style: {} }] });
const card = (key: number, command: string, output: string[]): Card => ({
  key,
  blockId: key,
  kind: 'command',
  command,
  cwd: '/src',
  exit: 0,
  startedAt: 1,
  finishedAt: 2,
  prompt: [line(`$ ${command}`)],
  output: output.map(line),
  outputText: output.join('\n'),
});

describe('saved logs', () => {
  it('names a vault document the backend accepts', () => {
    expect(logDoc('0190c4f2-1234-7abc-8def-0123456789ab')).toMatch(/^[A-Za-z0-9_-]{1,64}$/);
  });

  it('keeps the newest lines, without images', () => {
    const img = { ...line('pic'), images: [{ src: 'data:', col: 0, cols: 2, rows: 2 }] };
    const cards = [card(1, 'old', ['a', 'b', 'c']), { ...card(2, 'new', ['d']), output: [img] }];
    const log = logOf(cards, 99, 3);
    expect(log.savedAt).toBe(99);
    expect(log.cards.map((c) => c.command)).toEqual(['new']);
    expect(log.cards[0]?.output[0]?.images).toBeUndefined();
    // One card longer than the limit is still kept.
    expect(logOf([card(1, 'big', ['a', 'b', 'c', 'd'])], 0, 2).cards).toHaveLength(1);
  });

  it('restores the cards with keys of their own, and nothing from a document it does not know', () => {
    const saved = JSON.parse(JSON.stringify(logOf([card(1, 'ls', ['a']), card(2, 'pwd', [])], 7)));
    const cards = restoredCards(saved, -10);
    expect(cards?.map((c) => [c.key, c.blockId, c.command])).toEqual([
      [-10, null, 'ls'],
      [-11, null, 'pwd'],
    ]);
    expect(savedAt(saved)).toBe(7);
    expect(restoredCards(null)).toBeNull();
    expect(restoredCards({ version: 2, cards: [] })).toBeNull();
    expect(restoredCards({ version: 1, cards: [{ kind: 'command', prompt: 'x' }] })).toEqual([]);
  });
});

describe('saving the output', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  const setup = (fail = false) => {
    vi.useFakeTimers();
    let cards: Card[] = [];
    const writes: SavedLog[] = [];
    const saver = new LogSaver(
      () => cards,
      (log) => {
        writes.push(log);
        return fail ? Promise.reject(new Error('locked')) : Promise.resolve();
      },
      3,
    );
    return {
      saver,
      writes,
      set: (next: Card[]) => {
        cards = next;
        saver.changed();
      },
    };
  };

  it('saves once the cards stopped changing', () => {
    const { saver, writes, set } = setup();
    set([card(1, 'ls', ['a'])]);
    vi.advanceTimersByTime(SAVE_IDLE_MS - 1);
    set([card(1, 'ls', ['a']), card(2, 'pwd', [])]);
    vi.advanceTimersByTime(SAVE_IDLE_MS - 1);
    expect(writes).toHaveLength(0);
    vi.advanceTimersByTime(1);
    expect(writes.map((w) => w.cards.map((c) => c.command))).toEqual([['ls', 'pwd']]);
    saver.dispose();
  });

  it('saves at least every so often while they keep changing', () => {
    const { saver, writes, set } = setup();
    for (let t = 0; t < SAVE_MAX_WAIT_MS; t += 1000) {
      set([card(t, 'ls', [])]);
      vi.advanceTimersByTime(1000);
    }
    expect(writes).toHaveLength(1);
    saver.dispose();
  });

  it('does not save the same cards twice', async () => {
    const { saver, writes, set } = setup();
    const a = card(1, 'old', ['a', 'b']);
    const b = card(2, 'new', ['c']);
    set([a, b]);
    await vi.advanceTimersByTimeAsync(SAVE_IDLE_MS);
    // Changed, but not what is kept (the newest 3 lines).
    set([card(0, 'gone', ['x']), a, b]);
    await vi.advanceTimersByTimeAsync(SAVE_IDLE_MS);
    expect(writes).toHaveLength(1);
    set([a, { ...b }]);
    await vi.advanceTimersByTimeAsync(SAVE_IDLE_MS);
    expect(writes).toHaveLength(2);
    saver.dispose();
  });

  it('saves the first time also without cards', () => {
    const { saver, writes } = setup();
    saver.changed();
    vi.advanceTimersByTime(SAVE_IDLE_MS);
    expect(writes).toEqual([{ version: 1, savedAt: expect.any(Number), cards: [] }]);
    saver.dispose();
  });

  it('saves again after a failed save', async () => {
    const { saver, writes, set } = setup(true);
    const a = [card(1, 'ls', [])];
    set(a);
    await saver.flush();
    saver.changed();
    await saver.flush();
    expect(writes).toHaveLength(2);
  });

  it('saves a pending change at once when flushed, and drops it when disposed', async () => {
    const { saver, writes, set } = setup();
    await saver.flush();
    expect(writes).toHaveLength(0);
    const off = onFlushLogs(() => saver.flush());
    set([card(1, 'ls', [])]);
    await flushLogs();
    expect(writes).toHaveLength(1);
    off();
    set([card(2, 'pwd', [])]);
    await flushLogs();
    saver.dispose();
    vi.advanceTimersByTime(SAVE_MAX_WAIT_MS);
    expect(writes).toHaveLength(1);
  });

  it('writes a flush made during a save after it, never both at once', async () => {
    vi.useFakeTimers();
    let cards: Card[] = [card(1, 'ls', [])];
    const started: string[] = [];
    const finish: (() => void)[] = [];
    const saver = new LogSaver(
      () => cards,
      (log) => {
        started.push(log.cards.map((c) => c.command).join());
        return new Promise<void>((resolve) => finish.push(resolve));
      },
      3,
    );
    saver.changed();
    vi.advanceTimersByTime(SAVE_IDLE_MS);
    expect(started).toEqual(['ls']);
    cards = [card(2, 'pwd', [])];
    saver.changed();
    const flushed = saver.flush();
    await vi.advanceTimersByTimeAsync(0);
    // Waits for the first write.
    expect(started).toEqual(['ls']);
    finish[0]?.();
    await vi.advanceTimersByTimeAsync(0);
    expect(started).toEqual(['ls', 'pwd']);
    const done = vi.fn();
    void flushed.then(done);
    await vi.advanceTimersByTimeAsync(0);
    expect(done).not.toHaveBeenCalled();
    finish[1]?.();
    await vi.advanceTimersByTimeAsync(0);
    expect(done).toHaveBeenCalled();
    // Nothing under way any more: the next save starts at once.
    cards = [card(3, 'id', [])];
    saver.changed();
    vi.advanceTimersByTime(SAVE_IDLE_MS);
    expect(started).toEqual(['ls', 'pwd', 'id']);
    saver.dispose();
  });

  it('does not wait long for a save that does not finish', async () => {
    vi.useFakeTimers();
    const off = onFlushLogs(() => new Promise<void>(() => undefined));
    const done = vi.fn();
    void flushLogs(100).then(done);
    await vi.advanceTimersByTimeAsync(100);
    expect(done).toHaveBeenCalled();
    off();
  });
});
