// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Name order as people expect it: case and accents aside, numbers by their value (`file2`
 * before `file10`). One collator for the app: `localeCompare` with options builds a new one on
 * every call, which made sorting a large folder slow.
 */
const natural = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

/** Compares `a` and `b` in natural order (see above); for `Array.prototype.sort`. */
export const compareNatural: (a: string, b: string) => number = natural.compare;
