// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Bytes of documents that belong to no file (an entry opened from an archive): the hex view
 * reads them from here, images, audio and video get a `blob:` URL of them, PDFs get the bytes.
 * They are dropped with their document.
 */

interface VirtualFile {
  bytes: Uint8Array;
  url: string | null;
}

const files = new Map<string, VirtualFile>();

const MIME: Record<string, string> = {
  svg: 'image/svg+xml',
  svgz: 'image/svg+xml',
  png: 'image/png',
  apng: 'image/apng',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  jfif: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  avif: 'image/avif',
  bmp: 'image/bmp',
  ico: 'image/x-icon',
  mp4: 'video/mp4',
  m4v: 'video/mp4',
  webm: 'video/webm',
  ogv: 'video/ogg',
  mov: 'video/quicktime',
  mp3: 'audio/mpeg',
  m4a: 'audio/mp4',
  wav: 'audio/wav',
  ogg: 'audio/ogg',
  oga: 'audio/ogg',
  opus: 'audio/ogg',
  flac: 'audio/flac',
  pdf: 'application/pdf',
};

/** Keeps `bytes` as the content of document `id`. */
export function setVirtualFile(id: string, bytes: Uint8Array): void {
  dropVirtualFile(id);
  files.set(id, { bytes, url: null });
}

/** The bytes of document `id`, if it has no file of its own. */
export function virtualBytes(id: string): Uint8Array | null {
  return files.get(id)?.bytes ?? null;
}

/** A `blob:` URL of document `id`'s bytes (typed by the extension of `name`). */
export function virtualUrl(id: string, name: string): string | null {
  const f = files.get(id);
  if (!f) return null;
  if (!f.url) {
    const ext = name.split('.').pop()?.toLowerCase() ?? '';
    const type = MIME[ext] ?? 'application/octet-stream';
    f.url = URL.createObjectURL(new Blob([f.bytes.slice()], { type }));
  }
  return f.url;
}

/** Forgets document `id`'s bytes (it closed). */
export function dropVirtualFile(id: string): void {
  const f = files.get(id);
  if (f?.url) URL.revokeObjectURL(f.url);
  files.delete(id);
}

/** Forgets all of them (vault lock). */
export function dropAllVirtualFiles(): void {
  for (const id of [...files.keys()]) dropVirtualFile(id);
}
