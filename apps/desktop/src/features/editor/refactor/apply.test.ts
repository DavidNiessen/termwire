// SPDX-License-Identifier: GPL-3.0-or-later
import { beforeEach, describe, expect, it, vi } from 'vitest';

/** Files on disk: text, encoding and a version that changes with every write. */
const disk = new Map<string, { text: string; encoding: string; version: number }>();
const writes: string[] = [];
let reading = 0;
let mostReading = 0;
const changed: string[][] = [];

vi.mock('@/lib/ipc', () => ({
  commands: {
    fsReadText: async (_source: unknown, path: string) => {
      reading++;
      mostReading = Math.max(mostReading, reading);
      await new Promise((r) => setTimeout(r, 1));
      reading--;
      const f = disk.get(path);
      if (!f) throw new Error(`no ${path}`);
      return {
        path,
        text: f.text,
        encoding: f.encoding,
        binary: false,
        tooLarge: false,
        version: String(f.version),
      };
    },
    fsStat: (_s: unknown, path: string) =>
      disk.has(path) ? Promise.resolve({}) : Promise.reject(new Error('missing')),
  },
}));

vi.mock('../documents', () => ({
  followMove: () => Promise.resolve(),
  modelOf: () => null,
  saveDoc: () => Promise.resolve(true),
  whenLoaded: () => Promise.resolve(),
  writeText: (
    ref: { path: string },
    text: string,
    encoding: string,
    mode: { type: string; version?: string },
  ) => {
    const f = disk.get(ref.path);
    if (mode.type === 'unchanged' && String(f?.version) !== mode.version) {
      return Promise.reject(
        Object.assign(new Error(`${ref.path} changed on disk`), { code: 'conflict' }),
      );
    }
    disk.set(ref.path, { text, encoding, version: (f?.version ?? 0) + 1 });
    writes.push(ref.path);
    return Promise.resolve({ size: text.length, modified: null, version: 'x' });
  },
}));
vi.mock('../lsp/manager', () => ({
  notifyFilesChanged: (uris: string[]) => changed.push([...uris]),
}));
vi.mock('../../files/actions', () => ({ refreshFiles: () => Promise.resolve() }));
vi.mock('../store', () => ({
  docKey: (ref: { path: string }) => `local:${ref.path}`,
  openDocIds: () => new Set(),
  useEditor: { getState: () => ({ docs: {} }) },
}));
vi.mock('../monaco/loader', () => ({
  monacoIfLoaded: () => ({
    Uri: {
      parse: (s: string) => ({ scheme: 'file', path: s.replace('file://', '') }),
      file: (p: string) => ({ toString: () => `file://${p}` }),
    },
  }),
}));
vi.mock('../fileUri', () => ({ localPathOf: (u: { path: string }) => u.path }));

const { applySteps, undoApplied } = await import('./apply');

const rename = (line: number, from: number, to: number, newText: string) => ({
  range: { start: { line, character: from }, end: { line, character: to } },
  newText,
});

beforeEach(() => {
  disk.clear();
  writes.length = 0;
  changed.length = 0;
  mostReading = 0;
});

describe('applying a rename to files that are not open', () => {
  it('changes them on disk, many at once, and tells the servers', async () => {
    const steps = Array.from({ length: 40 }, (_, i) => {
      disk.set(`/p/C${String(i)}.kt`, {
        text: 'fun f() =\r\n  old()\r\n',
        encoding: 'utf8bom',
        version: 1,
      });
      return {
        kind: 'edit' as const,
        uri: `file:///p/C${String(i)}.kt`,
        edits: [rename(1, 2, 5, 'renamed')],
      };
    });
    const progress: number[] = [];
    const applied = await applySteps(steps, (done) => progress.push(done));
    expect(applied.error).toBeNull();
    expect(applied).toMatchObject({ files: 40, edits: 40, undoable: true });
    expect(disk.get('/p/C7.kt')).toMatchObject({
      text: 'fun f() =\r\n  renamed()\r\n',
      encoding: 'utf8bom',
    });
    expect(mostReading).toBeGreaterThan(1);
    expect(mostReading).toBeLessThanOrEqual(16);
    expect(progress.at(-1)).toBe(40);
    expect(changed).toHaveLength(1);
    expect(changed[0]).toHaveLength(40);

    expect(await undoApplied(applied)).toEqual([]);
    expect(disk.get('/p/C7.kt')?.text).toBe('fun f() =\r\n  old()\r\n');
    expect(changed).toHaveLength(2);
  });

  it('leaves a file changed since alone when undoing', async () => {
    disk.set('/p/A.kt', { text: 'old', encoding: 'utf8', version: 1 });
    const applied = await applySteps([
      { kind: 'edit', uri: 'file:///p/A.kt', edits: [rename(0, 0, 3, 'new')] },
    ]);
    disk.set('/p/A.kt', { text: 'new, edited', encoding: 'utf8', version: 9 });
    expect(await undoApplied(applied)).toEqual(['/p/A.kt']);
    expect(disk.get('/p/A.kt')?.text).toBe('new, edited');
  });

  it('stops before the file operations after a failed edit', async () => {
    disk.set('/p/A.kt', { text: 'old', encoding: 'utf8', version: 1 });
    const applied = await applySteps([
      { kind: 'edit', uri: 'file:///p/Gone.kt', edits: [rename(0, 0, 3, 'new')] },
      { kind: 'edit', uri: 'file:///p/A.kt', edits: [rename(0, 0, 3, 'new')] },
      { kind: 'delete', uri: 'file:///p/A.kt' },
    ]);
    expect(applied.error).toContain('/p/Gone.kt');
    expect(disk.has('/p/A.kt')).toBe(true);
  });

  it('applies the edits of one file in order', async () => {
    disk.set('/p/A.kt', { text: 'abc', encoding: 'utf8', version: 1 });
    const applied = await applySteps([
      { kind: 'edit', uri: 'file:///p/A.kt', edits: [rename(0, 0, 1, 'x')] },
      { kind: 'edit', uri: 'file:///p/A.kt', edits: [rename(0, 1, 2, 'y')] },
    ]);
    expect(applied.error).toBeNull();
    expect(disk.get('/p/A.kt')?.text).toBe('xyc');
  });
});
