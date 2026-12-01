// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, it } from 'vitest';

import { colourCommand } from './commandColour';

const plain = (text: string) => ({ runs: [{ text, style: {} }] });

describe('colourCommand', () => {
  it('colours the command and its options after the prompt', () => {
    const [line] = colourCommand([plain('~$ ls -la /tmp')], 'ls -la /tmp', 'posix');
    expect(line?.runs).toEqual([
      { text: '~$ ', style: {} },
      { text: 'ls', style: { fg: 2 } },
      { text: ' ', style: {} },
      { text: '-la', style: { fg: 5 } },
      { text: ' /tmp', style: {} },
    ]);
  });

  it('keeps colours the shell drew itself', () => {
    const prompt = [
      {
        runs: [
          { text: '$ ', style: {} },
          { text: 'ls', style: { fg: 1 } },
        ],
      },
    ];
    expect(colourCommand(prompt, 'ls', 'posix')).toEqual(prompt);
  });

  it('leaves a line that does not end with the command alone', () => {
    const prompt = [plain('$ ls')];
    expect(colourCommand(prompt, 'cat x', 'posix')).toBe(prompt);
  });
});
