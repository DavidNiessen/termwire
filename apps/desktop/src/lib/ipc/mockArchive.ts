// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Archives for the browser mock: reads zip (stored and deflate entries), tar, tar.gz and gz
 * files from the mock file system with the browser's `DecompressionStream`, so the archive
 * viewer can list, open and extract the sample archives (`~/Downloads/site-backup.zip`,
 * `~/Downloads/logs.tar.gz`). Mirrors the core's rules: unsafe names are reported, links are
 * never extracted, encrypted entries are refused.
 */

export interface MockArchiveEntry {
  path: string;
  size: number;
  compressedSize: number | null;
  mtime: number | null;
  kind: 'file' | 'dir' | 'symlink' | 'other';
  encrypted: boolean;
  linkTarget: string | null;
  unsafePath: boolean;
  /** The entry's bytes (files). */
  read: () => Promise<Uint8Array>;
}

export interface MockArchive {
  format: 'zip' | 'tar' | 'tar.gz' | 'gz';
  entries: MockArchiveEntry[];
  localTimes: boolean;
}

const fail = (code: string, message: string) => ({ code, message });

async function inflate(bytes: Uint8Array, format: 'deflate-raw' | 'gzip'): Promise<Uint8Array> {
  const stream = new Blob([bytes.slice()]).stream().pipeThrough(new DecompressionStream(format));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** `/`-separated, without `.` and empty parts (an absolute name keeps its leading `/`). */
export function displayPath(name: string): string {
  const parts = name
    .split(/[\\/]/)
    .filter((p) => p !== '' && p !== '.')
    .join('/');
  return /^[\\/]/.test(name) ? `/${parts}` : parts;
}

/** Whether entry `name` would land outside a destination folder. */
export function unsafeName(name: string): boolean {
  if (/^[\\/]/.test(name) || name.includes('\0')) return true;
  return name.split(/[\\/]/).some((p) => p === '..' || p.includes(':'));
}

function zipEntries(b: Uint8Array): MockArchiveEntry[] {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  let eocd = -1;
  for (let i = b.length - 22; i >= Math.max(0, b.length - 65_557); i--) {
    if (v.getUint32(i, true) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw fail('invalid', 'damaged zip archive: no central directory');
  const count = v.getUint16(eocd + 10, true);
  let at = v.getUint32(eocd + 16, true);
  const text = new TextDecoder();
  const out: MockArchiveEntry[] = [];
  for (let n = 0; n < count; n++) {
    if (v.getUint32(at, true) !== 0x02014b50) throw fail('invalid', 'damaged zip archive');
    const flags = v.getUint16(at + 8, true);
    const method = v.getUint16(at + 10, true);
    const time = v.getUint16(at + 12, true);
    const date = v.getUint16(at + 14, true);
    const csize = v.getUint32(at + 20, true);
    const usize = v.getUint32(at + 24, true);
    const nameLen = v.getUint16(at + 28, true);
    const extraLen = v.getUint16(at + 30, true);
    const commentLen = v.getUint16(at + 32, true);
    const attrs = v.getUint32(at + 38, true);
    const local = v.getUint32(at + 42, true);
    const name = text.decode(b.subarray(at + 46, at + 46 + nameLen));
    at += 46 + nameLen + extraLen + commentLen;
    const mode = attrs >>> 16;
    const kind = name.endsWith('/') ? 'dir' : (mode & 0o170000) === 0o120000 ? 'symlink' : 'file';
    const mtime = Date.UTC(
      (date >> 9) + 1980,
      ((date >> 5) & 15) - 1,
      date & 31,
      time >> 11,
      (time >> 5) & 63,
      (time & 31) * 2,
    );
    out.push({
      path: displayPath(name),
      size: usize,
      compressedSize: csize,
      mtime,
      kind,
      encrypted: (flags & 1) !== 0,
      linkTarget: null,
      unsafePath: unsafeName(name),
      read: async () => {
        const start = local + 30 + v.getUint16(local + 26, true) + v.getUint16(local + 28, true);
        const data = b.subarray(start, start + csize);
        if (method === 0) return data.slice();
        if (method === 8) return inflate(data, 'deflate-raw');
        throw fail('unsupported', `unsupported zip entry: compression method ${String(method)}`);
      },
    });
  }
  return out;
}

function octal(b: Uint8Array, from: number, len: number): number {
  const s = new TextDecoder().decode(b.subarray(from, from + len)).replace(/[\0 ]+/g, '');
  return s ? parseInt(s, 8) : 0;
}

function cString(b: Uint8Array, from: number, len: number): string {
  const part = b.subarray(from, from + len);
  const end = part.indexOf(0);
  return new TextDecoder().decode(end < 0 ? part : part.subarray(0, end));
}

function isTar(b: Uint8Array): boolean {
  return b.length >= 512 && cString(b, 257, 5) === 'ustar';
}

function tarEntries(b: Uint8Array): MockArchiveEntry[] {
  const out: MockArchiveEntry[] = [];
  let longName: string | null = null;
  for (let at = 0; at + 512 <= b.length;) {
    if (b.subarray(at, at + 512).every((x) => x === 0)) break;
    const size = octal(b, at + 124, 12);
    const type = String.fromCharCode(b[at + 156] ?? 48);
    const prefix = cString(b, at + 345, 155);
    const raw = longName ?? (prefix ? `${prefix}/${cString(b, at, 100)}` : cString(b, at, 100));
    const dataAt = at + 512;
    at = dataAt + Math.ceil(size / 512) * 512;
    if (type === 'L') {
      longName = cString(b, dataAt, size);
      continue;
    }
    longName = null;
    if (type === 'x' || type === 'g') continue;
    const path = displayPath(raw);
    if (!path) continue;
    const kind =
      type === '5'
        ? 'dir'
        : type === '2'
          ? 'symlink'
          : type === '0' || type === '\0'
            ? 'file'
            : 'other';
    out.push({
      path,
      size: kind === 'file' ? size : 0,
      compressedSize: null,
      mtime: octal(b, dataAt - 512 + 136, 12) * 1000,
      kind,
      encrypted: false,
      linkTarget: kind === 'symlink' ? cString(b, dataAt - 512 + 157, 100) : null,
      unsafePath: unsafeName(raw),
      read: () => Promise.resolve(b.slice(dataAt, dataAt + size)),
    });
  }
  return out;
}

/** Reads the archive in `bytes` (`name` names a single gzip file's entry). */
export async function readMockArchive(bytes: Uint8Array, name: string): Promise<MockArchive> {
  if (bytes[0] === 0x50 && bytes[1] === 0x4b)
    return { format: 'zip', entries: zipEntries(bytes), localTimes: true };
  if (bytes[0] === 0x1f && bytes[1] === 0x8b) {
    const inner = await inflate(bytes, 'gzip');
    if (isTar(inner)) return { format: 'tar.gz', entries: tarEntries(inner), localTimes: false };
    const base = name.split(/[\\/]/).pop() ?? name;
    const entry = /\.gz$/i.test(base) ? base.slice(0, -3) : `${base}.out`;
    return {
      format: 'gz',
      localTimes: false,
      entries: [
        {
          path: entry,
          size: inner.length,
          compressedSize: bytes.length,
          mtime: null,
          kind: 'file',
          encrypted: false,
          linkTarget: null,
          unsafePath: false,
          read: () => Promise.resolve(inner),
        },
      ],
    };
  }
  if (isTar(bytes)) return { format: 'tar', entries: tarEntries(bytes), localTimes: false };
  throw fail(
    'unsupported',
    'This is not a zip, tar or gzip archive (or its format is not supported).',
  );
}
