// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, it } from 'vitest';

import {
  loaderFor,
  loaderLine,
  scriptLines,
  type IntegrationBootstrap,
} from './integrationBootstrap';

const b: IntegrationBootstrap = {
  start: ' posix\r',
  powershellStart: ' ps\r',
  cmd: ' cmd\r',
  ready: 'VaultportReady',
  bash: ['YmFzaA=='],
  zsh: ['enNo'],
  fish: ['ZmlzaA=='],
  powershell: ['cHM='],
};

describe('integration bootstrap', () => {
  it('types the POSIX line into bash, zsh and fish prompts', () => {
    for (const row of ['me@box:~$ ', 'box% ', 'me@box ~> ', '❯ ', '[root@box ~]# ']) {
      expect(loaderFor(row)).toBe('posix');
      expect(loaderLine(b, loaderFor(row))).toBe(' posix\r');
    }
  });

  it('recognises PowerShell and cmd by their prompts', () => {
    expect(loaderFor('PS C:\\Users\\me> ')).toBe('powerShell');
    expect(loaderFor('PS /home/me> ')).toBe('powerShell');
    expect(loaderLine(b, 'powerShell')).toBe(' ps\r');
    expect(loaderFor('C:\\Users\\me>')).toBe('cmd');
    expect(loaderLine(b, 'cmd')).toBe(' cmd\r');
  });

  it('sends the script of the shell that answered', () => {
    expect(scriptLines(b, 'bash')).toEqual(b.bash);
    expect(scriptLines(b, 'zsh')).toEqual(b.zsh);
    expect(scriptLines(b, 'fish')).toEqual(b.fish);
    expect(scriptLines(b, 'powershell')).toEqual(b.powershell);
    // sh, dash and ksh answer with an empty name.
    expect(scriptLines(b, '')).toEqual([]);
  });
});
