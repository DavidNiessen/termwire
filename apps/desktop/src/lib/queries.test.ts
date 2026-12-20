// SPDX-License-Identifier: GPL-3.0-or-later
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import { createElement, type ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const stored = new Map<string, unknown>();
const getSettings = vi.fn<(name: string) => Promise<unknown>>();
const saveSettings = vi.fn<(name: string, value: unknown) => Promise<void>>();

vi.mock('./ipc', () => ({
  commands: {
    getSettings: (name: string) => getSettings(name),
    saveSettings: (name: string, value: unknown) => saveSettings(name, value),
  },
  errorMessage: (e: unknown) => String(e),
  onRunbookRun: () => Promise.resolve(() => undefined),
  onVaultChanged: () => Promise.resolve(() => undefined),
}));
vi.mock('sonner', () => ({ toast: { error: vi.fn() } }));

const { changedQueries, useSettings } = await import('./queries');

interface Prefs {
  a: number;
  b: number;
  c: number;
}
const DEFAULTS: Prefs = { a: 0, b: 0, c: 0 };

function setup() {
  const qc = new QueryClient({
    defaultOptions: { queries: { staleTime: Infinity, retry: false } },
  });
  const wrapper = ({ children }: { children: ReactNode }) =>
    createElement(QueryClientProvider, { client: qc }, children);
  return renderHook(() => useSettings<Prefs>('prefs', DEFAULTS), { wrapper });
}

beforeEach(() => {
  stored.clear();
  stored.set('prefs', { a: 1, b: 2, c: 3 });
  getSettings.mockReset();
  getSettings.mockImplementation((name) => Promise.resolve(stored.get(name) ?? null));
  saveSettings.mockReset();
  saveSettings.mockImplementation((name, value) => {
    stored.set(name, value);
    return Promise.resolve();
  });
});

describe('settings documents', () => {
  it('merges a change made while loading into the stored document, not the defaults', async () => {
    let release: () => void = () => undefined;
    getSettings.mockImplementationOnce(
      (name) =>
        new Promise((resolve) => {
          release = () => resolve(stored.get(name));
        }),
    );
    const hook = setup();
    expect(hook.result.current.loading).toBe(true);
    act(() => hook.result.current.update({ a: 10 }));
    act(() => release());
    await waitFor(() => expect(saveSettings).toHaveBeenCalledOnce());
    expect(stored.get('prefs')).toEqual({ a: 10, b: 2, c: 3 });
  });

  it('keeps both of two changes made at once', async () => {
    const hook = setup();
    await waitFor(() => expect(hook.result.current.loading).toBe(false));
    act(() => {
      hook.result.current.update({ a: 10 });
      hook.result.current.update({ b: 20 });
    });
    await waitFor(() => expect(saveSettings).toHaveBeenCalledTimes(2));
    expect(stored.get('prefs')).toEqual({ a: 10, b: 20, c: 3 });
    expect(hook.result.current.settings).toEqual({ a: 10, b: 20, c: 3 });
  });

  it('shows what is stored again when a save fails', async () => {
    const hook = setup();
    await waitFor(() => expect(hook.result.current.loading).toBe(false));
    saveSettings.mockRejectedValueOnce(new Error('disk full'));
    act(() => hook.result.current.update({ c: 30 }));
    await waitFor(() => expect(saveSettings).toHaveBeenCalledOnce());
    await waitFor(() => expect(hook.result.current.settings).toEqual({ a: 1, b: 2, c: 3 }));
  });

  it('saves nothing when the document cannot be read', async () => {
    getSettings.mockRejectedValue(new Error('locked'));
    const hook = setup();
    act(() => hook.result.current.update({ a: 10 }));
    await waitFor(() => expect(getSettings).toHaveBeenCalledTimes(2));
    await new Promise((r) => setTimeout(r, 10));
    expect(saveSettings).not.toHaveBeenCalled();
  });
});

describe('changedQueries', () => {
  it('refreshes only the settings document that changed', () => {
    expect(changedQueries({ kind: 'settings', name: 'tabs' })).toEqual({
      queryKey: ['settings', 'tabs'],
    });
    // Without a name, any document may have changed.
    expect(changedQueries({ kind: 'settings' })).toEqual({ queryKey: ['settings'] });
  });

  it('refreshes the lists of a kind, and everything for a kind it does not know', () => {
    expect(changedQueries({ kind: 'host' })).toEqual({ queryKey: ['hosts'] });
    expect(changedQueries({ kind: 'somethingNew' })).toBeUndefined();
  });
});
