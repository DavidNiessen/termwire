// SPDX-License-Identifier: GPL-3.0-or-later
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ACK_BATCH, ACK_DELAY, OutputAcks, encodeFrame, parseFrame, rawBytes } from './outputFlow';

const text = (b: Uint8Array) => new TextDecoder().decode(b);

describe('output frames', () => {
  it('tell the terminal from its background blocks', () => {
    const t = parseFrame(rawBytes(encodeFrame(new TextEncoder().encode('hi')))!);
    expect(t?.kind).toBe('terminal');
    expect(text(t!.data)).toBe('hi');
    const j = parseFrame(rawBytes(encodeFrame(new TextEncoder().encode('out'), 'job-1'))!);
    expect(j).toMatchObject({ kind: 'job', id: 'job-1' });
    expect(text(j!.data)).toBe('out');
  });

  it('leave events and unknown messages alone', () => {
    expect(rawBytes({ type: 'closed' })).toBeNull();
    expect(parseFrame(new Uint8Array([]))).toBeNull();
    expect(parseFrame(new Uint8Array([9, 1, 2]))).toBeNull();
    // A job id longer than the message.
    expect(parseFrame(new Uint8Array([1, 5, 65]))).toBeNull();
  });
});

describe('acknowledgements', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('wait for the session id, then go in batches', () => {
    vi.useFakeTimers();
    const sent: [string, number][] = [];
    const acks = new OutputAcks((id, n) => sent.push([id, n]));
    acks.parsed(100);
    vi.advanceTimersByTime(ACK_DELAY);
    expect(sent).toEqual([]);
    acks.attach('s');
    expect(sent).toEqual([['s', 100]]);
    // A batch goes at once, a little after a while.
    acks.parsed(ACK_BATCH);
    expect(sent).toEqual([
      ['s', 100],
      ['s', ACK_BATCH],
    ]);
    acks.parsed(1);
    acks.parsed(2);
    expect(sent).toHaveLength(2);
    vi.advanceTimersByTime(ACK_DELAY);
    expect(sent.at(-1)).toEqual(['s', 3]);
  });

  it('stop once disposed', () => {
    vi.useFakeTimers();
    const send = vi.fn();
    const acks = new OutputAcks(send);
    acks.attach('s');
    acks.parsed(5);
    acks.dispose();
    vi.advanceTimersByTime(ACK_DELAY * 2);
    acks.parsed(ACK_BATCH);
    expect(send).not.toHaveBeenCalled();
  });
});
