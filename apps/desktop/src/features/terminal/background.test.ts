// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, it } from 'vitest';

import type { Tab, TerminalTab } from '@/stores/app';

import { backgroundName, sortBackground, tabShowing, type BackgroundTerminal } from './background';

const bg = (id: string, extra: Partial<BackgroundTerminal> = {}): BackgroundTerminal => ({
  id,
  label: 'zsh',
  profileId: null,
  shell: 'zsh',
  title: null,
  cwd: null,
  running: null,
  startedAt: 0,
  attached: false,
  older: false,
  ...extra,
});

describe('background terminals', () => {
  it('are called by what runs in them, their title or their profile', () => {
    expect(backgroundName(bg('a', { running: 'npm run dev', title: 'x' }))).toBe('npm run dev');
    expect(backgroundName(bg('a', { title: 'vim notes.md' }))).toBe('vim notes.md');
    expect(backgroundName(bg('a', { title: '  ' }))).toBe('zsh');
    expect(backgroundName(bg('a', { label: '', shell: null }))).toBe('');
  });

  it("list the newest first, an earlier version's last", () => {
    const list = [
      bg('old', { startedAt: 1 }),
      bg('earlier', { startedAt: 9, older: true }),
      bg('new', { startedAt: 5 }),
      bg('unknown', { startedAt: null }),
    ];
    expect(sortBackground(list).map((b) => b.id)).toEqual(['new', 'old', 'unknown', 'earlier']);
  });

  it('know the local tab that shows them', () => {
    const tab = (id: string, extra: Partial<TerminalTab>): TerminalTab => ({
      id,
      kind: 'terminal',
      title: id,
      hostId: null,
      protocol: 'local',
      sessionId: null,
      status: 'connected',
      unread: false,
      ...extra,
    });
    const tabs: Tab[] = [
      tab('ssh', { protocol: 'ssh', hosted: 'h1' }),
      tab('pane', { hosted: 'h1', workspace: 'ws' }),
    ];
    expect(tabShowing(tabs, 'h1')?.id).toBe('pane');
    expect(tabShowing(tabs, 'h2')).toBeNull();
  });
});
