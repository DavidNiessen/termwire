// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * What the archive viewer does with entries: open one read-only in a new document (text in
 * the editor with its language, images, audio, video and PDFs in their viewers, anything else
 * as hex), and extract entries into a folder, asking before files that exist are replaced.
 */
import { Channel } from '@tauri-apps/api/core';
import { toast } from 'sonner';

import { askConfirm, askText } from '@/components/ask';
import {
  commands,
  errorMessage,
  hasNativeDialogs,
  type ArchiveEntry,
  type ArchiveExtractReport,
  type ArchiveProgress,
} from '@/lib/ipc';
import i18n from '@/lib/i18n';
import type { FileRef } from '@/stores/app';

import { refreshFiles } from '../../files/actions';
import { joinPath, parentDir } from '../../sftp/paths';
import { languageOfText, newSnapshot, newVirtualDoc } from '../documents';
import { fileName, viewerFor } from '../fileTypes';
import { docKey, showDoc, useEditor } from '../store';
import { extractFolderName } from './archive';
import { formatBytes } from './common';

const t = (key: string, opts: Record<string, unknown> = {}) => i18n.t(key, opts);

/** Largest entry opened in a document. */
const MAX_ENTRY_BYTES = 32 * 1024 * 1024;
/** Kinds shown from the entry's bytes (not decoded as text). */
const MEDIA = new Set(['image', 'video', 'audio', 'pdf']);

/** Documents opened from archives (archive + entry → document id), reused while open. */
const opened = new Map<string, string>();

function fromBase64(b64: string): Uint8Array {
  return Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
}

/** The title of an entry's document: `archive.zip › path/in/archive`. */
export function entryTitle(archive: string, entry: string): string {
  return `${fileName(archive)} › ${entry}`;
}

/** Opens file `entry` of `archive` read-only in a new document of editor pane `tabId`. */
export async function openArchiveEntry(
  tabId: string,
  archive: FileRef,
  entry: ArchiveEntry,
): Promise<void> {
  const key = `${docKey(archive)}\n${entry.path}`;
  const known = opened.get(key);
  if (known && useEditor.getState().docs[known]) {
    showDoc(tabId, known, false);
    return;
  }
  const name = fileName(entry.path);
  if (entry.encrypted) {
    toast.error(t('archive.encrypted', { name }));
    return;
  }
  const viewer = viewerFor(entry.path);
  // SVGs are text, but show as images.
  const media = MEDIA.has(viewer);
  try {
    const c = await commands.archiveReadEntry(
      archive.source,
      archive.path,
      entry.path,
      MAX_ENTRY_BYTES,
      media,
    );
    if (c.tooLarge) {
      toast.error(t('archive.entryTooLarge', { name, size: formatBytes(c.size ?? 0) }));
      return;
    }
    const title = entryTitle(archive.path, entry.path);
    let id: string;
    if (c.text !== null) {
      const language = await languageOfText(entry.path, c.text);
      const shown = viewer === 'markdown' || viewer === 'table' ? viewer : 'text';
      id = newSnapshot(title, c.text, language, shown);
    } else {
      id = newVirtualDoc(title, media ? viewer : 'hex', fromBase64(c.data ?? ''));
    }
    opened.set(key, id);
    showDoc(tabId, id, false);
  } catch (e) {
    toast.error(t('archive.openFailed', { name, error: errorMessage(e) }));
  }
}

/**
 * Asks where to extract `archive`: a folder picker on this device, a path on hosts (and in
 * the browser mock). Suggests a folder named after the archive next to it.
 */
async function askDestination(archive: FileRef): Promise<string | null> {
  const dir = parentDir(archive.path) ?? archive.path;
  if (archive.source.type === 'local' && hasNativeDialogs()) {
    try {
      const { open } = await import('@tauri-apps/plugin-dialog');
      const picked = await open({
        directory: true,
        title: t('archive.extractTo'),
        defaultPath: dir,
      });
      return typeof picked === 'string' ? picked : null;
    } catch {
      // No native dialog: ask for the path instead.
    }
  }
  const p = await askText({
    title: t('archive.extractTo'),
    description: t('archive.extractToHint'),
    label: t('archive.destination'),
    initial: joinPath(dir, extractFolderName(archive.path)),
    confirm: t('archive.extract'),
  });
  return p?.trim() ? p.trim() : null;
}

function merge(a: ArchiveExtractReport, b: ArchiveExtractReport): ArchiveExtractReport {
  return {
    files: a.files + b.files,
    dirs: a.dirs + b.dirs,
    bytes: (a.bytes ?? 0) + (b.bytes ?? 0),
    existing: b.existing,
    skipped: [...a.skipped, ...b.skipped],
    skippedTotal: a.skippedTotal + b.skippedTotal,
  };
}

/** A line about the entries that were not extracted, or `null`. */
export function skippedSummary(r: ArchiveExtractReport): string | null {
  const parts: string[] = [];
  if (r.existing.length > 0) parts.push(t('archive.keptExisting', { count: r.existing.length }));
  if (r.skippedTotal > 0) {
    const reasons = [...new Set(r.skipped.map((s) => t(`archive.skip.${s.reason}`)))];
    parts.push(t('archive.skipped', { count: r.skippedTotal, reasons: reasons.join(', ') }));
  }
  return parts.length > 0 ? parts.join(' ') : null;
}

/**
 * Extracts `entries` of `archive` (all of them with `null`) into a folder the user picks,
 * with progress in a toast. Files that exist are kept unless the user agrees to replace them.
 */
export async function extractArchive(archive: FileRef, entries: string[] | null): Promise<void> {
  const name = fileName(archive.path);
  const dest = await askDestination(archive);
  if (!dest) return;
  let toastId: string | number = toast.loading(t('archive.extracting', { name }));
  const run = (only: string[] | null, overwrite: boolean) => {
    const progress = new Channel<ArchiveProgress>();
    progress.onmessage = (p) =>
      toast.loading(
        t('archive.extractingProgress', { count: p.files, size: formatBytes(p.bytes ?? 0) }),
        { id: toastId },
      );
    return commands.archiveExtract(
      { source: archive.source, path: archive.path, entries: only, destDir: dest, overwrite },
      progress,
    );
  };
  try {
    let report = await run(entries, false);
    if (report.existing.length > 0) {
      toast.dismiss(toastId);
      // The result gets a toast of its own: one with the dismissed toast's id would be removed
      // with it if it is still leaving when the user answers.
      toastId = `archive-${crypto.randomUUID()}`;
      const shown = report.existing.slice(0, 5).join(', ');
      const more = report.existing.length > 5 ? ' …' : '';
      const replace = await askConfirm({
        title: t('archive.overwriteTitle', { count: report.existing.length }),
        description: t('archive.overwriteBody', { names: `${shown}${more}`, dest }),
        confirm: t('archive.overwrite'),
        cancel: t('archive.keepExisting'),
        danger: true,
      });
      if (replace) {
        toast.loading(t('archive.extracting', { name }), { id: toastId });
        report = merge(report, await run(report.existing, true));
      }
    }
    void refreshFiles(archive.source);
    const note = skippedSummary(report);
    toast.success(
      t('archive.extracted', { count: report.files, size: formatBytes(report.bytes ?? 0), dest }),
      { id: toastId, description: note ?? undefined },
    );
  } catch (e) {
    void refreshFiles(archive.source);
    toast.error(t('archive.extractFailed', { name, error: errorMessage(e) }), { id: toastId });
  }
}
