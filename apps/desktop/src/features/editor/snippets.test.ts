// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, it } from 'vitest';

import { toEditorSnippet } from './snippets';

describe('snippets in the editor', () => {
  it('turns variables into tab stops, the same name once', () => {
    expect(toEditorSnippet('ssh {{user:root}}@{{host}} # {{user}}')).toBe(
      'ssh ${1:root}@${2:host} # ${1:root}',
    );
  });

  it('escapes the snippet syntax in the rest', () => {
    expect(toEditorSnippet('echo $HOME ${PATH} \\n')).toBe('echo \\$HOME \\${PATH\\} \\\\n');
  });
});
