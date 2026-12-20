// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, it } from 'vitest';

import type { FileRef } from '@/stores/app';

import { candidateRef, quickOpenCandidates } from './QuickOpen';

const local = { type: 'local' } as const;
const ref = (path: string): FileRef => ({ source: local, path });

describe('quickOpenCandidates', () => {
  const root = ref('/p');

  it('lists open, then recent, then found files, each once', () => {
    const items = quickOpenCandidates(
      root,
      [ref('/p/a.ts'), null],
      [ref('/p/a.ts'), ref('/elsewhere/b.ts'), ref('/p/src/c.ts')],
      ['a.ts', 'src/c.ts', 'd.ts'],
    );
    expect(items.map((i) => [i.label, i.recent])).toEqual([
      ['a.ts', true],
      ['/elsewhere/b.ts', true],
      ['src/c.ts', true],
      ['d.ts', false],
    ]);
  });

  it('builds the found files only when asked', () => {
    const [found] = quickOpenCandidates(root, [], [], ['src/d.ts']);
    expect(found?.ref).toBeNull();
    expect(candidateRef(found!, root)).toEqual(ref('/p/src/d.ts'));
  });

  it('keeps files of another source apart', () => {
    const remote: FileRef = { source: { type: 'remote', hostId: 'h' }, path: '/p/a.ts' };
    const items = quickOpenCandidates(root, [remote], [], ['a.ts']);
    expect(items.map((i) => i.label)).toEqual(['/p/a.ts', 'a.ts']);
  });
});
