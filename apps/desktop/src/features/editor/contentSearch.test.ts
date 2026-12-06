// SPDX-License-Identifier: GPL-3.0-or-later
import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type * as Ipc from '@/lib/ipc';
import type { SearchEvent, SearchMatch } from '@/lib/ipc';

/** The searches the hook started, each with the channel its results go to. */
const searches: { pattern: string; send: (ev: SearchEvent) => void }[] = [];

vi.mock('@tauri-apps/api/core', () => ({
  Channel: class {
    onmessage: (ev: unknown) => void = () => undefined;
  },
}));
vi.mock('@/lib/ipc', async (actual) => ({
  ...(await actual<typeof Ipc>()),
  commands: {
    fsSearch: (
      query: { pattern: string },
      _id: string,
      channel: { onmessage: (ev: SearchEvent) => void },
    ) => {
      searches.push({ pattern: query.pattern, send: (ev) => channel.onmessage(ev) });
      return Promise.resolve(null);
    },
    fsSearchCancel: () => Promise.resolve(null),
  },
}));

const { DEFAULT_SEARCH_OPTIONS, useContentSearch } = await import('./SearchPanel');

const root = { source: { type: 'local' as const }, path: '/home/you/site' };

function match(path: string, line: number): SearchMatch {
  return { path, line, column: 3, length: 4, preview: '  accent: red;', previewStart: 2 };
}

const found = (matches: SearchMatch[]): SearchEvent => ({ type: 'matches', matches });
const done: SearchEvent = {
  type: 'done',
  files: 2,
  matches: 0,
  truncated: false,
  cancelled: false,
  error: null,
};

describe('searching the contents of files as the query changes', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    searches.length = 0;
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  function search(query: string) {
    const hook = renderHook(({ q }) => useContentSearch(root, q, DEFAULT_SEARCH_OPTIONS), {
      initialProps: { q: query },
    });
    act(() => {
      vi.advanceTimersByTime(250);
    });
    return hook;
  }

  it('keeps the matches shown until the next search sends its own', () => {
    const { result, rerender } = search('acce');
    const css = [match('/home/you/site/style.css', 2), match('/home/you/site/style.css', 7)];
    act(() => {
      searches[0]?.send(found(css));
      searches[0]?.send(done);
    });
    const shown = result.current.byFile;
    expect(shown).toEqual([['/home/you/site/style.css', css]]);

    // The next key: the last search's matches stay while the new one runs…
    rerender({ q: 'accent' });
    act(() => {
      vi.advanceTimersByTime(250);
    });
    expect(searches.map((s) => s.pattern)).toEqual(['acce', 'accent']);
    expect(result.current.byFile).toBe(shown);
    expect(result.current.status).toEqual({ running: true });

    // …and its first matches replace them; the next ones are added.
    const one = [match('/home/you/site/style.css', 2)];
    const two = [match('/home/you/site/theme.css', 1)];
    act(() => searches[1]?.send(found(one)));
    expect(result.current.byFile).toEqual([['/home/you/site/style.css', one]]);
    act(() => {
      searches[1]?.send(found(two));
      searches[1]?.send(done);
    });
    expect(result.current.count).toBe(2);
  });

  it('empties the list when the next search finds nothing', () => {
    const { result, rerender } = search('acce');
    act(() => {
      searches[0]?.send(found([match('/home/you/site/style.css', 2)]));
      searches[0]?.send(done);
    });
    rerender({ q: 'accentx' });
    act(() => {
      vi.advanceTimersByTime(250);
    });
    act(() => searches[1]?.send(done));
    expect(result.current.byFile).toEqual([]);
    expect(result.current.status).toMatchObject({ running: false });
  });

  it('leaves out files whose matches were dropped, until the query changes', () => {
    const style = '/home/you/site/style.css';
    const theme = '/home/you/site/theme.css';
    const { result, rerender } = search('accent');
    // Replaced while the search runs (a view shown again searched once more): what it still
    // finds in that file does not come back.
    act(() => result.current.drop([style]));
    act(() => {
      searches[0]?.send(found([match(style, 2), match(theme, 1)]));
      searches[0]?.send(done);
    });
    expect(result.current.byFile.map(([path]) => path)).toEqual([theme]);
    // Another query finds it again.
    rerender({ q: 'accen' });
    act(() => {
      vi.advanceTimersByTime(250);
    });
    act(() => searches[1]?.send(found([match(style, 2)])));
    expect(result.current.byFile.map(([path]) => path)).toEqual([style]);
  });

  it('ignores what an earlier search sends after a newer one started', () => {
    const { result, rerender } = search('acce');
    rerender({ q: 'accent' });
    act(() => {
      vi.advanceTimersByTime(250);
    });
    act(() => searches[0]?.send(found([match('/home/you/site/old.css', 1)])));
    expect(result.current.byFile).toEqual([]);
  });
});
