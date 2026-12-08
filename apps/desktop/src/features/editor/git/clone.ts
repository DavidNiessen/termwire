// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Cloning a repository: the Clone Repository dialog is opened from the command palette, the
 * Changes view and folders in the explorers. The core clones (`clone.rs`); outside trusted
 * folders it leaves files that need git filters (Git LFS) unwritten until the folder is
 * trusted.
 */
import { create } from 'zustand';

import type { FsSource } from '@/lib/ipc';

/** Where a clone goes, as the dialog opens. */
export interface CloneRequest {
  source: FsSource;
  /** The folder the new one is made in; `null`: the last one used, else the home folder. */
  parent: string | null;
  /** The pane the new folder opens beside. */
  near?: string | undefined;
  /** Where the repository is picked: its URL (the default), or the GitHub account's list. */
  from?: 'url' | 'github';
}

export const useClone = create<{ req: CloneRequest | null }>()(() => ({ req: null }));

/** Opens the Clone Repository dialog. */
export function openClone(req: CloneRequest): void {
  useClone.setState({ req });
}

const LAST_PARENT = 'termwire.git.cloneParent';

/** The folder the last clone on `source` went to (on this device only). */
export function lastCloneParent(source: FsSource): string | null {
  if (source.type !== 'local') return null;
  try {
    return localStorage.getItem(LAST_PARENT);
  } catch {
    return null;
  }
}

/** Remembers `parent` as the folder of the last clone on `source`. */
export function rememberCloneParent(source: FsSource, parent: string): void {
  if (source.type !== 'local') return;
  try {
    localStorage.setItem(LAST_PARENT, parent);
  } catch {
    // Private mode: nothing to remember.
  }
}

/** Whether `name` is a folder name the core takes (see `check_folder_name`). */
export function validFolderName(name: string): boolean {
  return (
    name.length > 0 &&
    name.length <= 255 &&
    name !== '.' &&
    name !== '..' &&
    !name.endsWith('.') &&
    !name.endsWith(' ') &&
    !name.startsWith(' ') &&
    // eslint-disable-next-line no-control-regex
    !/[\u0000-\u001f\u007f/\\:*?"<>|]/.test(name)
  );
}

/**
 * The folder a repository at `url` is cloned into, as git names it: the last part of its path
 * without `.git` (`site` for `https://github.com/you/site.git` or `git@github.com:you/site`).
 * `null` when there is no usable name.
 */
export function folderForUrl(url: string): string | null {
  const u = url.trim().replace(/[/\\]+$/, '');
  let path: string;
  const scheme = u.indexOf('://');
  if (scheme >= 0) {
    const rest = u.slice(scheme + 3);
    const slash = rest.indexOf('/');
    path = slash >= 0 ? rest.slice(slash + 1) : '';
  } else {
    // `user@host:path` (not a Windows drive such as `C:\…`).
    const colon = u.indexOf(':');
    const host = colon >= 0 ? u.slice(0, colon) : '';
    path = colon > 1 && !/[/\\]/.test(host) ? u.slice(colon + 1) : u;
  }
  const last = (path.split(/[/\\]/).pop() ?? '').split(/[?#]/)[0] ?? '';
  const name = last.endsWith('.git') ? last.slice(0, -4) : last;
  return validFolderName(name) ? name : null;
}

/** The folder `name` in `parent`, written as `source` writes paths. */
export function joinFolder(source: FsSource, parent: string, name: string): string {
  const windows = source.type === 'local' && /^[A-Za-z]:[\\/]|^\\\\/.test(parent);
  const sep = windows ? '\\' : '/';
  const base = parent.replace(windows ? /[\\/]+$/ : /\/+$/, '');
  return base ? `${base}${sep}${name}` : `${sep}${name}`;
}
