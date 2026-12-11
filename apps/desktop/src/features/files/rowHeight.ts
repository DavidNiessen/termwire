// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Row heights of the virtual lists (the file tree, an archive's entries, a data tree): taller
 * where the pointer is a finger, so each row is a touch target.
 */
import { useSyncExternalStore } from 'react';

const COARSE = '(pointer: coarse)';

function onPointerChange(cb: () => void): () => void {
  const mq = window.matchMedia(COARSE);
  mq.addEventListener('change', cb);
  return () => mq.removeEventListener('change', cb);
}

/** `fine` px with a mouse, `coarse` px (44 by default) with a finger. */
export function useRowHeight(fine: number, coarse = 44): number {
  return useSyncExternalStore(
    onPointerChange,
    () => (window.matchMedia(COARSE).matches ? coarse : fine),
    () => fine,
  );
}
