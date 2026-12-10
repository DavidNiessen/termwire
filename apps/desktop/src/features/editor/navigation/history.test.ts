// SPDX-License-Identifier: GPL-3.0-or-later
import type { editor } from 'monaco-editor';
import { beforeEach, describe, expect, it, vi } from 'vitest';

let docs: Record<string, { ref: { source: { type: 'local' }; path: string } | null }> = {};
const opened: string[] = [];
const revealed: string[] = [];

vi.mock('../store', () => ({ useEditor: { getState: () => ({ docs }) } }));
vi.mock('../documents', () => ({
  docOfUri: (uri: { path: string }) => uri.path,
  revealAt: (id: string, line: number) => revealed.push(`${id}:${line}`),
}));
vi.mock('../open', () => ({
  openInEditor: (ref: { path: string; line: number }) => opened.push(`${ref.path}:${ref.line}`),
  openDoc: (id: string) => opened.push(id),
}));

const { clearHistory, historyState, navigateBack, navigateForward, recordJump, spotOf } =
  await import('./history');

/** A fake editor whose cursor is in `path` at `line`. */
function editorAt(path: string, line: number): editor.ICodeEditor {
  return {
    getModel: () => ({ uri: { path } }),
    getPosition: () => ({ lineNumber: line, column: 1 }),
  } as unknown as editor.ICodeEditor;
}

const file = (path: string) => {
  docs[path] = { ref: { source: { type: 'local' }, path } };
};

beforeEach(() => {
  clearHistory();
  docs = {};
  opened.length = 0;
  revealed.length = 0;
});

describe('navigation history', () => {
  it('goes back to where a jump started and forward again', () => {
    file('/a.kt');
    file('/b.kt');
    recordJump(spotOf(editorAt('/a.kt', 3)));
    expect(historyState()).toEqual({ back: true, forward: false });

    navigateBack(editorAt('/b.kt', 10));
    expect(opened).toEqual(['/a.kt:3']);
    expect(historyState()).toEqual({ back: false, forward: true });

    navigateForward(editorAt('/a.kt', 3));
    expect(opened).toEqual(['/a.kt:3', '/b.kt:10']);
    expect(historyState()).toEqual({ back: true, forward: false });
  });

  it('forgets Forward after a new jump and keeps one spot per line', () => {
    file('/a.kt');
    recordJump(spotOf(editorAt('/a.kt', 1)));
    recordJump(spotOf(editorAt('/a.kt', 1)));
    navigateBack(editorAt('/a.kt', 7));
    expect(historyState()).toEqual({ back: false, forward: true });
    recordJump(spotOf(editorAt('/a.kt', 2)));
    expect(historyState()).toEqual({ back: true, forward: false });
  });

  it('skips the spot the cursor is on and documents that are gone', () => {
    docs['library:jar:///x.jar!/A.kt'] = { ref: null };
    file('/a.kt');
    recordJump(spotOf(editorAt('/a.kt', 4)));
    recordJump(spotOf(editorAt('library:jar:///x.jar!/A.kt', 9)));
    docs = Object.fromEntries(Object.entries(docs).filter(([k]) => !k.startsWith('library:')));

    navigateBack(editorAt('/a.kt', 20));
    expect(opened).toEqual(['/a.kt:4']);

    clearHistory();
    file('/c.kt');
    recordJump(spotOf(editorAt('/c.kt', 5)));
    navigateBack(editorAt('/c.kt', 5));
    expect(opened).toEqual(['/a.kt:4']);
  });

  it('opens library sources, which have no file, by their document', () => {
    docs['library:jar:///x.jar!/A.kt'] = { ref: null };
    recordJump(spotOf(editorAt('library:jar:///x.jar!/A.kt', 9)));
    navigateBack(editorAt('/z.kt', 1));
    expect(opened).toEqual(['library:jar:///x.jar!/A.kt']);
    expect(revealed).toEqual(['library:jar:///x.jar!/A.kt:9']);
  });
});
