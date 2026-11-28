// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Lexical path helpers for the file browser. Remote paths are POSIX; local paths may be
 * Windows paths (drive letters, `\` separators, case-insensitive, `\\?\` verbatim prefix).
 */

/** Whether `path` looks like a Windows path (`C:\…`, `\\server\share`, `\\?\…`). */
export function isWindowsPath(path: string): boolean {
  return /^[A-Za-z]:([\\/]|$)/.test(path) || path.startsWith('\\\\');
}

function stripVerbatim(path: string): string {
  if (path.startsWith('\\\\?\\UNC\\')) return `\\\\${path.slice(8)}`;
  if (/^\\\\\?\\[A-Za-z]:/.test(path)) return path.slice(4);
  return path;
}

/** Comparable components of a path (lower-cased for Windows paths). */
export function pathParts(path: string): string[] {
  const win = isWindowsPath(path);
  const p = win ? stripVerbatim(path) : path;
  return p
    .split(win ? /[\\/]/ : '/')
    .filter((x) => x !== '' && x !== '.')
    .map((x) => (win ? x.toLowerCase() : x));
}

export function samePath(a: string, b: string): boolean {
  const pa = pathParts(a);
  const pb = pathParts(b);
  return pa.length === pb.length && pa.every((x, i) => x === pb[i]);
}

/** Whether `path` is `ancestor` itself or lies below it. */
export function isSameOrInside(ancestor: string, path: string): boolean {
  const a = pathParts(ancestor);
  const p = pathParts(path);
  return p.length >= a.length && a.every((x, i) => x === p[i]);
}

/** Last component of a path (`/a/b.txt` → `b.txt`, `C:\x\y` → `y`). */
export function baseName(path: string): string {
  const trimmed = path.replace(/[\\/]+$/, '');
  const sep = isWindowsPath(path) ? /[\\/]/ : /\//;
  const parts = trimmed.split(sep);
  return parts[parts.length - 1] ?? trimmed;
}

/** Parent directory (`/a/b` → `/a`, `/a` → `/`, `C:\a` → `C:\`), or `null` at a root. */
export function parentDir(path: string): string | null {
  const win = isWindowsPath(path);
  const trimmed = path.length > 1 ? path.replace(/[\\/]+$/, '') : path;
  const idx = win
    ? Math.max(trimmed.lastIndexOf('\\'), trimmed.lastIndexOf('/'))
    : trimmed.lastIndexOf('/');
  if (idx < 0) return null;
  if (win) {
    const head = trimmed.slice(0, idx);
    if (/^[A-Za-z]:$/.test(head)) return trimmed.length > idx + 1 ? `${head}\\` : null;
    return head || null;
  }
  if (idx === 0) return trimmed === '/' ? null : '/';
  return trimmed.slice(0, idx);
}

/** Joins a plain entry name to a directory, using the directory's separator. */
export function joinPath(dir: string, name: string): string {
  if (dir.endsWith('/') || dir.endsWith('\\')) return `${dir}${name}`;
  const sep = dir.includes('\\') && !dir.includes('/') ? '\\' : '/';
  return `${dir}${sep}${name}`;
}
