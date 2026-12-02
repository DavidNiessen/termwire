// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, it } from 'vitest';

import { findCandidates } from './fileLinks';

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

  it('reports where each candidate is', () => {
    const [c] = findCandidates('x  app.ts:3');
    expect(c).toMatchObject({ start: 3, end: 11, path: 'app.ts', line: 3 });
  });
});
