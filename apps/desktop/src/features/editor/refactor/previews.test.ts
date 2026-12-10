// SPDX-License-Identifier: GPL-3.0-or-later
import { beforeEach, describe, expect, it, vi } from 'vitest';

const calls: { path: string; lines: number[] }[][] = [];
const disk = new Map<string, string[]>();

vi.mock('@/lib/ipc', () => ({
  commands: {
    fsReadLines: (requests: { path: string; lines: number[] }[]) => {
      calls.push(requests);
      return Promise.resolve(
        requests.map(({ path, lines }) =>
          disk.has(path)
            ? { path, lines: lines.map((n) => disk.get(path)?.[n] ?? null), error: null }
            : { path, lines: [], error: 'not found' },
        ),
      );
    },
  },
}));

const models = new Map<string, string[]>();
vi.mock('../monaco/loader', () => ({
  monacoIfLoaded: () => ({
    Uri: {
      parse: (s: string) => {
        const scheme = s.slice(0, s.indexOf(':'));
        return { scheme, path: s.replace(/^file:\/\//, ''), toString: () => s };
      },
    },
    editor: {
      getModel: (uri: { toString(): string }) => {
        const lines = models.get(uri.toString());
        return lines
          ? {
              isDisposed: () => false,
              getLineCount: () => lines.length,
              getLineContent: (n: number) => lines[n - 1],
            }
          : null;
      },
    },
  }),
}));
vi.mock('../fileUri', () => ({ localPathOf: (uri: { path: string }) => uri.path }));

const { previewInLine, previewPlaces } = await import('./previews');

const at = (line: number, from: number, to: number) => ({
  start: { line, character: from },
  end: { line, character: to },
});

beforeEach(() => {
  calls.length = 0;
  disk.clear();
  models.clear();
});

describe('previews of places', () => {
  it('marks the range in its line', () => {
    expect(previewInLine('  val x = foo(1)', at(4, 10, 13))).toMatchObject({
      line: 5,
      match: 'foo',
    });
  });

  it('reads the lines of every file not open in one call and keeps the order', async () => {
    disk.set('/p/A.kt', ['package p', 'fun a() = b()']);
    disk.set('/p/B.kt', ['package p', '', 'fun b() = 1']);
    models.set('file:///p/C.kt', ['val c = b() // unsaved']);
    const out = await previewPlaces([
      { uri: 'file:///p/B.kt', range: at(2, 4, 5) },
      { uri: 'file:///p/A.kt', range: at(1, 10, 11) },
      { uri: 'file:///p/C.kt', range: at(0, 8, 9) },
      { uri: 'file:///p/Gone.kt', range: at(0, 0, 1) },
      { uri: 'jar:///x.jar!/D.kt', range: at(0, 0, 1) },
    ]);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.map((r) => r.path).sort()).toEqual(['/p/A.kt', '/p/B.kt', '/p/Gone.kt']);
    expect(out.map((p) => p?.match ?? null)).toEqual(['b', 'b', 'b', null, null]);
    expect(out[2]?.after).toBe('() // unsaved');
  });
});
