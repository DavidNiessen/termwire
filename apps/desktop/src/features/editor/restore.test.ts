// SPDX-License-Identifier: GPL-3.0-or-later
import { beforeEach, describe, expect, it } from 'vitest';

import { useApp } from '@/stores/app';

import { ensureDoc } from './documents';
import { openEditorTab } from './open';
import { migrateEditor, restoreFiles, snapshotFiles } from './restore';
import { resetEditor, showDoc, useEditor } from './store';

const local = { type: 'local' as const };
const at = (path: string) => ({ source: local, path });

describe('restoring editor tabs', () => {
  beforeEach(() => {
    resetEditor();
    useApp.setState({ tabs: [], activeTab: 'vault' });
  });

  it('round-trips the folder, the files and the shown one, leaving sessions out', () => {
    const id = openEditorTab(at('/p'));
    const a = ensureDoc(at('/p/a.ts'), undefined, true);
    const b = ensureDoc(at('/p/b.ts'), undefined, true);
    const s = ensureDoc(
      { source: { type: 'session', sessionId: 'x' }, path: '/tmp/s.txt' },
      undefined,
      true,
    );
    showDoc(id, a, false);
    showDoc(id, s, false);
    showDoc(id, b, false);
    showDoc(id, a, false);
    const snap = snapshotFiles();
    expect(snap.tabs).toHaveLength(1);
    const saved = migrateEditor(snap.tabs[0]);
    expect(saved?.root).toEqual(at('/p'));
    expect(saved?.files.map((r) => r.path)).toEqual(['/p/a.ts', '/p/b.ts']);
    expect(saved?.active).toBe(0);

    resetEditor();
    useApp.setState({ tabs: [], activeTab: 'vault' });
    restoreFiles(snap);
    const tab = useApp.getState().tabs[0];
    expect(tab?.kind).toBe('editor');
    const pane = tab ? useEditor.getState().panes[tab.id] : undefined;
    expect(pane?.docs).toEqual([a, b]);
    expect(pane?.active).toBe(a);
    // Restored files wait to be read until they are shown.
    expect(useEditor.getState().docs[b]?.state).toBe('loading');
    expect(useApp.getState().activeTab).toBe('vault');
  });

  it('merges the editor groups that older versions saved into one pane', () => {
    const legacy = {
      title: 'site',
      root: at('/p'),
      groups: [
        [at('/p/a.ts'), at('/p/b.ts')],
        [at('/p/b.ts'), at('/p/c.ts')],
      ],
      active: [1, 0],
    };
    const saved = migrateEditor(legacy);
    expect(saved?.files.map((r) => r.path)).toEqual(['/p/a.ts', '/p/b.ts', '/p/c.ts']);
    // The first group's shown file stays shown.
    expect(saved?.active).toBe(1);

    restoreFiles({ tabs: [legacy] });
    const tab = useApp.getState().tabs[0];
    const pane = tab ? useEditor.getState().panes[tab.id] : undefined;
    expect(pane?.docs).toHaveLength(3);
    expect(tab?.kind === 'editor' ? tab.root : null).toEqual(at('/p'));
  });

  it('skips saved editors without files and malformed entries', () => {
    expect(migrateEditor(null)).toBeNull();
    expect(migrateEditor({ title: 'x' })).toBeNull();
    restoreFiles({ tabs: [{ title: 'empty', root: null, groups: [[]], active: [-1] }, 42] });
    expect(useApp.getState().tabs).toEqual([]);
  });
});
