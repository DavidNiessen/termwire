// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, it } from 'vitest';

import {
  readResumeProgram,
  resumeDecision,
  resumeLabel,
  resumeLine,
  type ResumeProgram,
} from './resume';

const vim: ResumeProgram = { argv: ['vim', 'notes.md'], cwd: '/home/me/notes', first: false };

describe('readResumeProgram', () => {
  it('takes what the core reports', () => {
    expect(readResumeProgram(vim)).toEqual(vim);
    expect(readResumeProgram({ argv: ['/usr/bin/nvim'], first: true })).toEqual({
      argv: ['/usr/bin/nvim'],
      cwd: null,
      first: true,
    });
    expect(readResumeProgram({ argv: ['C:\\Tools\\vim.exe', ''], cwd: 'C:\\work' })).toEqual({
      argv: ['C:\\Tools\\vim.exe', ''],
      cwd: 'C:\\work',
      first: false,
    });
  });

  it('turns away what a changed or older document may hold', () => {
    for (const bad of [
      null,
      'vim',
      { argv: [] },
      { argv: 'vim' },
      { argv: ['./vim'] },
      { argv: ['bin/vim'] },
      { argv: ['-c'] },
      { argv: ['A=1'] },
      { argv: ['\\\\server\\share\\vim.exe'] },
      { argv: ['vim', 'a\nrm -rf ~'] },
      { argv: ['vim', 'a\u001b[2J'] },
      { argv: ['vim', 3] },
      { argv: Array.from({ length: 65 }, () => 'vim') },
      { argv: ['vim', 'x'.repeat(4097)] },
      { argv: ['vim'], cwd: 'relative' },
      { argv: ['vim'], cwd: '//server/share' },
      { argv: ['vim'], cwd: 5 },
    ]) {
      expect(readResumeProgram(bad), JSON.stringify(bad)).toBeNull();
    }
  });
});

describe('resumeLabel', () => {
  it('names the program by its file name, with its arguments', () => {
    expect(resumeLabel(vim)).toBe('vim notes.md');
    expect(resumeLabel({ argv: ['/usr/bin/python3', '-m', 'my app', ''], first: false })).toBe(
      'python3 -m "my app" ""',
    );
    expect(resumeLabel({ argv: ['C:\\Tools\\vim.exe'], first: false })).toBe('vim.exe');
    const long = resumeLabel({ argv: ['vim', 'x'.repeat(100)], first: false }, 20);
    expect(long).toHaveLength(20);
    expect(long.endsWith('…')).toBe(true);
  });
});

describe('resumeDecision', () => {
  const on = { restoreTabs: true, resumePrograms: true, resumeAsk: false };
  it('follows the settings, and a host over them', () => {
    expect(resumeDecision(on, null)).toBe('on');
    expect(resumeDecision({ ...on, resumeAsk: true }, null)).toBe('ask');
    expect(resumeDecision({ ...on, resumeAsk: true }, 'on')).toBe('on');
    expect(resumeDecision(on, 'ask')).toBe('ask');
    expect(resumeDecision(on, 'off')).toBe('off');
  });
  it('never resumes with the settings off', () => {
    expect(resumeDecision({ ...on, resumePrograms: false }, 'on')).toBe('off');
    expect(resumeDecision({ ...on, restoreTabs: false }, 'on')).toBe('off');
  });
});

describe('resumeLine', () => {
  it('runs the program itself, in its directory, in bash, zsh and fish', () => {
    expect(resumeLine(vim, 'posix')).toBe('cd /home/me/notes && env -- vim notes.md');
    expect(resumeLine({ argv: ['vim'], first: false }, 'posix')).toBe('env -- vim');
    expect(
      resumeLine(
        { argv: ['vim', "it's here", '$HOME', '`x`', '~', '*', ''], cwd: '/a b', first: false },
        'posix',
      ),
    ).toBe(`cd '/a b' && env -- vim 'it'"'"'s here' '$HOME' '\`x\`' '~' '*' ''`);
    // Backslashes and quotes read the same in POSIX shells and fish.
    expect(resumeLine({ argv: ['vim', 'a\\b', "\\'"], first: false }, 'posix')).toBe(
      `env -- vim 'a'"\\\\"'b' "\\\\""'"`,
    );
  });

  it('runs an application in PowerShell, not an alias or function', () => {
    expect(resumeLine({ argv: ['vim', "it's"], cwd: 'C:\\work', first: false }, 'powerShell')).toBe(
      "Set-Location -LiteralPath 'C:\\work'; if ($?) { & (Get-Command -CommandType Application -TotalCount 1 -Name 'vim') 'it''s' }",
    );
    expect(
      resumeLine({ argv: ['C:\\Tools\\vim.exe', 'a\u2019b'], first: false }, 'powerShell'),
    ).toBe("& 'C:\\Tools\\vim.exe' 'a\u2019\u2019b'");
  });

  it('gives up where it cannot be done safely', () => {
    expect(resumeLine(vim, 'cmd')).toBeNull();
    expect(resumeLine({ argv: ['./vim'], first: false }, 'posix')).toBeNull();
  });
});
