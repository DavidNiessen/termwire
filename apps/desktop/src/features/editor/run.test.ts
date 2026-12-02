// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, it } from 'vitest';

import { quotePath, runCommand } from './run';
import type { EditorDoc } from './store';

const doc = (path: string, language: string) =>
  ({ ref: { source: { type: 'local' }, path }, language }) as unknown as EditorDoc;

describe('running files', () => {
  it('quotes paths for the shell', () => {
    expect(quotePath('/srv/app/main.py', false)).toBe('/srv/app/main.py');
    expect(quotePath("/srv/it's here.sh", false)).toBe(`'/srv/it'\\''s here.sh'`);
    expect(quotePath('C:\\My Scripts\\a.py', true)).toBe('"C:\\My Scripts\\a.py"');
  });

  it('picks the interpreter by language', () => {
    expect(runCommand(doc('/a/x.py', 'python'), false)).toBe('python3 /a/x.py');
    expect(runCommand(doc('/a/x.sh', 'shell'), false)).toBe('bash /a/x.sh');
    expect(runCommand(doc('/a/x.css', 'css'), false)).toBeNull();
  });
});
