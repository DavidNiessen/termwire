// SPDX-License-Identifier: GPL-3.0-or-later
/** Opening links shown in a terminal (OSC 8 hyperlinks and detected URLs). */
import { openUrl } from '@tauri-apps/plugin-opener';
import type { ILinkHandler } from '@xterm/xterm';

import { askConfirm } from '@/components/ask';
import i18n from '@/lib/i18n';

/** Opens a web or mail link in the browser after the user confirmed it; others are ignored. */
export async function confirmAndOpen(uri: string): Promise<void> {
  let url: URL;
  try {
    url = new URL(uri);
  } catch {
    return;
  }
  if (!['http:', 'https:', 'mailto:'].includes(url.protocol)) return;
  const ok = await askConfirm({
    title: i18n.t('terminal.openLinkTitle'),
    description: url.href,
    confirm: i18n.t('terminal.openLink'),
  });
  if (ok) await openUrl(url.href);
}

/**
 * xterm's handler for OSC 8 links: confirmed in the app's own dialog, instead of xterm's
 * default (`window.confirm`, then `window.open` of any URL).
 */
export const linkHandler: ILinkHandler = {
  activate: (_e, uri) => {
    void confirmAndOpen(uri);
  },
  allowNonHttpProtocols: false,
};
