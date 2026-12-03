// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * The view each type of file was last shown in (Markdown's source, split or preview; JSON and
 * YAML's source, split or tree; a notebook's cells or JSON), so that a file opens the way the
 * last one of its type was left. Kept in the device-only vault settings document `viewModes`
 * (a phone has no split view, and should not change what a desktop opens), keyed by viewer and
 * extension (`markdown:md`, `data:json`).
 */
import { useQuery } from '@tanstack/react-query';

import { commands } from '@/lib/ipc';
import { queryClient } from '@/lib/queries';

import { extensionOf, fileName } from './fileTypes';

export const VIEW_MODES_DOC = 'viewModes';

/** The views that remember their mode. */
export type ModalViewer = 'markdown' | 'data' | 'notebook';

export type ViewModes = Record<string, string>;

const KEY = ['settings', VIEW_MODES_DOC];

/** The key of file `name`'s type in viewer `viewer`: its extension, or its name without one. */
export function fileTypeKey(viewer: ModalViewer, name: string): string {
  return `${viewer}:${extensionOf(name) || fileName(name).toLowerCase()}`;
}

/** The document as stored, without anything malformed. */
export function normalizeViewModes(value: unknown): ViewModes {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return {};
  return Object.fromEntries(
    Object.entries(value).filter((e): e is [string, string] => typeof e[1] === 'string'),
  );
}

async function fetchViewModes(): Promise<ViewModes> {
  return normalizeViewModes(await commands.getSettings(VIEW_MODES_DOC));
}

/** The mode file `name` was last shown in, if it is one of `modes` (React). */
export function useRememberedViewMode<M extends string>(
  viewer: ModalViewer,
  name: string,
  modes: readonly M[],
): M | undefined {
  const { data } = useQuery({ queryKey: KEY, queryFn: fetchViewModes });
  const mode = data?.[fileTypeKey(viewer, name)];
  return modes.find((m) => m === mode);
}

// Changes are applied one after another, each to the document the last one left.
let pending: Promise<void> = Promise.resolve();

function change(edit: (modes: ViewModes) => ViewModes): Promise<void> {
  pending = pending
    .then(async () => {
      const current = await queryClient.query({
        queryKey: KEY,
        queryFn: fetchViewModes,
        staleTime: 'static',
      });
      const next = edit(current);
      if (next === current) return;
      queryClient.setQueryData(KEY, next);
      await commands.saveSettings(VIEW_MODES_DOC, next, true);
    })
    .catch(() => undefined);
  return pending;
}

/** Files of `name`'s type open in `mode` from now on. */
export function rememberViewMode(viewer: ModalViewer, name: string, mode: string): Promise<void> {
  const key = fileTypeKey(viewer, name);
  return change((modes) => (modes[key] === mode ? modes : { ...modes, [key]: mode }));
}

/** Files of every type shown in `viewer` open in its default mode again. */
export function forgetViewModes(viewer: ModalViewer): Promise<void> {
  const prefix = `${viewer}:`;
  return change((modes) => {
    const kept = Object.entries(modes).filter(([k]) => !k.startsWith(prefix));
    return kept.length === Object.keys(modes).length ? modes : Object.fromEntries(kept);
  });
}
