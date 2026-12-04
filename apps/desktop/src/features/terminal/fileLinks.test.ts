// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, it } from 'vitest';

import { findCandidates, parseOpenReport } from './fileLinks';

const paths = (text: string) => findCandidates(text).map((c) => [c.path, c.line, c.column]);

describe('file names in terminal output', () => {
  it('finds paths, bare names and line suffixes', () => {
    expect(paths('error in src/main.rs:12:5: oops')).toEqual([['src/main.rs', 12, 5]]);
    expect(paths('README.md  notes.md  build')).toEqual([
      ['README.md', undefined, undefined],
      ['notes.md', undefined, undefined],
    ]);
    expect(paths('see ~/notes.txt and /etc/hosts')).toEqual([
      ['~/notes.txt', undefined, undefined],
      ['/etc/hosts', undefined, undefined],
    ]);
    expect(paths('  File "/srv/app/main.py", line 42, in run')).toEqual([
      ['/srv/app/main.py', 42, undefined],
    ]);
    expect(paths('C:\\src\\a.cs(10,3): error')).toEqual([['C:\\src\\a.cs', 10, 3]]);
  });

  it('leaves versions, numbers and sentences alone', () => {
    expect(paths('version 1.2.3 took 0.5s')).toEqual([]);
    expect(paths('Done.')).toEqual([]);
    expect(paths('and/or GNU/Linux')).toEqual([]);
  });

  it('never links network shares, which Windows would connect to', () => {
    for (const line of [
      String.raw`  File "\\evil\s\x.py", line 1, in <module>`,
      String.raw`//evil/share/a.c(1,2): error`,
      String.raw`\\evil@SSL\dav\b.cs(3): warning`,
    ]) {
      expect(paths(line).filter(([p]) => String(p).includes('evil'))).toEqual([]);
    }
  });

  it('reports where each candidate is', () => {
    const [c] = findCandidates('x  app.ts:3');
    expect(c).toMatchObject({ start: 3, end: 11, path: 'app.ts', line: 3 });
  });
});

describe('tw reports', () => {
  const nonce = 'abcdef0123456789abcd';
  it('reads what the shell scripts send', () => {
    expect(parseOpenReport(`${nonce};open;/tmp/tw\\x3bdir;a\\x3bb\\\\c.txt;n.md:3`, nonce)).toEqual(
      {
        cmd: 'open',
        cwd: '/tmp/tw;dir',
        paths: ['a;b\\c.txt', 'n.md:3'],
      },
    );
    expect(parseOpenReport(`${nonce};diff;/x;a;b`, nonce)?.paths).toEqual(['a', 'b']);
    // `tw --wait`: the marker comes first.
    expect(parseOpenReport(`${nonce};wait;/x;/tmp/termwire-wait-abcdefgh12;MSG`, nonce)).toEqual({
      cmd: 'wait',
      cwd: '/x',
      paths: ['/tmp/termwire-wait-abcdefgh12', 'MSG'],
    });
  });

  it('ignores reports without the session nonce or with unknown commands', () => {
    expect(parseOpenReport(`wrong;open;/x;a`, nonce)).toBeNull();
    expect(parseOpenReport(`${nonce};rm;/x;a`, nonce)).toBeNull();
    expect(parseOpenReport(`${nonce};open;/x;a`, null)).toBeNull();
  });
});
