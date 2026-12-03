// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, it } from 'vitest';

import { BootstrapMute, ERASE_LINE, idleAtPrompt } from './bootstrapMute';

const enc = (s: string) => new TextEncoder().encode(s);
const dec = (b?: Uint8Array) => (b ? new TextDecoder().decode(b) : undefined);

describe('hiding the shell integration loader', () => {
  it('holds back the echo, reports the shell and shows the new prompt in place', () => {
    const m = new BootstrapMute(true);
    expect(m.feed(enc(" test '\\' ; stty -echo; printf ..."))).toEqual({ done: false });
    // The ready mark split across two chunks.
    expect(m.feed(enc('\r\n\x1b]633;P;Termwire'))).toEqual({ done: false });
    expect(m.feed(enc('Ready=bash\x07'))).toEqual({ ready: 'bash', done: false });
    const r = m.feed(enc('\x1b]133;D\x07\x1b]133;A\x07me@host:~$ \x1b]133;B\x07'));
    expect(r.done).toBe(true);
    expect(dec(r.show)).toBe(`${ERASE_LINE}\x1b]133;A\x07me@host:~$ \x1b]133;B\x07`);
    // Afterwards output goes straight through.
    expect(dec(m.feed(enc('ls\r\n')).show)).toBe('ls\r\n');
  });

  it('keeps the cwd, title and prompt chips reported before the first prompt', () => {
    const m = new BootstrapMute(true);
    m.feed(enc(' test ... \r\n\x1b]633;P;TermwireReady=bash\x07'));
    // Split across chunks, with a mark of its own and plain text between.
    expect(
      m.feed(enc('\x1b]7;file://srv/home/me\x07\x1b]633;P;User=me\x07noise\x1b]0;srv')),
    ).toEqual({
      done: false,
    });
    const r = m.feed(enc('\x07\x1b]133;D;0\x07\x1b]133;A\x07\r\n\x1b]133;B\x07'));
    expect(dec(r.show)).toBe(
      `${ERASE_LINE}\x1b]7;file://srv/home/me\x07\x1b]633;P;User=me\x07\x1b]0;srv\x07` +
        '\x1b]133;A\x07\r\n\x1b]133;B\x07',
    );
  });

  it('waits for a prompt only, for cmd', () => {
    const m = new BootstrapMute(false);
    expect(m.feed(enc('prompt $e]133;A...\r\n'))).toEqual({ done: false });
    const r = m.feed(enc('\x1b]633;A\x07C:\\>'));
    expect(dec(r.show)).toBe(`${ERASE_LINE}\x1b]633;A\x07C:\\>`);
  });

  it('shows everything it held back when the shell does not answer', () => {
    const m = new BootstrapMute(true);
    m.feed(enc('a'));
    m.feed(enc('b'));
    expect(dec(m.release().show)).toBe('ab');
    expect(m.done).toBe(true);
    expect(m.release()).toEqual({ done: true });
  });

  it('waits until the user is idle at an empty prompt', () => {
    expect(idleAtPrompt('', 0, 5000)).toBe(true);
    expect(idleAtPrompt('cd', 0, 5000)).toBe(false);
    expect(idleAtPrompt('', 4500, 5000)).toBe(false);
    expect(idleAtPrompt(null, 0, 5000)).toBe(false);
  });
});
