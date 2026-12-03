// SPDX-License-Identifier: GPL-3.0-or-later
/** Asking for a file or folder to open: the system's dialog on this device, a path elsewhere. */
import { askText } from '@/components/ask';
import { commands, hasNativeDialogs, type FsSource } from '@/lib/ipc';
import i18n from '@/lib/i18n';

/** Asks for a folder on `source`. Resolves its path, or `null` when cancelled. */
export async function pickFolder(source: FsSource, start?: string): Promise<string | null> {
  if (source.type === 'local' && hasNativeDialogs()) {
    try {
      const { open } = await import('@tauri-apps/plugin-dialog');
      const picked = await open({
        directory: true,
        multiple: false,
        title: i18n.t('editor.openFolder'),
        ...(start ? { defaultPath: start } : {}),
      });
      return typeof picked === 'string' ? picked : null;
    } catch {
      // No system dialog (browser mock): ask for a path below.
    }
  }
  const home = start ?? (await commands.fsList(source, null).catch(() => null))?.path;
  const path = await askText({
    title: i18n.t('editor.openFolder'),
    label: i18n.t('editor.folderPath'),
    initial: home ?? '',
    confirm: i18n.t('editor.open'),
  });
  return path?.trim() ? path.trim() : null;
}

/** Asks for a file on `source`. Resolves its path, or `null` when cancelled. */
export async function pickFile(source: FsSource, start?: string): Promise<string | null> {
  if (source.type === 'local' && hasNativeDialogs()) {
    try {
      const { open } = await import('@tauri-apps/plugin-dialog');
      const picked = await open({
        directory: false,
        multiple: false,
        title: i18n.t('editor.openFile'),
        ...(start ? { defaultPath: start } : {}),
      });
      return typeof picked === 'string' ? picked : null;
    } catch {
      // No system dialog: ask for a path below.
    }
  }
  const path = await askText({
    title: i18n.t('editor.openFile'),
    label: i18n.t('editor.filePath'),
    initial: start ? `${start.replace(/[\\/]+$/, '')}/` : '',
    confirm: i18n.t('editor.open'),
  });
  return path?.trim() ? path.trim() : null;
}
