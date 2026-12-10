// SPDX-License-Identifier: GPL-3.0-or-later
import { Terminal } from '@xterm/xterm';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  asksAfterPrompt,
  asksTerminal,
  changesKeys,
  KeyOrder,
  QUESTION_MS,
  watchAnswers,
} from './keyOrder';

const OSC = (body: string) => `\x1b]${body}\x07`;
/** The prompt after a command, as the integration marks it. */
const PROMPT = `${OSC('133;D;0')}${OSC('133;A')}user@host:~$ ${OSC('133;B')}`;
const enc = new TextEncoder();

describe('keys read against the output that came before them', () => {
  it('runs at once when the terminal parsed all the output', () => {
    const order = new KeyOrder();
    order.output(PROMPT)();
    const sent: string[] = [];
    order.afterOutput(() => sent.push('ctrl-r'));
    expect(sent).toEqual(['ctrl-r']);
    expect(order.waiting()).toBe(false);
  });

  it('waits for the prompt that came before it, not for what comes after', () => {
    const order = new KeyOrder();
    const output = order.output('one\r\n');
    const prompt = order.output(PROMPT);
    expect(order.pending()).toBe(true);
    const sent: string[] = [];
    order.afterOutput(() => sent.push('ctrl-r'));
    const later = order.output(`${OSC('133;C')}two\r\n`);
    output();
    expect(sent).toEqual([]);
    prompt();
    expect(sent).toEqual(['ctrl-r']);
    // Still pending: what came after the key changes what the next one means.
    expect(order.pending()).toBe(true);
    later();
    expect(order.pending()).toBe(false);
  });

  it('holds nothing up for output that does not change what keys mean', () => {
    const order = new KeyOrder();
    // A command printing a lot (with colours): Ctrl+C goes at once.
    order.output('\x1b[31mred\x1b[0m\r\n'.repeat(100));
    order.output(enc.encode('more\r\n'));
    expect(order.pending()).toBe(false);
    const sent: string[] = [];
    order.afterOutput(() => sent.push('ctrl-c'));
    expect(sent).toEqual(['ctrl-c']);
  });

  it('keeps keys typed meanwhile after it, and what it sends before them', () => {
    const order = new KeyOrder();
    const parsed = order.output(PROMPT);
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
    const a = order.output(PROMPT);
    const sent: string[] = [];
    order.afterOutput(() => sent.push('first'));
    const b = order.output(PROMPT);
    order.afterOutput(() => sent.push('second'));
    // Parsed out of turn (never in practice): the first still goes first.
    b();
    expect(sent).toEqual(['first', 'second']);
    a();
    expect(sent).toEqual(['first', 'second']);
  });

  it('drops what waits when the terminal goes', () => {
    const order = new KeyOrder();
    const parsed = order.output(PROMPT);
    const sent: string[] = [];
    order.afterOutput(() => sent.push('shift-enter'));
    order.inOrder(() => sent.push('x'));
    order.dispose();
    parsed();
    expect(sent).toEqual([]);
    expect(order.waiting()).toBe(false);
  });

  it('counts output parsed once however often it is reported', () => {
    const order = new KeyOrder();
    const a = order.output(PROMPT);
    order.output(PROMPT);
    a();
    a();
    expect(order.pending()).toBe(true);
  });
});

describe('output that changes what keys mean', () => {
  const found = (data: string | Uint8Array, carry = '') => changesKeys(data, carry).found;

  it('is a mark of the shell integration or a full-screen program starting or ending', () => {
    expect(found(OSC('133;A'))).toBe(true);
    expect(found(OSC('633;P;Newline=key'))).toBe(true);
    expect(found('\x1b[?1049h')).toBe(true);
    expect(found('\x1b[?1047l')).toBe(true);
    expect(found('\x1b[?47h')).toBe(true);
    expect(found(enc.encode(PROMPT))).toBe(true);
    // Not other escapes (colours, a title, the cursor shown).
    expect(found('\x1b[1;32mok\x1b[0m')).toBe(false);
    expect(found(OSC('0;title'))).toBe(false);
    expect(found(OSC('7;file://host/home'))).toBe(false);
    expect(found('\x1b[?25h')).toBe(false);
  });

  it('is found when it is split between two pieces, and counted once', () => {
    const first = changesKeys('text\x1b]13', '');
    expect(first.found).toBe(false);
    expect(changesKeys('3;B\x07', first.carry).found).toBe(true);
    const bytes = changesKeys(enc.encode('\x1b[?104'), '');
    expect(changesKeys(enc.encode('9h'), bytes.carry).found).toBe(true);
    // A mark the piece before had whole is not this piece's.
    const whole = changesKeys(`x${OSC('133;B')}`, '');
    expect(whole.found).toBe(true);
    expect(changesKeys('plain', whole.carry).found).toBe(false);
  });
});

describe('bytes for the session against the terminal’s answers', () => {
  /** A command sent to PowerShell, as the keys its integration binds. */
  const KEYS = '\x1b[21;8~\x1b[15;7~\x1b[24;8~';

  it('go at once when nothing asked the terminal', () => {
    const order = new KeyOrder();
    order.output(PROMPT);
    const sent: string[] = [];
    order.toSession(KEYS, () => sent.push(KEYS));
    expect(sent).toEqual([KEYS]);
  });

  it('wait with an escape sequence until the terminal parsed the question before them', () => {
    const order = new KeyOrder();
    const before = order.output('\x1b[6n');
    const after = order.output('more');
    const sent: string[] = [];
    order.toSession(KEYS, () => sent.push('keys'));
    // Typed after them: after them.
    order.toSession('x', () => sent.push('x'));
    expect(sent).toEqual([]);
    expect(order.holding()).toBe(true);
    // The terminal answers as it parses the question (the answer goes straight to the
    // session); then they go, not waiting for what came after the question.
    before();
    expect(sent).toEqual(['keys', 'x']);
    expect(order.holding()).toBe(false);
    after();
    expect(sent).toEqual(['keys', 'x']);
  });

  it('go at once without an escape sequence: Ctrl+C is not held up', () => {
    const order = new KeyOrder();
    order.output('\x1b[6n');
    const sent: string[] = [];
    order.toSession('\x03', () => sent.push('ctrl-c'));
    expect(sent).toEqual(['ctrl-c']);
  });

  it('are dropped with the terminal', () => {
    const order = new KeyOrder();
    const parsed = order.output('\x1b[6n');
    const sent: string[] = [];
    order.toSession(KEYS, () => sent.push('keys'));
    order.dispose();
    parsed();
    expect(sent).toEqual([]);
  });
});

describe('bytes for the session against the question a shell asks after its prompt', () => {
  /** A command sent to PowerShell, as the keys its integration binds. */
  const KEYS = '\x1b[21;8~\x1b[15;7~\x1b[24;8~';
  /** PowerShell's prompt, as its integration marks it. */
  const PS_PROMPT = `${OSC('633;D;0')}${OSC('633;A')}PS /home/you> ${OSC('633;B')}`;
  const asking = () => {
    const order = new KeyOrder();
    order.questionAfterPrompt = () => true;
    return order;
  };
  afterEach(() => {
    vi.useRealTimers();
  });

  it('wait with an escape sequence for the question, then for its answer', () => {
    const order = asking();
    order.output(PS_PROMPT)();
    const sent: string[] = [];
    order.toSession(KEYS, () => sent.push('keys'));
    // Without one: after what waits.
    order.toSession('x', () => sent.push('x'));
    expect(sent).toEqual([]);
    // The prompt's own reports come first, then the question as PSReadLine starts reading.
    order.output(OSC('633;P;User=you'))();
    expect(sent).toEqual([]);
    const question = order.output('\x1b[6n');
    expect(sent).toEqual([]);
    // Answered as the terminal parses it.
    question();
    expect(sent).toEqual(['keys', 'x']);
  });

  it('go at once without an escape sequence', () => {
    const order = asking();
    order.output(PS_PROMPT)();
    const sent: string[] = [];
    order.toSession('\x03', () => sent.push('ctrl-c'));
    expect(sent).toEqual(['ctrl-c']);
  });

  it('go once the question is answered when it came with the prompt', () => {
    const order = asking();
    const parsed = order.output(`${PS_PROMPT}\x1b[6n`);
    const sent: string[] = [];
    order.toSession(KEYS, () => sent.push('keys'));
    expect(sent).toEqual([]);
    parsed();
    expect(sent).toEqual(['keys']);
  });

  it('wait for the question after a prompt that came after the last one', () => {
    const order = asking();
    // A question, then (in the same piece) the next prompt: its question is still to come.
    order.output(`\x1b[6n${PS_PROMPT}`)();
    const sent: string[] = [];
    order.toSession(KEYS, () => sent.push('keys'));
    expect(sent).toEqual([]);
    order.output('\x1b[6n')();
    expect(sent).toEqual(['keys']);
  });

  it('go at once after the prompt of a shell that asks nothing', () => {
    const order = new KeyOrder();
    order.output(PS_PROMPT)();
    const sent: string[] = [];
    order.toSession(KEYS, () => sent.push('keys'));
    expect(sent).toEqual(['keys']);
  });

  it('go at once once the question was answered, until the next prompt', () => {
    const order = asking();
    order.output(PS_PROMPT)();
    order.output('\x1b[6n')();
    const sent: string[] = [];
    order.toSession(KEYS, () => sent.push('keys'));
    expect(sent).toEqual(['keys']);
    order.output(PS_PROMPT)();
    order.toSession(KEYS, () => sent.push('again'));
    expect(sent).toEqual(['keys']);
  });

  it('go when no question came in time after the prompt', () => {
    vi.useFakeTimers();
    const order = asking();
    order.output(PS_PROMPT)();
    const sent: string[] = [];
    order.toSession(KEYS, () => sent.push('keys'));
    vi.advanceTimersByTime(QUESTION_MS - 1);
    expect(sent).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(sent).toEqual(['keys']);
    // Later on, nothing is waited for any more.
    order.toSession(KEYS, () => sent.push('later'));
    expect(sent).toEqual(['keys', 'later']);
  });

  it('wait for the question after a prompt that came while waiting for one', () => {
    vi.useFakeTimers();
    const order = asking();
    order.output(PS_PROMPT)();
    const sent: string[] = [];
    order.toSession(KEYS, () => sent.push('keys'));
    vi.advanceTimersByTime(QUESTION_MS - 100);
    order.output(PS_PROMPT)();
    vi.advanceTimersByTime(100);
    expect(sent).toEqual([]);
    vi.advanceTimersByTime(QUESTION_MS);
    expect(sent).toEqual(['keys']);
  });

  it('are dropped with the terminal', () => {
    vi.useFakeTimers();
    const order = asking();
    order.output(PS_PROMPT)();
    const sent: string[] = [];
    order.toSession(KEYS, () => sent.push('keys'));
    order.dispose();
    vi.advanceTimersByTime(QUESTION_MS);
    expect(sent).toEqual([]);
  });
});

describe('a question and the end of a prompt in output', () => {
  it('tells which came last', () => {
    const PROMPT_END = OSC('633;B');
    const r = asksAfterPrompt(`\x1b[6n${PROMPT_END}`, '');
    expect(r.prompted).toBeGreaterThan(r.asked);
    const s = asksAfterPrompt(`${PROMPT_END}\x1b[6n`, '');
    expect(s.asked).toBeGreaterThan(s.prompted);
    expect(asksAfterPrompt('plain', '')).toMatchObject({ asked: -1, prompted: -1 });
    // Also ended with ST, and from bash, zsh and fish (133).
    expect(asksAfterPrompt('\x1b]133;B\x1b\\', '').prompted).toBeGreaterThan(-1);
  });

  it('finds the end of a prompt split between two pieces, once', () => {
    const first = asksAfterPrompt('PS /> \x1b]633;', '');
    expect(first.prompted).toBe(-1);
    const second = asksAfterPrompt('B\x07', first.carry);
    expect(second.prompted).toBeGreaterThan(-1);
    expect(asksAfterPrompt('plain', second.carry).prompted).toBe(-1);
  });
});

describe('output that asks the terminal', () => {
  const found = (data: string | Uint8Array, carry = '') => asksTerminal(data, carry).found;

  it('is where the cursor is, its status or what terminal it is', () => {
    expect(found('\x1b[6n')).toBe(true);
    expect(found('\x1b[?6n')).toBe(true);
    expect(found('\x1b[5n')).toBe(true);
    expect(found('\x1b[c')).toBe(true);
    expect(found('\x1b[0c')).toBe(true);
    expect(found('\x1b[>c')).toBe(true);
    expect(found('\x1b[?6n')).toBe(true);
    expect(found(enc.encode('ok\x1b[6n'))).toBe(true);
    // Not other sequences ending alike (a cursor move, colours).
    expect(found('\x1b[2C')).toBe(false);
    expect(found('\x1b[1;32mn\x1b[0m')).toBe(false);
  });

  it('is found when it is split between two pieces, and counted once', () => {
    const first = asksTerminal('text\x1b[', '');
    expect(first.found).toBe(false);
    expect(asksTerminal('6n', first.carry).found).toBe(true);
    const whole = asksTerminal('\x1b[6n', '');
    expect(asksTerminal('plain', whole.carry).found).toBe(false);
  });

  it('is answered by the terminal while it parses it, which tells the answer from keys', async () => {
    const term = new Terminal({ allowProposedApi: true });
    const answers = watchAnswers(term);
    const seen: { data: string; answer: boolean }[] = [];
    term.onData((data) => {
      seen.push({ data, answer: answers.answer() });
      // A key that waited for this output, sent while it is parsed: not an answer.
      if (data.endsWith('R')) seen.push({ data: '\r', answer: answers.answer() });
    });
    await new Promise<void>((resolve) => {
      // Asked twice, and something the terminal does not answer.
      term.write('\x1b[6n\x1b[7n\x1b[?6n', resolve);
    });
    expect(seen).toEqual([
      { data: '\x1b[1;1R', answer: true },
      { data: '\r', answer: false },
      { data: '\x1b[?1;1R', answer: true },
      { data: '\r', answer: false },
    ]);
    answers.dispose();
    term.dispose();
  });
});
