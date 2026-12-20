// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Saving a file you may not write (`/etc/…` on a server) as root: the text is written to a
 * private temporary folder (mode 700) next to the file's machine, then `sudo tee` in the terminal
 * beside the editor copies it over the file — `sudo` asks for the password there, and the
 * file keeps its owner and mode. The temporary folder is removed whatever happens. Once the
 * file holds the text, the document counts as saved.
 */
import { toast } from 'sonner';

import i18n from '@/lib/i18n';
import { commands, errorMessage, newId } from '@/lib/ipc';
import { useApp } from '@/stores/app';

import { editorOfTab } from '../workspaces/paneFocus';
import { markSaved, modelOf } from './documents';
import { quotePath, toTerminal, windowsShell } from './run';
import { useEditor } from './store';
import { focusTerminalPane } from './terminal';

/** How long to wait for the password and the copy. */
const WAIT_MS = 5 * 60_000;
const POLL_MS = 1000;

/** The editor pane showing document `id` (the one you are in first). */
function tabOf(id: string): string | null {
  const { tabs, activeTab } = useApp.getState();
  const panes = useEditor.getState().panes;
  const shows = (paneId: string) => panes[paneId]?.docs.includes(id) ?? false;
  const here = editorOfTab(
    tabs.find((t) => t.id === activeTab),
    tabs,
  );
  if (here && shows(here.id)) return here.id;
  return tabs.find((t) => t.kind === 'editor' && shows(t.id))?.id ?? null;
}

/** The command that copies `tmpFile` over `path` as root and removes `tmpDir` either way. */
export function sudoCommand(path: string, tmpDir: string, tmpFile: string): string {
  const q = (p: string) => quotePath(p, false);
  return `sudo tee -- ${q(path)} < ${q(tmpFile)} > /dev/null; rm -rf -- ${q(tmpDir)}`;
}

/** Saves document `id` with `sudo` (see the module comment). */
export async function saveWithSudo(id: string): Promise<void> {
  const doc = useEditor.getState().docs[id];
  const model = modelOf(id);
  const tabId = tabOf(id);
  if (!doc?.ref || !model || !tabId) return;
  if (windowsShell(doc.ref.source)) {
    toast.error(i18n.t('editor.sudoUnavailable'));
    return;
  }
  const { source, path } = doc.ref;
  const text = model.getValue();
  const altVersion = model.getAlternativeVersionId();
  const tmpDir = `/tmp/termwire-sudo-${newId().replace(/[^\w-]/g, '')}`;
  const tmpFile = `${tmpDir}/content`;
  try {
    await commands.fsMkdir(source, tmpDir);
    await commands.fsChmod(source, tmpDir, 0o700);
    await commands.fsWriteText({
      source,
      path: tmpFile,
      text,
      encoding: doc.encoding,
      mode: { type: 'new' },
      staged: null,
    });
  } catch (e) {
    await commands.fsRemove(source, tmpDir, true).catch(() => undefined);
    toast.error(i18n.t('editor.saveFailed', { name: doc.name, error: errorMessage(e) }));
    return;
  }
  const term = toTerminal(tabId, sudoCommand(path, tmpDir, tmpFile));
  if (term) focusTerminalPane(term);
  toast.info(i18n.t('editor.sudoPassword'));
  // Wait until the file holds the text (sudo may first ask for the password).
  const until = Date.now() + WAIT_MS;
  while (Date.now() < until) {
    await new Promise((r) => setTimeout(r, POLL_MS));
    if (!(id in useEditor.getState().docs)) return;
    const now = await commands.fsReadText(source, path, null).catch(() => null);
    if (now?.text === text) {
      markSaved(id, altVersion, doc.encoding, now.version, now.size ?? text.length);
      toast.success(i18n.t('editor.saved', { name: doc.name }));
      return;
    }
  }
}
