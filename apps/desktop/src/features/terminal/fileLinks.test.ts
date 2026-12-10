// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, it } from 'vitest';

import type { FileEntry } from '@/lib/ipc';

import {
  candidatePath,
  findCandidates,
  makeListing,
  parseOpenReport,
  sourcesOf,
} from './fileLinks';

const paths = (text: string) => findCandidates(text).map((c) => [c.path, c.line, c.column]);

describe('file names in terminal output', () => {
  it('finds paths, bare names and line suffixes', () => {
    expect(paths('error in src/main.rs:12:5: oops')).toEqual([['src/main.rs', 12, 5]]);
    expect(paths('README.md  notes.md  build')).toEqual([
      ['README.md', undefined, undefined],
      ['notes.md', undefined, undefined],
    ]);
    expect(paths('see ~/notes.txt and /etc/hosts')).toEqual([
      ['~/notes.txt', undefined, undefined],
      ['/etc/hosts', undefined, undefined],
    ]);
    expect(paths('  File "/srv/app/main.py", line 42, in run')).toEqual([
      ['/srv/app/main.py', 42, undefined],
    ]);
    expect(paths('C:\\src\\a.cs(10,3): error')).toEqual([['C:\\src\\a.cs', 10, 3]]);
  });

  it('leaves versions, numbers and sentences alone', () => {
    expect(paths('version 1.2.3 took 0.5s')).toEqual([]);
    expect(paths('Done.')).toEqual([]);
    expect(paths('and/or GNU/Linux')).toEqual([]);
  });

  it('never links network shares, which Windows would connect to', () => {
    for (const line of [
      String.raw`  File "\\evil\s\x.py", line 1, in <module>`,
      String.raw`//evil/share/a.c(1,2): error`,
      String.raw`\\evil@SSL\dav\b.cs(3): warning`,
    ]) {
      expect(paths(line).filter(([p]) => String(p).includes('evil'))).toEqual([]);
    }
  });

  it('reports where each candidate is', () => {
    const [c] = findCandidates('x  app.ts:3');
    expect(c).toMatchObject({ start: 3, end: 11, path: 'app.ts', line: 3 });
  });
});

describe('names of the files in the working directory', () => {
  const entry = (name: string, kind: FileEntry['kind'] = 'file'): FileEntry => ({
    name,
    path: `/proj/${name}`,
    kind,
    size: null,
    modified: null,
    permissions: '',
    mode: 0,
    hidden: name.startsWith('.'),
  });
  const listing = makeListing({ type: 'local' }, '/proj', [
    entry('.gitignore'),
    entry('.git-blame-ignore-revs'),
    entry('.oxlintrc.json'),
    entry('LICENSE'),
    entry('NOTICE'),
    entry('tests', 'dir'),
    entry('~', 'dir'),
    entry('my notes.txt'),
    entry('my notes.txt.bak'),
    entry('my'),
    entry('Übersicht.md'.normalize('NFD')),
    entry('notes.'),
    entry('test'),
    entry('package.json'),
  ]);
  const listed = (text: string) =>
    findCandidates(text, listing).map((c) => [
      text.slice(c.start, c.end),
      c.path,
      c.entry?.path ?? null,
      c.line,
    ]);

  it('finds dotfiles, names without an extension and folders as ls prints them', () => {
    expect(listed('d-----  11/27/2026  19:46        tests')).toEqual([
      ['tests', 'tests', '/proj/tests', undefined],
    ]);
    expect(listed('d-----  11/27/2026  15:39        ~')).toEqual([
      ['~', '~', '/proj/~', undefined],
    ]);
    expect(listed('-a----  11/18/2026  11:49   217 .editorconfig .gitignore')).toEqual([
      ['.gitignore', '.gitignore', '/proj/.gitignore', undefined],
    ]);
    expect(listed('.git-blame-ignore-revs  .oxlintrc.json  LICENSE  NOTICE')).toEqual([
      [
        '.git-blame-ignore-revs',
        '.git-blame-ignore-revs',
        '/proj/.git-blame-ignore-revs',
        undefined,
      ],
      ['.oxlintrc.json', '.oxlintrc.json', '/proj/.oxlintrc.json', undefined],
      ['LICENSE', 'LICENSE', '/proj/LICENSE', undefined],
      ['NOTICE', 'NOTICE', '/proj/NOTICE', undefined],
    ]);
  });

  it('takes the quotes, punctuation and ls -F marks around a name off', () => {
    expect(listed(`tests/  'my notes.txt'  (LICENSE), "NOTICE".`).map(([t]) => t)).toEqual([
      'tests',
      'my notes.txt',
      'LICENSE',
      'NOTICE',
    ]);
    // A name that ends in a closer is still the whole name.
    expect(listed('notes.').map(([t]) => t)).toEqual(['notes.']);
  });

  it('prefers the longest name with spaces and only takes whole words', () => {
    expect(listed('my notes.txt.bak and my notes.txt and my').map(([t]) => t)).toEqual([
      'my notes.txt.bak',
      'my notes.txt',
      'my',
    ]);
    // Not a word that only starts with a name (`test` of `tests2`, `my` of `mynotes`).
    expect(listed('tests2 mynotes LICENSES')).toEqual([]);
  });

  it('reads a line and column after a name', () => {
    expect(listed('LICENSE:12:5: unexpected')).toEqual([
      ['LICENSE:12:5', 'LICENSE', '/proj/LICENSE', 12],
    ]);
    expect(listed('my notes.txt:3')).toEqual([
      ['my notes.txt:3', 'my notes.txt', '/proj/my notes.txt', 3],
    ]);
  });

  it('matches names however their accents are encoded', () => {
    expect(listed(`${'Übersicht.md'.normalize('NFC')} edited`).map(([, , p]) => p)).toEqual([
      `/proj/${'Übersicht.md'.normalize('NFD')}`,
    ]);
  });

  it('finds whole, separate names in any text', () => {
    // Random lines of names, their pieces, quotes, marks and spaces (a seeded generator, so a
    // failure can be replayed).
    const parts = [...listing.entries.keys(), ...listing.entries.keys()]
      .flatMap((n) => [n, n.slice(1), n.slice(0, -1)])
      .concat([' ', '  ', "'", '"', '(', ')', '/', ':', ':12', '*', '.', ',', '\t', 'é', '~/']);
    let seed = 42;
    const next = () => (seed = (seed * 1_103_515_245 + 12_345) % 2 ** 31) / 2 ** 31;
    for (let i = 0; i < 2000; i++) {
      const text = Array.from({ length: 1 + Math.floor(next() * 12) }, () =>
        String(parts[Math.floor(next() * parts.length)]),
      ).join('');
      const found = findCandidates(text, listing);
      let end = 0;
      for (const c of found) {
        expect(c.start).toBeGreaterThanOrEqual(end);
        expect(c.end).toBeLessThanOrEqual(text.length);
        expect(c.end).toBeGreaterThan(c.start);
        if (c.entry) expect(listing.entries.get(c.path.normalize('NFC'))).toBe(c.entry);
        end = c.end;
      }
    }
  });

  it('takes paths through a listed folder that the patterns leave alone', () => {
    const found = (text: string) =>
      findCandidates(text, listing).map((c) => [c.path, c.base ?? null, c.line, candidatePath(c)]);
    // `ls -d tests/*`, `git status`: one slash and no extension.
    expect(found('modified:   tests/fixture')).toEqual([
      ['tests/fixture', '/proj', undefined, '/proj/tests/fixture'],
    ]);
    expect(found('tests/fixture:12: oops')).toEqual([
      ['tests/fixture', '/proj', 12, '/proj/tests/fixture'],
    ]);
    // Not through a word that is not a listed folder, nor through a file.
    expect(found('and/or LICENSE/x')).toEqual([]);
    // A folder written with a slash after it is that folder.
    expect(found('tests/')).toEqual([['tests', null, undefined, '/proj/tests']]);
  });

  it('makes a path from a listed folder absolute on its machine', () => {
    expect(candidatePath({ start: 0, end: 1, path: 'a/b', base: '/' })).toBe('/a/b');
    expect(candidatePath({ start: 0, end: 1, path: 'a/b', base: 'C:\\proj\\' })).toBe(
      'C:\\proj\\a\\b',
    );
    expect(candidatePath({ start: 0, end: 1, path: 'a.md' })).toBe('a.md');
  });

  it('leaves the patterns in charge where they match', () => {
    // A path and a Python traceback are still found as before; the listing adds the rest.
    expect(listed('tests/unit.rs LICENSE').map(([t, p, e]) => [t, p, e])).toEqual([
      ['tests/unit.rs', 'tests/unit.rs', null],
      ['LICENSE', 'LICENSE', '/proj/LICENSE'],
    ]);
    // A bare name that is listed is known to exist; one that is not is still looked up.
    expect(listed('package.json other.json').map(([t, , e]) => [t, e])).toEqual([
      ['package.json', '/proj/package.json'],
      ['other.json', null],
    ]);
  });
});

describe('tw reports', () => {
  const nonce = 'abcdef0123456789abcd';
  it('reads what the shell scripts send', () => {
    expect(parseOpenReport(`${nonce};open;/tmp/tw\\x3bdir;a\\x3bb\\\\c.txt;n.md:3`, nonce)).toEqual(
      {
        cmd: 'open',
        cwd: '/tmp/tw;dir',
        paths: ['a;b\\c.txt', 'n.md:3'],
      },
    );
    expect(parseOpenReport(`${nonce};diff;/x;a;b`, nonce)?.paths).toEqual(['a', 'b']);
    // `tw --wait`: the marker comes first.
    expect(parseOpenReport(`${nonce};wait;/x;/tmp/termwire-wait-abcdefgh12;MSG`, nonce)).toEqual({
      cmd: 'wait',
      cwd: '/x',
      paths: ['/tmp/termwire-wait-abcdefgh12', 'MSG'],
    });
  });

  it('ignores reports without the session nonce or with unknown commands', () => {
    expect(parseOpenReport(`wrong;open;/x;a`, nonce)).toBeNull();
    expect(parseOpenReport(`${nonce};rm;/x;a`, nonce)).toBeNull();
    expect(parseOpenReport(`${nonce};open;/x;a`, null)).toBeNull();
  });
});

describe("where a terminal's files are", () => {
  const container = {
    place: { type: 'host' as const, hostId: 'h1' },
    container: {
      runtime: 'docker' as const,
      target: 'web',
      label: 'web',
      sudo: false,
      context: null,
      namespace: null,
      container: null,
      workload: null,
      user: null,
    },
  };

  it("reads a container shell's files through its session, else the container itself", () => {
    const tab = {
      id: 't',
      kind: 'terminal' as const,
      title: 'web',
      hostId: null,
      protocol: 'container' as const,
      sessionId: 's1',
      status: 'connected' as const,
      unread: false,
      container: { ...container, action: { type: 'shell' as const, shell: null } },
    };
    expect(sourcesOf(tab)).toEqual([
      { type: 'session', sessionId: 's1' },
      { type: 'container', ...container },
    ]);
    expect(sourcesOf({ ...tab, sessionId: null })).toEqual([{ type: 'container', ...container }]);
  });
});
