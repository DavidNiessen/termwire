// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, it } from 'vitest';

import { CWD, headerFolder, outputFolders, parseListCommand } from './listedFolders';

const folders = (command: string) => {
  const c = parseListCommand(command);
  return c && { ...c };
};

describe('listing commands', () => {
  it('reads the folders ls and its relatives are given', () => {
    expect(folders('ls')).toEqual({ folders: [], expanded: false, itself: false });
    expect(folders('ls -la src')?.folders).toEqual(['src']);
    expect(folders('ls --color=auto -I "*.o" src lib')?.folders).toEqual(['src', 'lib']);
    expect(folders('ls --sort size src')?.folders).toEqual(['src']);
    expect(folders('ls -- -odd')?.folders).toEqual(['-odd']);
    expect(folders("ls 'my dir'")?.folders).toEqual(['my dir']);
    expect(folders('ls my\\ dir')?.folders).toEqual(['my dir']);
    expect(folders('ls ~/notes')?.folders).toEqual(['~/notes']);
    expect(folders('eza -L 2 --tree src')?.folders).toEqual(['src']);
    expect(folders('lsd --depth 2 src')?.folders).toEqual(['src']);
    expect(folders('/bin/ls src')?.folders).toEqual(['src']);
    expect(folders('\\ls src')?.folders).toEqual(['src']);
    expect(folders('LC_ALL=C sudo ls /root')?.folders).toEqual(['/root']);
  });

  it('reads PowerShell and cmd', () => {
    expect(folders('Get-ChildItem -Path C:\\src -Filter *.cs')?.folders).toEqual(['C:\\src']);
    expect(folders('gci -Hidden -Force src')).toEqual({
      folders: ['src'],
      expanded: false,
      itself: false,
    });
    expect(folders('ls -Directory src')?.itself).toBe(false);
    expect(folders('dir /b /a:d C:\\Users')?.folders).toEqual(['C:\\Users']);
    expect(folders('DIR.EXE src')?.folders).toEqual(['src']);
  });

  it('knows when the shell decides what is listed', () => {
    expect(folders('ls src/*')?.expanded).toBe(true);
    expect(folders('ls $HOME')?.expanded).toBe(true);
    expect(folders('ls "$HOME/x"')?.expanded).toBe(true);
    expect(folders('ls ~other')?.expanded).toBe(true);
    // Quoted, a star is a name.
    expect(folders("ls 'a*b'")).toEqual({ folders: ['a*b'], expanded: false, itself: false });
    expect(folders('ls -d src lib')?.itself).toBe(true);
    expect(folders('ls -ld src')?.itself).toBe(true);
  });

  it('follows pipes into filters and leaves redirections out', () => {
    expect(folders('ls src | head -20')?.folders).toEqual(['src']);
    expect(folders('ls src 2>/dev/null | grep x')?.folders).toEqual(['src']);
    expect(folders('ls src 2>&1 lib')?.folders).toEqual(['src', 'lib']);
    expect(folders('ls src &> log')?.folders).toEqual(['src']);
    expect(folders('ls src > out.txt')?.folders).toEqual(['src']);
    expect(folders('gci src | ? Name -like a*')?.folders).toEqual(['src']);
  });

  it('is not a listing otherwise', () => {
    expect(parseListCommand('cat src')).toBeNull();
    expect(parseListCommand('ls src | xargs rm')).toBeNull();
    expect(parseListCommand('cd src && ls')).toBeNull();
    expect(parseListCommand('ls a; ls b')).toBeNull();
    expect(parseListCommand('ls a\nls b')).toBeNull();
    expect(parseListCommand('ls "unclosed')).toBeNull();
    expect(parseListCommand('')).toBeNull();
  });
});

describe('listing headers', () => {
  it('reads the folder a header names', () => {
    expect(headerFolder('src:')).toBe('src');
    expect(headerFolder('./src/sub:')).toBe('./src/sub');
    expect(headerFolder("'my dir':")).toBe('my dir');
    expect(headerFolder('/etc:')).toBe('/etc');
    expect(headerFolder('    Directory: C:\\Users\\me\\src')).toBe('C:\\Users\\me\\src');
    expect(headerFolder('    Directory: /home/me/src')).toBe('/home/me/src');
    expect(headerFolder(' Directory of C:\\Users\\me')).toBe('C:\\Users\\me');
    expect(headerFolder('    Verzeichnis: C:\\Users\\me')).toBe('C:\\Users\\me');
  });

  it('leaves other lines alone', () => {
    expect(headerFolder('LICENSE  README.md')).toBeNull();
    expect(headerFolder('total 48')).toBeNull();
    expect(headerFolder(' Volume in drive C is OS')).toBeNull();
    expect(headerFolder('')).toBeNull();
  });
});

describe('folders of output lines', () => {
  it('lists the folder ls was given, then where it ran', () => {
    expect(outputFolders('ls', ['a  b'])).toEqual([[CWD]]);
    expect(outputFolders('ls src', ['a  b'])).toEqual([['src', CWD]]);
    expect(outputFolders('cat notes', ['a  b'])).toEqual([[CWD]]);
    // A file given is listed by its name; several things given come with headers.
    expect(outputFolders('ls -d src', ['src'])).toEqual([[CWD]]);
    expect(outputFolders('ls src/*', ['src/a'])).toEqual([[CWD]]);
  });

  it('follows the headers of several folders and of recursion', () => {
    const lines = ['notes.md', '', 'src:', 'main.rs', '', 'src/sub:', 'mod.rs'];
    expect(outputFolders('ls notes.md src', lines)).toEqual([
      [CWD],
      [CWD],
      [CWD],
      ['src', CWD],
      ['src', CWD],
      [CWD],
      ['src/sub', CWD],
    ]);
    // A header is only a header after an empty line (or first).
    expect(outputFolders('ls -1', ['a', 'weird:', 'b'])).toEqual([[CWD], [CWD], [CWD]]);
    expect(outputFolders('ls -R src', ['src:', 'a'])).toEqual([
      ['src', CWD],
      ['src', CWD],
    ]);
  });

  it('follows the headers of PowerShell', () => {
    const lines = [
      '',
      '    Directory: C:\\proj\\src',
      '',
      'Mode  LastWriteTime  Length Name',
      '-a---  1/1/2026  12:00  10 LICENSE',
    ];
    expect(outputFolders('gci src', lines).at(-1)).toEqual(['C:\\proj\\src', 'src', CWD]);
  });
});
