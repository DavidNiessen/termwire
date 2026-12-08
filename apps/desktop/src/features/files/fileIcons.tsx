// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Icons for files and folders (shared by the trees, the file explorer, tabs, quick open, search
 * and the git views): a coloured icon per file type and well-known folder, from a vendored
 * subset of the Material Icon Theme (MIT, see REUSE.toml); `fileIconMap.ts` picks the icon.
 * Each SVG is its own asset, loaded the first time it is shown; unknown files and plain folders
 * get a monochrome icon in the theme's colour, and so does an icon that fails to load.
 */
import { FileSymlink } from 'lucide-react';
import { useState, useSyncExternalStore } from 'react';

import { cn } from '@/lib/cn';

import {
  fileIconId,
  folderIconId,
  GENERIC_FILE,
  GENERIC_FOLDER,
  themedIconId,
} from './fileIconMap';

/** The URL of each vendored icon by id (`typescript` → the asset of `typescript.svg`). */
const ICON_URLS: ReadonlyMap<string, string> = new Map(
  Object.entries(
    import.meta.glob<string>('../../assets/file-icons/*.svg', {
      eager: true,
      query: '?url',
      import: 'default',
    }),
  ).map(([path, url]) => [path.slice(path.lastIndexOf('/') + 1, -'.svg'.length), url]),
);

/** The URL of icon `id` for the theme, if it is one of the vendored icons. */
export function iconUrl(id: string, light = false): string | undefined {
  return ICON_URLS.get(themedIconId(id, light)) ?? ICON_URLS.get(id);
}

// Whether the light theme is on (`data-theme` on <html>, set by the app), for the few icons
// with a light variant. One observer for every icon.
const themeListeners = new Set<() => void>();
let themeObserver: MutationObserver | null = null;

function subscribeTheme(listener: () => void): () => void {
  themeListeners.add(listener);
  if (!themeObserver) {
    themeObserver = new MutationObserver(() => {
      for (const l of themeListeners) l();
    });
    themeObserver.observe(document.documentElement, { attributeFilter: ['data-theme'] });
  }
  return () => {
    themeListeners.delete(listener);
    if (themeListeners.size === 0) {
      themeObserver?.disconnect();
      themeObserver = null;
    }
  };
}

const isLightTheme = () => document.documentElement.dataset.theme === 'light';

function useLightTheme(): boolean {
  return useSyncExternalStore(subscribeTheme, isLightTheme, () => false);
}

// The generic icons: the Material Icon Theme's file and folder shapes in the current colour.
const GENERIC_PATHS: Record<string, string> = {
  [GENERIC_FILE]:
    'M8.67 6h3.66L8.67 2.33zM4 1.33h5.33l4 4v8c0 .74-.6 1.34-1.33 1.34H4c-.74 0-1.33-.6-1.33-1.34V2.67c0-.74.6-1.34 1.33-1.34m3.33 1.34H4v10.66h8v-6H7.33z',
  [GENERIC_FOLDER]:
    'm6.92 3.77-.64-.54A1 1 0 0 0 5.64 3H2a1 1 0 0 0-1 1v8a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V5a1 1 0 0 0-1-1H7.56a1 1 0 0 1-.64-.23',
  [`${GENERIC_FOLDER}-open`]:
    'M14.48 6H4.72a1 1 0 0 0-.95.68L2 12V5h12a1 1 0 0 0-1-1H7.56a1 1 0 0 1-.64-.23l-.64-.54A1 1 0 0 0 5.64 3H2a1 1 0 0 0-1 1v8a1 1 0 0 0 1 1h11l2.4-5.6a1 1 0 0 0-.92-1.4',
};

/** The icon of a file or folder entry. `path` (optional) tells files in special folders apart. */
export function EntryIcon({
  name,
  kind,
  open = false,
  path,
  className,
}: {
  name: string;
  kind: 'file' | 'dir' | 'symlink' | 'other';
  open?: boolean;
  path?: string;
  className?: string;
}) {
  const light = useLightTheme();
  // The URL of an icon that failed to load (the generic icon shows instead).
  const [failed, setFailed] = useState<string | null>(null);
  if (kind === 'symlink')
    return (
      <FileSymlink
        data-file-icon="symlink"
        aria-hidden
        className={cn('text-subtle size-4 shrink-0', className)}
      />
    );
  const id = kind === 'dir' ? folderIconId(name, open) : fileIconId(path ?? name);
  const url = iconUrl(id, light);
  if (!url || url === failed) {
    const generic =
      kind === 'dir' ? (open ? `${GENERIC_FOLDER}-open` : GENERIC_FOLDER) : GENERIC_FILE;
    return (
      <svg
        viewBox="0 0 16 16"
        fill="currentColor"
        data-file-icon={generic}
        aria-hidden
        className={cn('text-subtle size-4 shrink-0', className)}
      >
        <path d={GENERIC_PATHS[generic]} />
      </svg>
    );
  }
  return (
    <img
      src={url}
      alt=""
      aria-hidden
      draggable={false}
      decoding="async"
      data-file-icon={id}
      onError={() => setFailed(url)}
      className={cn('size-4 shrink-0 select-none', className)}
    />
  );
}
