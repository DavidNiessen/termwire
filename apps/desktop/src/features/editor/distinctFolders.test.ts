// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, it } from 'vitest';

import { distinctFolders } from './EditorGroup';
import type { EditorDoc } from './store';

const doc = (path: string) =>
  ({
    id: path,
    name: path.split('/').pop() ?? '',
    ref: { source: { type: 'local' }, path },
  }) as unknown as EditorDoc;

describe('tab labels for files with the same name', () => {
  it('adds the shortest folder part that tells them apart', () => {
    expect(
      distinctFolders([doc('/p/src/index.ts'), doc('/p/tests/index.ts'), doc('/p/README.md')]),
    ).toEqual({ '/p/src/index.ts': 'src', '/p/tests/index.ts': 'tests' });
    expect(distinctFolders([doc('/x/a/lib/f.ts'), doc('/x/b/lib/f.ts')])).toEqual({
      '/x/a/lib/f.ts': 'a/lib',
      '/x/b/lib/f.ts': 'b/lib',
    });
  });

  it('adds nothing to unique names', () => {
    expect(distinctFolders([doc('/a/x.ts'), doc('/a/y.ts')])).toEqual({});
  });
});
