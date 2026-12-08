// SPDX-License-Identifier: GPL-3.0-or-later
import { act, renderHook } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { useRowOpen } from './ChangeTree';

describe('useRowOpen', () => {
  it('keeps a keyed row open or closed across mounts', () => {
    const first = renderHook(() => useRowOpen('repo\nstashes', false));
    expect(first.result.current[0]).toBe(false);
    act(() => {
      first.result.current[1]();
    });
    expect(first.result.current[0]).toBe(true);
    first.unmount();
    // Mounted again (the explorer follows another pane): still open.
    const again = renderHook(() => useRowOpen('repo\nstashes', false));
    expect(again.result.current[0]).toBe(true);
    // Other rows start as they say.
    expect(renderHook(() => useRowOpen('repo\nstaged', true)).result.current[0]).toBe(true);
  });

  it('keeps an unkeyed row in the component', () => {
    const first = renderHook(() => useRowOpen(undefined, true));
    act(() => {
      first.result.current[1]();
    });
    expect(first.result.current[0]).toBe(false);
    first.unmount();
    expect(renderHook(() => useRowOpen(undefined, true)).result.current[0]).toBe(true);
  });
});
