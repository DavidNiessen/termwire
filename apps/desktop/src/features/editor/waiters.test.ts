// SPDX-License-Identifier: GPL-3.0-or-later
import { beforeEach, describe, expect, it, vi } from 'vitest';

const removed: [unknown, string][] = [];
vi.mock('@/lib/ipc', () => ({
  commands: {
    fsRemove: (source: unknown, path: string) => {
      removed.push([source, path]);
      return Promise.resolve(null);
    },
  },
}));

const { isMarker, releaseAll, useWaiting, waitForClose } = await import('./waiters');
const { docKey, useEditor } = await import('./store');

const local = { type: 'local' as const };
const marker = '/tmp/termwire-wait-abcdefgh12';

function open(path: string) {
  const id = docKey({ source: local, path });
  useEditor.setState((s) => ({ docs: { ...s.docs, [id]: { id } as never } }));
  return id;
}
function close(id: string) {
  useEditor.setState((s) => ({
    docs: Object.fromEntries(Object.entries(s.docs).filter(([k]) => k !== id)),
  }));
}

describe('programs waiting for files', () => {
  beforeEach(() => {
    removed.length = 0;
    releaseAll();
    removed.length = 0;
    useEditor.setState({ docs: {} });
  });

  it('recognises only marker names', () => {
    expect(isMarker(marker)).toBe(true);
    expect(isMarker('C:\\Temp\\termwire-wait-0123456789abcdef')).toBe(true);
    expect(isMarker('/home/you/.bashrc')).toBe(false);
    expect(isMarker('/tmp/termwire-wait-x')).toBe(false);
    expect(isMarker('/tmp/termwire-wait-abcdefgh12/../../etc/passwd')).toBe(false);
  });

  it('deletes the marker once every file is closed', async () => {
    const a = open('/w/a.txt');
    const b = open('/w/b.txt');
    waitForClose(local, marker, ['/w/a.txt', '/w/b.txt']);
    expect(useWaiting.getState().waiting).toEqual({ [a]: true, [b]: true });
    close(a);
    await Promise.resolve();
    expect(removed).toEqual([]);
    close(b);
    expect(removed).toEqual([[local, marker]]);
    expect(useWaiting.getState().waiting).toEqual({});
  });

  it('lets go at once without files, and on lock', () => {
    waitForClose(local, marker, []);
    expect(removed).toEqual([[local, marker]]);
    open('/w/c.txt');
    waitForClose(local, '/tmp/termwire-wait-zzzzzzzz99', ['/w/c.txt']);
    releaseAll();
    expect(removed.at(-1)).toEqual([local, '/tmp/termwire-wait-zzzzzzzz99']);
  });

  it('never deletes anything that is not a marker', () => {
    open('/w/d.txt');
    waitForClose(local, '/home/you/notes.md', ['/w/d.txt']);
    releaseAll();
    expect(removed).toEqual([]);
  });
});
