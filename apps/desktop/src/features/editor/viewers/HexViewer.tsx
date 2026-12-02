// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Binary files (and files too large for the editor) as hex and ASCII, 16 bytes per row. Only
 * the rows on screen are read from the file, in 64 KiB pieces, so even huge files open at once.
 */
import { useQueries } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { Input } from '@/components/ui/input';
import { commands } from '@/lib/ipc';

import { sourceKey, type EditorDoc } from '../store';
import { virtualBytes } from '../virtualFiles';
import { BarText, formatBytes, Gap, ViewerBar } from './common';

const ROW = 22;
const PER_ROW = 16;
const CHUNK = 64 * 1024;
const MAX_ROWS = 1_000_000;

function decode(b64: string): Uint8Array {
  return Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
}

export function HexViewer({ doc }: { doc: EditorDoc }) {
  const { t } = useTranslation();
  const box = useRef<HTMLDivElement>(null);
  const [scroll, setScroll] = useState(0);
  const [height, setHeight] = useState(400);
  const [goto, setGoto] = useState('');
  const size = doc.size ?? 0;
  const rows = Math.min(Math.ceil(size / PER_ROW), MAX_ROWS);
  const first = Math.floor(scroll / ROW);
  const visible = Math.ceil(height / ROW) + 1;
  const from = first * PER_ROW;
  const to = Math.min(size, (first + visible) * PER_ROW);
  const chunks: number[] = [];
  for (let c = Math.floor(from / CHUNK); c * CHUNK < to; c++) chunks.push(c);

  // A document without a file (an archive's entry) has its bytes in memory.
  const inMemory = doc.ref ? null : virtualBytes(doc.id);
  const results = useQueries({
    queries: chunks.map((c) => ({
      queryKey: [
        'hex',
        doc.ref ? sourceKey(doc.ref.source) : '',
        doc.ref?.path ?? '',
        doc.version ?? '',
        c,
      ],
      queryFn: async () =>
        doc.ref
          ? decode(await commands.fsReadRange(doc.ref.source, doc.ref.path, c * CHUNK, CHUNK))
          : new Uint8Array(),
      staleTime: Infinity,
      enabled: Boolean(doc.ref),
    })),
  });
  const byte = (offset: number): number | null => {
    if (inMemory) return inMemory[offset] ?? null;
    const c = Math.floor(offset / CHUNK);
    const data = results[chunks.indexOf(c)]?.data;
    return data ? (data[offset - c * CHUNK] ?? null) : null;
  };

  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setHeight(el.clientHeight));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const jump = () => {
    const n = goto.trim().toLowerCase().startsWith('0x')
      ? parseInt(goto.trim(), 16)
      : Number(goto.trim());
    if (!Number.isFinite(n) || !box.current) return;
    box.current.scrollTop = Math.floor(Math.max(0, Math.min(n, size)) / PER_ROW) * ROW;
  };

  const lines = [];
  for (let r = first; r < Math.min(rows, first + visible); r++) {
    const base = r * PER_ROW;
    const hex: string[] = [];
    let ascii = '';
    for (let i = 0; i < PER_ROW; i++) {
      const o = base + i;
      if (o >= size) {
        hex.push('  ');
        continue;
      }
      const b = byte(o);
      hex.push(b === null ? '··' : b.toString(16).padStart(2, '0'));
      ascii += b === null ? '·' : b >= 0x20 && b < 0x7f ? String.fromCharCode(b) : '.';
    }
    lines.push(
      <div
        key={r}
        className="absolute inset-x-0 flex gap-6 px-4 whitespace-pre"
        style={{ top: r * ROW, height: ROW, lineHeight: `${String(ROW)}px` }}
      >
        <span className="text-subtle">{base.toString(16).padStart(8, '0')}</span>
        <span className="text-text">
          {hex.slice(0, 8).join(' ')} {hex.slice(8).join(' ')}
        </span>
        <span className="text-muted">{ascii}</span>
      </div>,
    );
  }

  return (
    <div className="flex h-full min-h-0 flex-col">
      <ViewerBar>
        <form
          className="flex items-center gap-1"
          onSubmit={(e) => {
            e.preventDefault();
            jump();
          }}
        >
          <Input
            aria-label={t('viewer.goToOffset')}
            placeholder={t('viewer.goToOffset')}
            value={goto}
            onChange={(e) => setGoto(e.target.value)}
            className="h-7 w-60 font-mono text-[12.5px]"
          />
        </form>
        <Gap />
        {rows === MAX_ROWS ? <BarText>{t('viewer.hexTruncated')}</BarText> : null}
        <BarText>{formatBytes(size)}</BarText>
      </ViewerBar>
      <div
        ref={box}
        role="document"
        aria-label={t('viewer.hex', { name: doc.name })}
        onScroll={(e) => setScroll(e.currentTarget.scrollTop)}
        className="relative min-h-0 flex-1 overflow-auto font-mono text-[12.5px]"
      >
        <div className="relative" style={{ height: rows * ROW + 8 }}>
          {lines}
        </div>
      </div>
    </div>
  );
}
