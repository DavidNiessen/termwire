// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Imported fonts and background images. Each lives in a vault settings document of its own
 * (`asset-<id>`: name, MIME type and base64 data), so it syncs, and in an IndexedDB cache on
 * this device, so it is there before the vault is unlocked (lock screen, first paint).
 * Themes refer to them as `asset:<id>`; the `themes` document lists them (AssetMeta).
 */
import { commands } from '@/lib/ipc';

import { assetFontFamily } from './derive';
import type { AssetMeta } from './store';

export interface AssetRecord {
  id: string;
  name: string;
  kind: 'font' | 'image';
  mime: string;
  /** Base64 of the file. */
  data: string;
}

/** Largest font file accepted. */
export const MAX_FONT_BYTES = 2 * 1024 * 1024;
/** Images are re-encoded to at most this many pixels on their longer side… */
export const MAX_IMAGE_SIDE = 2560;
/** …and must then fit in this many bytes. */
export const MAX_IMAGE_BYTES = 3 * 1024 * 1024;

export const FONT_TYPES: Record<string, string> = {
  ttf: 'font/ttf',
  otf: 'font/otf',
  woff: 'font/woff',
  woff2: 'font/woff2',
};

export class AssetError extends Error {}

const DB = 'termwire-assets';
const STORE = 'assets';

function openDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  return new Promise((resolve) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => {
      req.result.createObjectStore(STORE, { keyPath: 'id' });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => resolve(null);
  });
}

async function idb<T>(
  mode: IDBTransactionMode,
  fn: (store: IDBObjectStore) => IDBRequest,
): Promise<T | undefined> {
  const db = await openDb();
  if (!db) return undefined;
  return new Promise((resolve) => {
    const req = fn(db.transaction(STORE, mode).objectStore(STORE));
    req.onsuccess = () => resolve(req.result as T);
    req.onerror = () => resolve(undefined);
  });
}

export function newAssetId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(8));
  return [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export function docName(id: string): string {
  return `asset-${id}`;
}

function isRecord(v: unknown): v is AssetRecord {
  const r = v as Partial<AssetRecord> | null;
  return (
    typeof r?.id === 'string' &&
    typeof r.name === 'string' &&
    (r.kind === 'font' || r.kind === 'image') &&
    typeof r.mime === 'string' &&
    typeof r.data === 'string'
  );
}

/** The asset from this device's cache, or else the vault (then cached). */
export async function loadAsset(id: string): Promise<AssetRecord | null> {
  const cached = await idb<AssetRecord>('readonly', (s) => s.get(id));
  if (isRecord(cached)) return cached;
  try {
    const stored = await commands.getSettings(docName(id));
    if (!isRecord(stored)) return null;
    await idb('readwrite', (s) => s.put(stored));
    return stored;
  } catch {
    // Locked vault: only the cache is there.
    return null;
  }
}

/** Saves an asset in the vault and the cache. */
export async function storeAsset(record: AssetRecord): Promise<AssetMeta> {
  await commands.saveSettings(docName(record.id), record, false);
  await idb('readwrite', (s) => s.put(record));
  return {
    id: record.id,
    name: record.name,
    kind: record.kind,
    mime: record.mime,
    size: Math.floor((record.data.length * 3) / 4),
  };
}

/** Removes an asset from the cache and empties its vault document. */
export async function removeAsset(id: string): Promise<void> {
  await idb('readwrite', (s) => s.delete(id));
  await commands.saveSettings(docName(id), {}, false).catch(() => undefined);
}

export function bytesToBase64(bytes: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(bin);
}

export function base64ToBytes(data: string): Uint8Array<ArrayBuffer> {
  const bin = atob(data);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export function dataUrl(record: AssetRecord): string {
  return `data:${record.mime};base64,${record.data}`;
}

/** Reads a font file the user picked. */
export async function fontFromFile(file: File): Promise<AssetRecord> {
  const ext = file.name.split('.').pop()?.toLowerCase() ?? '';
  const mime = FONT_TYPES[ext];
  if (!mime) throw new AssetError('Choose a .ttf, .otf, .woff or .woff2 font file.');
  if (file.size > MAX_FONT_BYTES) throw new AssetError('The font file is larger than 2 MB.');
  const bytes = new Uint8Array(await file.arrayBuffer());
  // It must load as a font.
  const face = new FontFace('termwire-font-check', bytes);
  await face.load().catch(() => {
    throw new AssetError('This file is not a font Termwire can use.');
  });
  const name = file.name.replace(/\.[^.]+$/, '').slice(0, 60);
  return { id: newAssetId(), name, kind: 'font', mime, data: bytesToBase64(bytes) };
}

/** Reads an image the user picked, scaled down and re-encoded (WebP, or JPEG). */
export async function imageFromFile(file: File): Promise<AssetRecord> {
  if (!file.type.startsWith('image/')) throw new AssetError('Choose an image file.');
  const bitmap = await createImageBitmap(file).catch(() => {
    throw new AssetError('This image cannot be read.');
  });
  const scale = Math.min(1, MAX_IMAGE_SIDE / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  canvas.getContext('2d')?.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  const webp = canvas.toDataURL('image/webp', 0.86);
  const url = webp.startsWith('data:image/webp') ? webp : canvas.toDataURL('image/jpeg', 0.86);
  const [head = '', data = ''] = url.split(',');
  const mime = /data:([^;]+)/.exec(head)?.[1] ?? 'image/jpeg';
  if ((data.length * 3) / 4 > MAX_IMAGE_BYTES) throw new AssetError('The image is too large.');
  const name = file.name.replace(/\.[^.]+$/, '').slice(0, 60);
  return { id: newAssetId(), name, kind: 'image', mime, data };
}

const loaded = new Map<string, Promise<void>>();

/** Registers an imported font with the document (once), under its asset family name. */
export function registerFont(id: string): Promise<void> {
  let p = loaded.get(id);
  if (!p) {
    p = loadAsset(id).then(async (record) => {
      if (record?.kind !== 'font' || typeof FontFace === 'undefined') return;
      const face = new FontFace(assetFontFamily(id), base64ToBytes(record.data));
      document.fonts.add(await face.load());
    });
    p.catch(() => loaded.delete(id));
    loaded.set(id, p);
  }
  return p;
}
