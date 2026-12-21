// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Passes on the latest of a value that may change many times a second (a title a program
 * animates), at most once per `ms`: the first change at once, the last one of a burst when the
 * interval is over. Unchanged values are not passed on again.
 */
export interface Latest<T> {
  set: (value: T) => void;
  /** Passes on a value still waiting, now (the terminal goes away). */
  flush: () => void;
  /** Drops a value still waiting. */
  cancel: () => void;
}

export function latestEvery<T>(apply: (value: T) => void, ms: number): Latest<T> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let waiting: { value: T } | null = null;
  let applied: { value: T } | null = null;
  const pass = (value: T) => {
    if (applied && Object.is(applied.value, value)) return;
    applied = { value };
    apply(value);
  };
  const tick = () => {
    timer = null;
    if (!waiting) return;
    const { value } = waiting;
    waiting = null;
    pass(value);
    timer = setTimeout(tick, ms);
  };
  return {
    set: (value) => {
      if (timer) {
        waiting = { value };
        return;
      }
      if (applied && Object.is(applied.value, value)) return;
      pass(value);
      timer = setTimeout(tick, ms);
    },
    flush: () => {
      if (timer) clearTimeout(timer);
      timer = null;
      const w = waiting;
      waiting = null;
      if (w) pass(w.value);
    },
    cancel: () => {
      if (timer) clearTimeout(timer);
      timer = null;
      waiting = null;
    },
  };
}
