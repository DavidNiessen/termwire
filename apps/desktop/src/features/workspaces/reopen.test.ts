// SPDX-License-Identifier: GPL-3.0-or-later
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { clearTabs, closedKey, useApp, type ExplorerTab, type TerminalTab } from '@/stores/app';

import { setShownDir } from '../sftp/store';
import { keepClosedOutput, MAX_KEPT, takeClosedOutput } from '../terminal/closedOutput';
import { setTerminalCwd } from '../terminal/cwdStore';
import type { SavedLog } from '../terminal/savedLog';
import { closedKeys, offerUndo, recordClosing, reopenClosed, watchClosed } from './reopen';

interface Toast {
  text: string;
  options: { id?: string; duration?: number; action?: { label: string; onClick: () => void } };
}
const toasts: Toast[] = [];
const dismissed: string[] = [];
vi.mock('sonner', () => ({
  toast: Object.assign(
    (text: string, options: Toast['options']) => toasts.push({ text, options }),
    {
      dismiss: (id: string) => dismissed.push(id),
    },
  ),
}));
vi.mock('@/lib/i18n', () => ({
  default: { t: (key: string, opts?: object) => `${key} ${JSON.stringify(opts ?? {})}` },
}));

function term(id: string, extra: Partial<TerminalTab> = {}): TerminalTab {
  return {
    id,
    kind: 'terminal',
    title: id,
    hostId: null,
    protocol: 'local',
    sessionId: `s-${id}`,
    status: 'connected',
    unread: false,
    ...extra,
  };
}

const log = (lines: number): SavedLog => ({
  version: 1,
  savedAt: 1,
  cards: [
    {
      key: 1,
      blockId: null,
      kind: 'text',
      command: '',
      cwd: null,
      exit: null,
      startedAt: null,
      finishedAt: null,
      prompt: [],
      output: Array.from({ length: lines }, () => ({ runs: [{ text: 'x', style: {} }] })),
      outputText: '',
    },
  ],
});

beforeEach(() => {
  clearTabs();
  toasts.length = 0;
  dismissed.length = 0;
});

describe('what is remembered of a closing pane', () => {
  it('keeps the folder a local shell and a file explorer are in', () => {
    const local = term('t', { cwd: '/start' });
    setTerminalCwd('t', '/now');
    expect(recordClosing(local)).toMatchObject({ cwd: '/now' });
    // A shell on a host reconnects at the host's home folder.
    const ssh = term('s', { protocol: 'ssh', hostId: 'h' });
    setTerminalCwd('s', '/srv');
    expect(recordClosing(ssh)).toBe(ssh);

    const files: ExplorerTab = {
      id: 'f',
      kind: 'explorer',
      title: 'f',
      place: { kind: 'remote', hostId: 'h', path: null },
    };
    setShownDir('f', files.place, '/home/deploy/logs');
    expect(recordClosing(files)).toMatchObject({
      place: { kind: 'remote', hostId: 'h', path: '/home/deploy/logs' },
    });
  });

  it('is what the store remembers while watching', () => {
    const stop = watchClosed();
    useApp.getState().openTab(term('t'));
    setTerminalCwd('t', '/work');
    useApp.getState().closeTab('t');
    const [item] = useApp.getState().closedTabs;
    expect(item?.kind === 'tab' && item.tab).toMatchObject({ cwd: '/work' });
    stop();
  });
});

describe('undo', () => {
  it('offers to undo a close and brings it back', () => {
    const s = useApp.getState();
    s.openTab(term('a'));
    s.openTab(term('b'));
    const before = closedKeys();
    s.closeTab('b');
    offerUndo(before);
    expect(toasts).toHaveLength(1);
    const [toast] = toasts;
    expect(toast?.text).toBe('tabs.closedTab {"title":"b"}');
    expect(toast?.options).toMatchObject({
      id: 'reopen-closed',
      action: { label: 'tabs.undo {}' },
    });
    toast?.options.action?.onClick();
    expect(useApp.getState().tabs.map((t) => t.title)).toEqual(['a', 'b']);
    expect(useApp.getState().closedTabs).toEqual([]);
  });

  it('undoes closing several tabs at once, and says nothing when nothing was remembered', () => {
    const s = useApp.getState();
    for (const id of ['a', 'b', 'c', 'd']) s.openTab(term(id));
    const before = closedKeys();
    for (const id of ['a', 'c', 'd']) s.closeTab(id);
    offerUndo(before);
    expect(toasts[0]?.text).toBe('tabs.closedMany {"count":3}');
    toasts[0]?.options.action?.onClick();
    expect(useApp.getState().tabs.map((t) => t.title)).toEqual(['a', 'b', 'c', 'd']);

    toasts.length = 0;
    offerUndo(closedKeys());
    expect(toasts).toEqual([]);
  });

  it('takes the toast away once what it offers came back another way', () => {
    const s = useApp.getState();
    s.openTab(term('a'));
    s.splitPane('a', 'right', term('b'), 'w');
    const before = closedKeys();
    s.closePane('w', 'b');
    offerUndo(before);
    expect(toasts[0]?.text).toBe('tabs.closedPane {"title":"b"}');
    expect(reopenClosed()).toBe(true);
    expect(dismissed).toEqual(['reopen-closed']);
    expect(reopenClosed()).toBe(false);
  });
});

describe('the output of closed terminals', () => {
  it('is kept while the terminal is remembered, and taken once', () => {
    const s = useApp.getState();
    s.openTab(term('a'));
    // Not remembered (still open): not kept.
    keepClosedOutput('a', log(3));
    expect(takeClosedOutput('a')).toBeUndefined();
    s.closeTab('a');
    keepClosedOutput('a', log(3));
    // Reopened: kept until the new tab shows it.
    expect(reopenClosed(closedKey(useApp.getState().closedTabs[0] ?? never()))).toBe(true);
    expect(useApp.getState().tabs[0]).toMatchObject({ log: 'a' });
    expect(takeClosedOutput('a')?.cards[0]?.output).toHaveLength(3);
    expect(takeClosedOutput('a')).toBeUndefined();
  });

  it('is forgotten with the history (locking the vault) and kept for the newest only', () => {
    const s = useApp.getState();
    for (let i = 0; i <= MAX_KEPT; i++) {
      const id = `t${String(i)}`;
      s.openTab(term(id));
      s.closeTab(id);
      keepClosedOutput(id, log(1));
    }
    expect(takeClosedOutput('t0')).toBeUndefined();
    s.openTab(term('x'));
    s.closeTab('x');
    keepClosedOutput('x', log(1));
    clearTabs();
    expect(takeClosedOutput('x')).toBeUndefined();
    expect(takeClosedOutput(`t${String(MAX_KEPT)}`)).toBeUndefined();
  });
});

function never(): never {
  throw new Error('missing');
}
