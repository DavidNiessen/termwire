// SPDX-License-Identifier: GPL-3.0-or-later

/** `path` relative to `dir` when it is inside it, else as it is. */
export function relativeTo(dir: string | null, path: string): string {
  if (!dir) return path;
  const sep = path.includes('\\') && !path.includes('/') ? '\\' : '/';
  const base = dir.replace(/[\\/]+$/, '');
  if (path === base) return '.';
  return path.startsWith(`${base}${sep}`) ? path.slice(base.length + 1) : path;
}
