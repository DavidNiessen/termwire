// SPDX-License-Identifier: GPL-3.0-or-later
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { HistoryPopup, historyHeight, historyPlacement } from './HistoryPopup';
import type { SessionCommand } from './historyRank';

vi.mock('@/lib/ipc', () => ({
  commands: {
    historyList: vi.fn(() => Promise.resolve([])),
    historyRemove: vi.fn(() => Promise.resolve(null)),
    platformInfo: vi.fn(() => new Promise(() => undefined)),
  },
}));

describe('history popup size', () => {
  it('is eight rows tall at most, and never more than 40% of the pane', () => {
    // Eight rows of 30 px with the header, the list's padding and the hint line.
    expect(historyHeight(2000)).toBe(8 * 30 + 69);
    expect(historyHeight(600)).toBe(240);
    // Three rows at least.
    expect(historyHeight(200)).toBe(3 * 30 + 69);
  });

  it('opens above a prompt at the bottom, no taller than its cap or the room there', () => {
    const pane = { width: 1000, height: 700 };
    const low = historyPlacement({ left: 10, top: 660, bottom: 680 }, pane);
    expect(low.above).toBe(true);
    expect(low.maxHeight).toBe(280);
    // A prompt near the top: below it, as tall as the room there allows.
    const high = historyPlacement({ left: 10, top: 20, bottom: 40 }, pane);
    expect(high.above).toBe(false);
    expect(high.maxHeight).toBe(280);
    const cramped = historyPlacement(
      { left: 10, top: 200, bottom: 220 },
      { width: 1000, height: 300 },
    );
    expect(cramped.maxHeight).toBe(3 * 30 + 69);
  });
});

/** The session's commands, oldest first: `git status` is the most recent. */
const SESSION: SessionCommand[] = ['make', 'ls -la', 'git status'].map((command, i) => ({
  command,
  exit: 0,
  cwd: null,
  at: 1000 + i,
}));

/**
 * The popup above a prompt at the bottom of the pane (↑ goes to older commands), once the
 * stored history has loaded.
 */
async function setup({ preview }: { preview: boolean }) {
  const props = {
    onPreview: preview ? vi.fn() : undefined,
    onInsert: vi.fn(),
    onRun: vi.fn(),
    onCancel: vi.fn(),
    onClose: vi.fn(),
  };
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <HistoryPopup
        hostId={null}
        session={SESSION}
        cwd={null}
        initialQuery=""
        placement={{ left: 0, top: 400, above: true, maxHeight: 300 }}
        {...props}
      />
    </QueryClientProvider>,
  );
  // The count shows in place of `…` once the stored history is there.
  await screen.findByText('terminal.history.count');
  const filter = screen.getByRole('combobox');
  const press = (key: string, init: KeyboardEventInit = {}) => {
    fireEvent.keyDown(filter, { key, ...init });
  };
  return { ...props, filter, press };
}

describe('history popup opened with ↑', () => {
  it('shows the most recent command on the prompt at once, then the one chosen', async () => {
    const { onPreview, press } = await setup({ preview: true });
    expect(onPreview).toHaveBeenLastCalledWith('git status');
    press('ArrowUp');
    expect(onPreview).toHaveBeenLastCalledWith('ls -la');
    press('ArrowUp');
    expect(onPreview).toHaveBeenLastCalledWith('make');
    press('ArrowDown');
    expect(onPreview).toHaveBeenLastCalledWith('ls -la');
  });

  it('shows the best match of the filter, and none when nothing matches', async () => {
    const { onPreview, filter } = await setup({ preview: true });
    expect(onPreview).toHaveBeenLastCalledWith('git status');
    fireEvent.change(filter, { target: { value: 'ls' } });
    expect(onPreview).toHaveBeenLastCalledWith('ls -la');
    fireEvent.change(filter, { target: { value: 'zzz' } });
    expect(onPreview).toHaveBeenLastCalledWith(null);
  });

  it('runs the chosen command on Enter', async () => {
    const { onRun, onInsert, press } = await setup({ preview: true });
    press('ArrowUp');
    press('Enter');
    expect(onRun).toHaveBeenCalledWith('ls -la');
    expect(onInsert).not.toHaveBeenCalled();
  });

  it('keeps the chosen command on the prompt on Tab', async () => {
    const { onRun, onInsert, press } = await setup({ preview: true });
    press('Tab');
    expect(onInsert).toHaveBeenCalledWith('git status');
    expect(onRun).not.toHaveBeenCalled();
  });

  it('puts the prompt back on Esc and on ↓ past the newest command', async () => {
    const popup = await setup({ preview: true });
    popup.press('Escape');
    expect(popup.onCancel).toHaveBeenCalledTimes(1);
    popup.press('ArrowDown');
    expect(popup.onCancel).toHaveBeenCalledTimes(2);
    expect(popup.onClose).not.toHaveBeenCalled();
  });

  it('leaves the prompt as it is when it loses the focus', async () => {
    const { onCancel, onClose, filter } = await setup({ preview: true });
    fireEvent.blur(filter);
    expect(onClose).toHaveBeenCalled();
    expect(onCancel).not.toHaveBeenCalled();
  });
});

describe('history popup opened with Ctrl+R', () => {
  it('puts the chosen command on the prompt on Enter or Tab, and runs it on Mod+Enter', async () => {
    const { onInsert, onRun, press } = await setup({ preview: false });
    press('Enter');
    expect(onInsert).toHaveBeenLastCalledWith('git status');
    press('ArrowUp');
    press('Tab');
    expect(onInsert).toHaveBeenLastCalledWith('ls -la');
    press('Enter', { ctrlKey: true });
    expect(onRun).toHaveBeenCalledWith('ls -la');
  });

  it('leaves the prompt as it was on Esc', async () => {
    const { onCancel, press } = await setup({ preview: false });
    press('Escape');
    expect(onCancel).toHaveBeenCalled();
  });
});
