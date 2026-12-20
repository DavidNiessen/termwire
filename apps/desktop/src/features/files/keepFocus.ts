// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Focus in the virtual lists (the file tree, the file explorer's rows): only the rows in view
 * are rendered, so the row with the focus is unmounted when it is scrolled away. The focus
 * would fall to the page and the keys stop reaching the list.
 */
import { useCallback, type RefCallback, type RefObject } from 'react';

/**
 * A ref for each row of a virtual list: a row that held the focus when it was unmounted hands
 * it to `list` (without scrolling), whose keys go on from the row the list remembers. Only when
 * the focus fell to the page: not when the list already put it on another row, nor when the row
 * was merely given a new ref and is still there.
 */
export function useKeepFocusInList(list: RefObject<HTMLElement | null>): RefCallback<HTMLElement> {
  return useCallback(
    (row: HTMLElement | null) => {
      if (!row) return;
      return () => {
        const doc = row.ownerDocument;
        if (!row.contains(doc.activeElement)) return;
        // (After the commit: the row is out of the page then, and the focus settled.)
        queueMicrotask(() => {
          const now = doc.activeElement;
          if (row.isConnected || (now !== null && now !== doc.body)) return;
          list.current?.focus({ preventScroll: true });
        });
      };
    },
    [list],
  );
}
