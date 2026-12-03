// SPDX-License-Identifier: GPL-3.0-or-later
/** URLs the webview can load a file's bytes from (images, audio, video, PDF). */
import { convertFileSrc } from '@tauri-apps/api/core';

import { commands, type FsSource } from '@/lib/ipc';

const cache = new Map<string, Promise<string>>();

function key(source: FsSource, path: string, version: string): string {
  return `${JSON.stringify(source)}\n${path}\n${version}`;
}

/**
 * A `twfile:` URL for `path` on `source`. The core hands out a random token per file (the URL
 * never contains the path); `version` (size + modification time) makes a changed file load
 * fresh. The browser mock answers with a `blob:` URL instead.
 */
export function mediaUrl(source: FsSource, path: string, version = ''): Promise<string> {
  const k = key(source, path, version);
  let url = cache.get(k);
  if (!url) {
    url = commands.mediaToken(source, path).then((token) => {
      if (/^(blob|data):/.test(token)) return token;
      const name = path.split(/[\\/]/).pop() ?? 'file';
      return convertFileSrc(`${token}/${encodeURIComponent(name)}`, 'twfile');
    });
    url.catch(() => cache.delete(k));
    cache.set(k, url);
  }
  return url;
}

/** Forgets cached URLs (their tokens die when the vault locks). */
export function clearMediaUrls(): void {
  cache.clear();
}
