// SPDX-License-Identifier: GPL-3.0-or-later
/** Resolving a relative path (`../img/a.png`) against a folder, for POSIX and Windows paths. */

export function resolvePath(dir: string, rel: string): string {
  const win = /^[A-Za-z]:[\\/]/.test(dir) || dir.startsWith('\\\\');
  const sep = win ? '\\' : '/';
  if (win ? /^[A-Za-z]:[\\/]/.test(rel) : rel.startsWith('/')) return rel;
  const root = win
    ? (/^([A-Za-z]:\\|\\\\[^\\]+\\[^\\]+\\)/.exec(dir.replace(/\//g, '\\'))?.[1] ?? '')
    : '/';
  const parts = dir.slice(root.length).split(/[\\/]/).filter(Boolean);
  for (const p of rel.split(/[\\/]/)) {
    if (p === '' || p === '.') continue;
    if (p === '..') parts.pop();
    else parts.push(p);
  }
  return `${root}${parts.join(sep)}`;
}
