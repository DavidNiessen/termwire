// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, it } from 'vitest';

import type { GitTag } from '@/lib/ipc';

import { tagNameProblem } from './tagOps';

const tag = (name: string): GitTag => ({
  name,
  commit: 'a'.repeat(40),
  annotated: false,
  message: null,
  time: 0,
});

describe('tagNameProblem', () => {
  it('takes the names git takes for refs', () => {
    expect(tagNameProblem('v1.0.0', [])).toBeNull();
    expect(tagNameProblem('release/2024-01', [])).toBeNull();
  });

  it('says why a name does not do', () => {
    expect(tagNameProblem('', [])).toBe('nameEmpty');
    for (const bad of ['-f', 'a..b', 'v1^', 'with space', 'HEAD', 'x.lock', 'a/', '.hidden'])
      expect(tagNameProblem(bad, [])).toBe('nameInvalid');
    expect(tagNameProblem('v1', [tag('v1')])).toBe('nameTaken');
  });
});
