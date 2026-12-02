// SPDX-License-Identifier: GPL-3.0-or-later
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useApp } from '@/stores/app';

import { useDnd } from './dnd';
import { handleOsDragEvent } from './osDrop';

// vi.mock calls are hoisted above the imports.
const { copyInto } = vi.hoisted(() => ({
  copyInto: vi.fn((..._args: unknown[]) => Promise.resolve(true)),
}));
vi.mock('./actions', () => ({ copyInto }));
vi.mock('@tauri-apps/api/webview', () => ({ getCurrentWebview: vi.fn() }));

const remote = { kind: 'remote', hostId: 'h1', path: '/home/deploy' } as const;
const pos = (x: number, y: number) => ({ x, y }) as never;
const R = { paneId: 'right' } as const;

/** A split of a file explorer on this device and one on `right` (gone: `null`). */
function explorer(right: typeof remote | null) {
  useApp.setState({
    tabs: [
      {
        id: 'left',
        kind: 'explorer',
        title: 'Files',
        place: { kind: 'local', path: 'C:\\Users\\me' },
        workspace: 'ws',
      },
      ...(right
        ? [
            {
              id: 'right',
              kind: 'explorer' as const,
              title: 'Files',
              place: right,
              workspace: 'ws',
            },
          ]
        : []),
    ],
    activeTab: 'ws',
  });
}

describe('drops from the operating system', () => {
  beforeEach(() => {
    copyInto.mockClear();
    useDnd.setState({ drag: null, os: null });
    explorer(remote);
    document.body.innerHTML = `
      <div>
        <section id="left" data-explorer-pane="left" data-drop-path="C:\\Users\\me"></section>
        <section id="right" data-explorer-pane="right" data-drop-path="/home/deploy">
          <div id="app" data-drop-path="/home/deploy/app"><span id="app-name">app</span></div>
          <div id="file"><span id="file-name">a.txt</span></div>
        </section>
      </div>`;
  });

  /** Maps CSS-pixel points to elements (jsdom has no layout). */
  const at = (map: Record<string, string>) => {
    document.elementFromPoint = (x: number, y: number) =>
      document.getElementById(map[`${String(x)},${String(y)}`] ?? '') ?? null;
  };

  it('maps the physical drop position to a remote folder row and uploads there', async () => {
    at({ '100,40': 'app-name' });
    const paths = ['C:\\Users\\me\\report.pdf', 'C:\\Users\\me\\Photos'];
    expect(handleOsDragEvent({ type: 'enter', paths, position: pos(200, 80) }, 2)).toBeNull();
    expect(useDnd.getState().os).toEqual({
      paths,
      target: { ...R, path: '/home/deploy/app' },
      op: 'copy',
    });
    await handleOsDragEvent({ type: 'drop', paths, position: pos(200, 80) }, 2);
    expect(copyInto).toHaveBeenCalledWith(
      { kind: 'local', path: null },
      paths,
      remote,
      '/home/deploy/app',
    );
    expect(useDnd.getState().os).toBeNull();
  });

  it('uploads into the folder the pane shows when dropped on a file row', async () => {
    at({ '10,10': 'file-name' });
    await handleOsDragEvent({ type: 'drop', paths: ['/tmp/x.log'], position: pos(10, 10) }, 1);
    expect(copyInto).toHaveBeenCalledWith(
      expect.anything(),
      ['/tmp/x.log'],
      remote,
      '/home/deploy',
    );
  });

  it('tracks the target while hovering and clears it on leave', () => {
    at({ '5,5': 'left', '50,50': 'app' });
    void handleOsDragEvent({ type: 'enter', paths: ['C:\\tmp\\a.txt'], position: pos(5, 5) }, 1);
    expect(useDnd.getState().os?.target?.paneId).toBe('left');
    void handleOsDragEvent({ type: 'over', position: pos(50, 50) }, 1);
    expect(useDnd.getState().os).toMatchObject({
      paths: ['C:\\tmp\\a.txt'],
      target: { ...R, path: '/home/deploy/app' },
    });
    void handleOsDragEvent({ type: 'leave' }, 1);
    expect(useDnd.getState().os).toBeNull();
  });

  it('ignores drops outside the panes, on closed panes and folders into themselves', () => {
    at({ '1,1': 'nowhere', '5,5': 'left' });
    expect(handleOsDragEvent({ type: 'drop', paths: ['/a'], position: pos(1, 1) }, 1)).toBeNull();
    // Dropping C:\Users\me onto the pane that shows it.
    expect(
      handleOsDragEvent({ type: 'drop', paths: ['C:\\Users\\me'], position: pos(5, 5) }, 1),
    ).toBeNull();
    explorer(null);
    at({ '9,9': 'app' });
    expect(handleOsDragEvent({ type: 'drop', paths: ['/a'], position: pos(9, 9) }, 1)).toBeNull();
    expect(copyInto).not.toHaveBeenCalled();
  });
});
