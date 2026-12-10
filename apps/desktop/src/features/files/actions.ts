// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * File operations of the editor's explorer and the file explorer: new file or folder, rename,
 * delete, copy path, download, open in a terminal or in a file explorer tab, open with the
 * system's app.
 */
import { writeText } from '@tauri-apps/plugin-clipboard-manager';
import { toast } from 'sonner';

import { askConfirm, askText } from '@/components/ask';
import { commands, errorMessage, newId, type FileEntry, type FsSource } from '@/lib/ipc';
import i18n from '@/lib/i18n';
import { queryClient } from '@/lib/queries';
import { useApp, type FileRef, type TerminalTab } from '@/stores/app';

import { sourceKey } from '../editor/store';
import { baseName, joinPath, parentDir } from '../sftp/paths';
import { revealInExplorer } from '../sftp/store';
import { containerTab } from '../containers/actions';
import { localTerminalTab } from '../terminal/tabActions';

const t = (key: string, opts: Record<string, unknown> = {}) => i18n.t(key, opts);

/** Re-reads every listing of `source` (trees and file explorer tabs). */
export function refreshFiles(source?: FsSource): Promise<void> {
  void queryClient.invalidateQueries({ queryKey: ['sftp'] });
  return queryClient.invalidateQueries({
    queryKey: source ? ['fs', sourceKey(source)] : ['fs'],
  });
}

function validName(name: string): boolean {
  return name.length > 0 && name !== '.' && name !== '..' && !/[\\/\0]/.test(name);
}

/** Asks for a name and creates an empty file in `dir`. Resolves the new file's path. */
export async function createFile(source: FsSource, dir: string): Promise<string | null> {
  const name = (
    await askText({
      title: t('files.newFile'),
      label: t('files.fileName'),
      confirm: t('sftp.create'),
    })
  )?.trim();
  if (!name) return null;
  if (!validName(name)) {
    toast.error(t('files.invalidName'));
    return null;
  }
  const path = joinPath(dir, name);
  try {
    await commands.fsWriteText({
      source,
      path,
      text: '',
      encoding: 'utf8',
      mode: { type: 'new' },
      staged: null,
    });
    await refreshFiles(source);
    return path;
  } catch (e) {
    toast.error(errorMessage(e));
    return null;
  }
}

/** Asks for a name and creates a folder in `dir`. */
export async function createFolder(source: FsSource, dir: string): Promise<string | null> {
  const name = (
    await askText({
      title: t('sftp.newFolder'),
      label: t('sftp.folderName'),
      confirm: t('sftp.create'),
    })
  )?.trim();
  if (!name) return null;
  if (!validName(name)) {
    toast.error(t('files.invalidName'));
    return null;
  }
  const path = joinPath(dir, name);
  try {
    await commands.fsMkdir(source, path);
    await refreshFiles(source);
    return path;
  } catch (e) {
    toast.error(errorMessage(e));
    return null;
  }
}

/** Asks for a new name. Resolves the new path. */
export async function renameEntry(source: FsSource, entry: FileEntry): Promise<string | null> {
  const name = (
    await askText({
      title: t('sftp.rename'),
      label: t('sftp.newName'),
      initial: entry.name,
      confirm: t('sftp.rename'),
    })
  )?.trim();
  if (!name || name === entry.name) return null;
  if (!validName(name)) {
    toast.error(t('files.invalidName'));
    return null;
  }
  const to = joinPath(parentDir(entry.path) ?? '/', name);
  try {
    await commands.fsRename(source, entry.path, to);
    await refreshFiles(source);
    return to;
  } catch (e) {
    toast.error(errorMessage(e));
    return null;
  }
}

/** Deletes entries after one confirmation (folders recursively, never following symlinks). */
export async function deleteEntries(source: FsSource, entries: FileEntry[]): Promise<boolean> {
  if (entries.length === 0) return false;
  const first = entries[0];
  const ok = await askConfirm({
    title:
      entries.length === 1 && first
        ? t('files.deleteOne', { name: first.name })
        : t('sftp.deleteCount', { count: entries.length }),
    description: t('files.deleteBody'),
    confirm: t('common.delete'),
    danger: true,
  });
  if (!ok) return false;
  const errors: string[] = [];
  for (const e of entries) {
    try {
      await commands.fsRemove(source, e.path, e.kind === 'dir');
    } catch (err) {
      errors.push(`${e.name}: ${errorMessage(err)}`);
    }
  }
  if (errors.length > 0) toast.error(errors.join('\n'));
  else toast.success(t('sftp.deleted', { count: entries.length }));
  await refreshFiles(source);
  return errors.length === 0;
}

/** Copies text to the clipboard (the plugin in the app, the browser API elsewhere). */
export async function copyText(text: string): Promise<void> {
  try {
    await writeText(text);
  } catch {
    await navigator.clipboard.writeText(text);
  }
  toast.success(t('files.copied'));
}

/** Downloads remote entries into this device's Downloads folder. */
export async function download(source: FsSource, entries: FileEntry[]): Promise<void> {
  let queued = 0;
  for (const e of entries) {
    try {
      await commands.fsDownload(source, e.path);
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

/** Single-quotes a path for a POSIX shell. */
export function shellQuote(path: string): string {
  return `'${path.replace(/'/g, `'\\''`)}'`;
}

/** The terminal tab of a session, if it is still open. */
function terminalOfSession(sessionId: string) {
  return useApp.getState().tabs.find((x) => x.kind === 'terminal' && x.sessionId === sessionId);
}

/**
 * A new terminal tab (not opened yet) in folder `dir`: a local shell, or a new connection to
 * the host that `cd`s there. `null` when the files come from a quick connection, which cannot
 * be opened again without its details.
 */
export function terminalTabAt(source: FsSource, dir: string): TerminalTab | null {
  if (source.type === 'local') return localTerminalTab(dir);
  if (source.type === 'container') return containerTab(source, { type: 'shell', shell: null }, dir);
  const fromSession = source.type === 'session' ? terminalOfSession(source.sessionId) : undefined;
  // A container tab's files: another shell in that container.
  if (fromSession?.kind === 'terminal' && fromSession.container) {
    const { action, ...placed } = fromSession.container;
    return containerTab(placed, action.type === 'shell' ? action : undefined, dir);
  }
  const hostId =
    source.type === 'remote'
      ? source.hostId
      : fromSession?.kind === 'terminal'
        ? fromSession.hostId
        : null;
  if (!hostId) return null;
  const template = fromSession?.kind === 'terminal' ? fromSession : undefined;
  return {
    id: newId(),
    kind: 'terminal',
    title: template?.title ?? baseName(dir),
    hostId,
    protocol: template?.protocol ?? 'ssh',
    sessionId: null,
    status: 'connecting',
    unread: false,
    initialInput: `cd ${shellQuote(dir)}\n`,
  };
}

/** Opens a terminal in folder `dir` (a local shell, or a new connection to the host). */
export function openTerminalAt(source: FsSource, dir: string): void {
  const tab = terminalTabAt(source, dir);
  if (tab) {
    useApp.getState().openTab(tab);
    return;
  }
  // A quick connection: go back to its tab (it cannot be reopened without its details).
  const fromSession = source.type === 'session' ? terminalOfSession(source.sessionId) : undefined;
  if (fromSession) useApp.getState().activate(fromSession.id);
}

/**
 * Shows folder `dir` of a saved host (or this device) in a file explorer tab: one that shows
 * that place already, or a new one.
 */
export function revealInFileExplorer(source: FsSource, dir: string): void {
  if (source.type === 'local') {
    revealInExplorer({ kind: 'local', path: dir });
    return;
  }
  if (source.type === 'container') {
    revealInExplorer({
      kind: 'container',
      place: source.place,
      container: source.container,
      path: dir,
    });
    return;
  }
  const tab = source.type === 'session' ? terminalOfSession(source.sessionId) : undefined;
  // A container tab's files: that container.
  if (tab?.kind === 'terminal' && tab.container) {
    const { place, container } = tab.container;
    revealInExplorer({ kind: 'container', place, container, path: dir });
    return;
  }
  const hostId =
    source.type === 'remote' ? source.hostId : tab?.kind === 'terminal' ? tab.hostId : null;
  if (!hostId) {
    toast.info(t('files.noExplorer'));
    return;
  }
  revealInExplorer({ kind: 'remote', hostId, path: dir });
}

/** Opens a file with the system's default application (remote files: a local copy). */
export function openWithSystem(ref: FileRef): void {
  commands.fsEdit(ref.source, ref.path).catch((e: unknown) => toast.error(errorMessage(e)));
}
