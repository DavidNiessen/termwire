// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Trusted folders: code from a project in one may run on this device (language servers, the
 * repository's git hooks and filters). The core checks the list (`trust.rs`); it is kept with
 * the language servers' settings (`editor-lsp`), on this device only.
 */
import { askConfirm } from '@/components/ask';
import i18n from '@/lib/i18n';

import { isSameOrInside } from '../sftp/paths';
import { loadPrefs, savePrefs } from './lsp/manager';

/** Whether `folder` (on this device) is trusted, as the saved list says. */
export async function isTrusted(folder: string): Promise<boolean> {
  return (await loadPrefs()).trusted.some((t) => isSameOrInside(t, folder));
}

/** Asks whether to trust `folder` (on this device) and trusts it; whether it is trusted now. */
export async function askTrustFolder(folder: string): Promise<boolean> {
  if (await isTrusted(folder)) return true;
  const name = folder.split(/[\\/]/).filter(Boolean).pop() ?? folder;
  const ok = await askConfirm({
    title: i18n.t('trust.title', { name }),
    description: i18n.t('trust.body', { folder }),
    confirm: i18n.t('trust.confirm'),
  });
  if (!ok) return false;
  const prefs = await loadPrefs();
  await savePrefs({ ...prefs, trusted: [...prefs.trusted, folder] });
  return true;
}
