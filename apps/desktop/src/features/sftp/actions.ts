// SPDX-License-Identifier: GPL-3.0-or-later
/** File operations shared by the panes, drag and drop and OS drops. */
import i18n from 'i18next';
import { toast } from 'sonner';

import { containerSource } from '@/features/containers/model';
import { commands, errorMessage, type FileEntry, type FsSource } from '@/lib/ipc';
import { queryClient } from '@/lib/queries';

import { caseInsensitiveDir, findConflicts, fsKey, type DropOp, type DropTarget } from './dnd';
import { baseName } from './paths';
import { askConflict, askDelete } from './SftpDialogs';
import { paneOf, type PaneSource } from './store';

const t = (key: string, opts: Record<string, unknown> = {}) => i18n.t(key, opts);

export function toFsSource(s: PaneSource): FsSource {
  if (s.kind === 'container') return containerSource(s);
  return s.kind === 'local'
    ? ({ type: 'local' } as const)
    : ({ type: 'remote', hostId: s.hostId } as const);
}

export function refreshListings(): Promise<void> {
  return queryClient.invalidateQueries({ queryKey: ['sftp'] });
}

async function existingNames(source: PaneSource, dir: string): Promise<string[]> {
  try {
    return (await commands.fsList(toFsSource(source), dir)).entries.map((e) => e.name);
  } catch {
    // The transfer itself reports a missing or unreadable folder.
    return [];
  }
}

async function conflictsIn(names: string[], to: PaneSource, dir: string): Promise<string[]> {
  return findConflicts(names, await existingNames(to, dir), caseInsensitiveDir(fsKey(to), dir));
}

/**
 * Copies `paths` (files or folders, recursively) from `from` into `dir` on `to` through the
 * transfer queue, asking first when names already exist there. Returns whether it was queued.
 */
export async function copyInto(
  from: PaneSource,
  paths: string[],
  to: PaneSource,
  dir: string,
): Promise<boolean> {
  if (paths.length === 0) return false;
  try {
    const conflicts = await conflictsIn(paths.map(baseName), to, dir);
    let policy = 'ask';
    if (conflicts.length > 0) {
      const choice = await askConflict(conflicts, paths.length, dir, true);
      if (!choice) return false;
      policy = choice;
    }
    await commands.transferStart(toFsSource(from), paths, toFsSource(to), dir, policy);
    // The rows show the progress: fetch the queue now rather than at the next idle poll.
    void queryClient.invalidateQueries({ queryKey: ['transfers'] });
    return true;
  } catch (e) {
    toast.error(errorMessage(e));
    return false;
  }
}

/** Moves `paths` into `dir` on the same file system (renames; never overwrites). */
export async function moveInto(source: PaneSource, paths: string[], dir: string): Promise<boolean> {
  if (paths.length === 0) return false;
  try {
    const conflicts = await conflictsIn(paths.map(baseName), source, dir);
    let policy = 'skip';
    if (conflicts.length > 0) {
      const choice = await askConflict(conflicts, paths.length, dir, false);
      if (!choice) return false;
      policy = choice;
    }
    const res = await commands.fsMove(toFsSource(source), paths, dir, policy);
    if (res.moved > 0) toast.success(t('sftp.moved', { count: res.moved, folder: baseName(dir) }));
    if (res.failed.length > 0) toast.error(res.failed.join('\n'));
    return res.moved > 0;
  } catch (e) {
    toast.error(errorMessage(e));
    return false;
  } finally {
    await refreshListings();
  }
}

/** Performs a validated drop of `paths` from `from` onto `target`. */
export function dropInto(
  from: PaneSource,
  paths: string[],
  target: DropTarget,
  op: DropOp,
): Promise<boolean> {
  const to = paneOf(target.paneId);
  if (!to) return Promise.resolve(false);
  return op === 'move'
    ? moveInto(from, paths, target.path)
    : copyInto(from, paths, to, target.path);
}

/** Deletes entries after one confirmation; folders recursively (never following symlinks). */
export async function removeEntries(source: PaneSource, entries: FileEntry[]): Promise<void> {
  if (entries.length === 0) return;
  if (!(await askDelete(entries.map((e) => e.name)))) return;
  const errors: string[] = [];
  for (const e of entries) {
    try {
      await commands.fsRemove(toFsSource(source), e.path, e.kind === 'dir');
    } catch (err) {
      errors.push(`${e.name}: ${errorMessage(err)}`);
    }
  }
  if (errors.length > 0) toast.error(errors.join('\n'));
  else toast.success(t('sftp.deleted', { count: entries.length }));
  await refreshListings();
}

/** Downloads remote entries into the Downloads folder. */
export async function downloadEntries(source: PaneSource, entries: FileEntry[]): Promise<void> {
  let queued = 0;
  for (const e of entries) {
    try {
      await commands.fsDownload(toFsSource(source), e.path);
      queued++;
    } catch (err) {
      toast.error(errorMessage(err));
    }
  }
  if (queued > 0) {
    void queryClient.invalidateQueries({ queryKey: ['transfers'] });
    toast.success(t('sftp.downloading', { count: queued }));
  }
}
