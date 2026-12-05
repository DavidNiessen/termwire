// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, it } from 'vitest';

import type { CompletionItem } from '@/lib/ipc';

import { acceptKeys } from './autocomplete/controller';
import { readInput, type BufferLike } from './autocomplete/inputLine';
import {
  clearLineKeys,
  dialectOf,
  guessWindowsDialect,
  KnownCommands,
  pathOfCwdProperty,
  pathOfFileUrl,
  pathOfOsc9,
  unescape633,
} from './shellDialect';
import { tokenizeLine, type Token } from './syntax';

const kinds = (line: string, tokens: Token[]) =>
  tokens.map((t) => [line.slice(t.start, t.end), t.kind]);

describe('shell dialects', () => {
  it('names shells', () => {
    expect(dialectOf('powershell')).toBe('powerShell');
    expect(dialectOf('pwsh')).toBe('powerShell');
    expect(dialectOf('cmd')).toBe('cmd');
    expect(dialectOf('zsh')).toBe('posix');
    expect(dialectOf('nu')).toBeNull();
  });

  it('guesses the Windows shell from its prompt', () => {
    expect(guessWindowsDialect('PS C:\\Users\\me> git st')).toBe('powerShell');
    expect(guessWindowsDialect('C:\\Users\\me>dir')).toBe('cmd');
    expect(guessWindowsDialect('me@pc:/mnt/c$ ls')).toBe('posix');
  });

  it('clears the line with the keys of each line editor', () => {
    expect(clearLineKeys('posix')).toBe('\x05\x15');
    expect(clearLineKeys(null)).toBe('\x05\x15');
    expect(clearLineKeys('powerShell')).toBe('\x1b[1;5F\x1b[1;5H');
    expect(clearLineKeys('cmd')).toBe('\x1b');
  });

  it('reads working directories', () => {
    expect(unescape633('C:\\\\Users\\\\me\\x3bx')).toBe('C:\\Users\\me;x');
    // Past ASCII as UTF-16 code units (PowerShell), an escaped backslash before a `u` kept.
    expect(unescape633('\\u279c \\ud83d\\ude80 C:\\\\u0041')).toBe('➜ 🚀 C:\\u0041');
    expect(pathOfFileUrl('file://pc/C:/Users/me')).toBe('C:/Users/me');
    expect(pathOfFileUrl('file://host/home/me%20x')).toBe('/home/me x');
    expect(pathOfFileUrl('nope')).toBeNull();
    expect(pathOfOsc9('9;C:\\Users\\me')).toBe('C:\\Users\\me');
    expect(pathOfOsc9('9;"D:\\a b"')).toBe('D:\\a b');
    expect(pathOfOsc9('4;1;50')).toBeNull();
    // UNC paths would connect to a server (and send NTLM credentials) when looked at.
    expect(pathOfFileUrl('file:////evil/share')).toBeNull();
    expect(pathOfFileUrl('file://h/%2F%2Fevil/share')).toBeNull();
    expect(pathOfFileUrl('file://h/%5C%5Cevil%5Cshare')).toBeNull();
    expect(pathOfOsc9('9;\\\\evil\\share')).toBeNull();
    expect(pathOfOsc9('9;"//?/C:/"')).toBeNull();
    expect(pathOfCwdProperty('\\\\\\\\evil\\\\share')).toBeNull();
    expect(pathOfCwdProperty('C:\\\\Users')).toBe('C:\\Users');
  });

  it('knows commands the way the shell compares them', () => {
    const k = new KnownCommands(['git', 'Get-ChildItem', 'ls']);
    expect(k.has('git', 'posix')).toBe(true);
    expect(k.has('Git', 'posix')).toBe(false);
    expect(k.has('Git', 'powerShell')).toBe(true);
    expect(k.has('git.exe', 'cmd')).toBe(true);
    expect(k.has('get-childitem', 'powerShell')).toBe(true);
    // A cmdlet of a module that is not loaded yet, and paths, cannot be told.
    expect(k.has('Get-NetAdapter', 'powerShell')).toBeNull();
    expect(k.has('.\\build.ps1', 'powerShell')).toBeNull();
    expect(k.has('gti', 'powerShell')).toBe(false);
  });
});

describe('Windows command lines', () => {
  const known = (name: string) => new KnownCommands(['cd', 'git']).has(name, 'powerShell');

  it('colours PowerShell paths, parameters and variables', () => {
    const line = "cd C:\\Users\\me; Get-Item -Path $env:TEMP 'a b'";
    expect(kinds(line, tokenizeLine(line, known, -1, 'powerShell'))).toEqual([
      ['cd', 'command'],
      ['C:\\Users\\me', 'path'],
      [';', 'operator'],
      ['Get-Item', 'command'],
      ['-Path', 'option'],
      ['$env:TEMP', 'variable'],
      ["'a b'", 'string'],
    ]);
  });

  it('marks unknown commands without case', () => {
    expect(kinds('GIT st', tokenizeLine('GIT st', known, -1, 'powerShell'))[0]).toEqual([
      'GIT',
      'command',
    ]);
    expect(kinds('gti st', tokenizeLine('gti st', known, -1, 'powerShell'))[0]).toEqual([
      'gti',
      'unknownCommand',
    ]);
  });

  it('colours cmd switches and variables', () => {
    const line = 'dir /s %USERPROFILE%\\x';
    expect(
      kinds(
        line,
        tokenizeLine(line, () => true, -1, 'cmd'),
      ),
    ).toEqual([
      ['dir', 'command'],
      ['/s', 'option'],
      ['%USERPROFILE%', 'variable'],
      ['\\x', 'argument'],
    ]);
  });

  it('keeps POSIX lines as they were', () => {
    const line = 'cd ~/src && ls -la';
    expect(
      kinds(
        line,
        tokenizeLine(line, () => true),
      ),
    ).toEqual([
      ['cd', 'command'],
      ['~/src', 'path'],
      ['&&', 'operator'],
      ['ls', 'command'],
      ['-la', 'option'],
    ]);
  });

  it('finds the input after a cmd prompt without integration', () => {
    const row = 'C:\\Users\\me>cd Doc';
    const buf: BufferLike = {
      type: 'normal',
      cursorX: row.length,
      cursorY: 0,
      baseY: 0,
      getLine: (y) =>
        y === 0
          ? {
              isWrapped: false,
              translateToString: (_trim, start = 0, end = row.length) => row.slice(start, end),
            }
          : undefined,
    };
    expect(readInput(buf, null)).toEqual({ line: 'cd Doc', cursor: 6 });
  });

  it('continues a directory closed in quotes without a space', () => {
    const item: CompletionItem = {
      text: "'My Projects\\'",
      label: 'My Projects\\',
      description: null,
      kind: 'path',
      deleteBefore: 2,
      deleteAfter: 0,
    };
    expect(acceptKeys(item)).toBe("\x7f\x7f'My Projects\\'");
    expect(acceptKeys({ ...item, text: 'notes.txt', label: 'notes.txt' })).toBe(
      '\x7f\x7fnotes.txt ',
    );
  });
});
