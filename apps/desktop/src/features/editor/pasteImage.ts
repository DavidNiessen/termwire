// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Images pasted into a Markdown document: the image is saved in an `images` folder next to the
 * document (on this device or on its server) and a link to it is inserted at the cursor.
 */
import type { editor as MonacoEditor, IDisposable } from 'monaco-editor';
import { toast } from 'sonner';

import i18n from '@/lib/i18n';
import { commands, errorMessage, isCmdError } from '@/lib/ipc';

import { joinPath } from '../sftp/paths';
import { docOfUri, writeBytes } from './documents';
import { parentPath } from './open';
import { useEditor } from './store';

/** The folder (next to the document) pasted images go to. */
export const IMAGE_FOLDER = 'images';
/** Largest image pasted. */
const MAX_IMAGE_BYTES = 20 * 1024 * 1024;

const EXTENSIONS: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/gif': 'gif',
  'image/webp': 'webp',
  'image/avif': 'avif',
  'image/bmp': 'bmp',
  'image/svg+xml': 'svg',
};

/** The first image on the clipboard (or in a drop), if any. */
export function imageOf(data: DataTransfer | null): File | null {
  if (!data) return null;
  for (const item of Array.from(data.items)) {
    if (item.kind === 'file' && item.type in EXTENSIONS) {
      const f = item.getAsFile();
      if (f) return f;
    }
  }
  return null;
}

/**
 * The file name for an image pasted into `docName` at `now`: the document's name, the time and
 * (when another file has it) a number, e.g. `notes-20261202-104512.png`.
 */
export function imageName(docName: string, type: string, now: Date, n = 1): string {
  const stem = docName.replace(/\.[^.]*$/, '').replace(/[^\w.-]+/g, '-') || 'image';
  const p = (v: number) => String(v).padStart(2, '0');
  const stamp = `${String(now.getFullYear())}${p(now.getMonth() + 1)}${p(now.getDate())}-${p(now.getHours())}${p(now.getMinutes())}${p(now.getSeconds())}`;
  const ext = EXTENSIONS[type] ?? 'png';
  return `${stem}-${stamp}${n > 1 ? `-${String(n)}` : ''}.${ext}`;
}

/** The Markdown that shows `name` (in the image folder): `![alt](images/name)`. */
export function imageMarkdown(name: string): string {
  const url = `${IMAGE_FOLDER}/${name}`.replace(
    /[ ()<>]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  return `![${name.replace(/\.[^.]*$/, '')}](${url})`;
}

/** Saves `image` next to the document of `ed` and inserts a link to it at the cursor. */
async function pasteImage(ed: MonacoEditor.ICodeEditor, image: File): Promise<void> {
  const model = ed.getModel();
  const id = model ? docOfUri(model.uri) : null;
  const doc = id ? useEditor.getState().docs[id] : undefined;
  if (!doc) return;
  if (!doc.ref) {
    toast.info(i18n.t('editor.pasteImageSaveFirst'));
    return;
  }
  if (image.size > MAX_IMAGE_BYTES) {
    toast.error(i18n.t('editor.pasteImageTooLarge'));
    return;
  }
  const { source } = doc.ref;
  const dir = joinPath(parentPath(doc.ref.path), IMAGE_FOLDER);
  const selection = ed.getSelection();
  try {
    const bytes = new Uint8Array(await image.arrayBuffer());
    await commands.fsMkdir(source, dir).catch(() => undefined);
    const now = new Date();
    let name = '';
    for (let n = 1; n <= 20; n++) {
      name = imageName(doc.name, image.type, now, n);
      try {
        await writeBytes({ source, path: joinPath(dir, name) }, bytes, { type: 'new' });
        break;
      } catch (e) {
        if (!(isCmdError(e) && e.code === 'conflict') || n === 20) throw e;
      }
    }
    const text = imageMarkdown(name);
    const at = selection ?? ed.getSelection();
    if (!at) return;
    ed.executeEdits('termwire.pasteImage', [{ range: at, text, forceMoveMarkers: true }]);
    ed.pushUndoStop();
    toast.success(i18n.t('editor.pasteImageSaved', { path: `${IMAGE_FOLDER}/${name}` }));
  } catch (e) {
    toast.error(i18n.t('editor.pasteImageFailed', { error: errorMessage(e) }));
  }
}

/** Lets images be pasted into Markdown documents shown by `ed`. */
export function installImagePaste(ed: MonacoEditor.ICodeEditor): IDisposable {
  const node = ed.getContainerDomNode();
  const onPaste = (e: ClipboardEvent) => {
    const model = ed.getModel();
    const lang = model?.getLanguageId();
    if (!model || (lang !== 'markdown' && lang !== 'mdx')) return;
    const id = docOfUri(model.uri);
    if (!id || useEditor.getState().docs[id]?.readOnly !== false) return;
    // An image copied from a web page comes with its HTML too: the image wins.
    const image = imageOf(e.clipboardData);
    if (!image) return;
    e.preventDefault();
    e.stopPropagation();
    void pasteImage(ed, image);
  };
  node.addEventListener('paste', onPaste, true);
  return { dispose: () => node.removeEventListener('paste', onPaste, true) };
}
