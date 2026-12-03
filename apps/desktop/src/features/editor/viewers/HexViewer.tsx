// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Binary files (and files too large for the editor) as hex and ASCII, 16 bytes per row. Only
 * the rows on screen are read from the file, in 64 KiB pieces, so even huge files open at once.
 *
 * A cursor (and a selection, with Shift) moves through the bytes with the mouse or the keys;
 * the data inspector reads the bytes at the cursor as numbers and text, and a search finds
 * bytes (hex) or text. Binary files up to [`MAX_EDIT_BYTES`] can be edited in place: typing
 * hex digits (or characters, in the text column) overwrites bytes, with undo and redo; saving
 * writes them to the file.
 */
import { readText } from '@tauri-apps/plugin-clipboard-manager';
import { useQueries } from '@tanstack/react-query';
import { Binary, Redo2, RotateCcw, Search, Undo2 } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';

import { Input } from '@/components/ui/input';
import { cn } from '@/lib/cn';
import { commands, isTauri } from '@/lib/ipc';

import { copyText } from '../../files/actions';
import { modelOf } from '../documents';
import { sourceKey, type EditorDoc } from '../store';
import { virtualBytes } from '../virtualFiles';
import { BarText, formatBytes, Gap, ToolButton, ViewerBar } from './common';
import {
  decodeBase64,
  discardHex,
  editBytes,
  findNext,
  inspectBytes,
  MAX_EDIT_BYTES,
  patched,
  readBytes,
  redoHex,
  searchBytes,
  undoHex,
  useHexEdits,
} from './hexEdits';
import { useImageSessions } from './imageSessions';

const ROW = 22;
const PER_ROW = 16;
const CHUNK = 64 * 1024;
const MAX_ROWS = 1_000_000;
/** Most bytes copied (or pasted) at once. */
const MAX_CLIP = 1024 * 1024;

type Pane = 'hex' | 'text';

function isPrintable(b: number): boolean {
  return b >= 0x20 && b < 0x7f;
}

async function clipboardText(): Promise<string> {
  return isTauri() ? readText() : navigator.clipboard.readText();
}

export function HexViewer({ doc }: { doc: EditorDoc }) {
  const { t } = useTranslation();
  const box = useRef<HTMLDivElement>(null);
  const [scroll, setScroll] = useState(0);
  const [height, setHeight] = useState(400);
  const [goto, setGoto] = useState('');
  const [cursor, setCursor] = useState(0);
  const [anchor, setAnchor] = useState<number | null>(null);
  const [pane, setPane] = useState<Pane>('hex');
  /** The high nibble of the cursor's byte was just typed (the next digit is its low one). */
  const [lowNibble, setLowNibble] = useState(false);
  const [query, setQuery] = useState('');
  const [hexQuery, setHexQuery] = useState(true);
  const [searching, setSearching] = useState(false);
  /** The running search's stop flag. */
  const search = useRef<{ cancelled: boolean } | null>(null);
  const [littleEndian, setLittleEndian] = useState(true);
  const session = useHexEdits((s) => s.sessions[doc.id]);
  const edits = session?.bytes;

  const size = doc.size ?? 0;
  const rows = Math.min(Math.ceil(size / PER_ROW), MAX_ROWS);
  const first = Math.floor(scroll / ROW);
  const visible = Math.ceil(height / ROW) + 1;
  const from = first * PER_ROW;
  // One more row, so the inspector has the bytes after a cursor on the last row.
  const to = Math.min(size, (first + visible + 1) * PER_ROW);
  const chunks: number[] = [];
  for (let c = Math.floor(from / CHUNK); c * CHUNK < to; c++) chunks.push(c);
  // Files shown only here (not text documents switched to hex, nor images being edited).
  const imageEdits = useImageSessions((st) => doc.id in st.sessions);
  const editable =
    !doc.tooLarge &&
    doc.ref !== null &&
    size > 0 &&
    size <= MAX_EDIT_BYTES &&
    !imageEdits &&
    modelOf(doc.id) === null;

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
          ? decodeBase64(await commands.fsReadRange(doc.ref.source, doc.ref.path, c * CHUNK, CHUNK))
          : new Uint8Array(),
      staleTime: Infinity,
      enabled: Boolean(doc.ref),
    })),
  });
  const byte = (offset: number): number | null => {
    if (offset < 0 || offset >= size) return null;
    const edited = edits?.get(offset);
    if (edited !== undefined) return edited;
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

  // A search still running stops with the view.
  useEffect(
    () => () => {
      if (search.current) search.current.cancelled = true;
    },
    [],
  );

  const selStart = anchor === null ? cursor : Math.min(anchor, cursor);
  const selEnd = anchor === null ? cursor : Math.max(anchor, cursor);

  /** Moves the cursor to `offset` (extending the selection with `extend`) and shows it. */
  const moveTo = (offset: number, extend = false) => {
    if (size === 0) return;
    const o = Math.max(0, Math.min(size - 1, offset));
    if (extend) setAnchor((a) => a ?? cursor);
    else setAnchor(null);
    setCursor(o);
    setLowNibble(false);
    const el = box.current;
    if (!el) return;
    const top = Math.floor(o / PER_ROW) * ROW;
    if (top < el.scrollTop) el.scrollTop = top;
    else if (top + ROW > el.scrollTop + el.clientHeight) el.scrollTop = top + ROW - el.clientHeight;
  };

  const jump = () => {
    const s = goto.trim();
    const n = s.toLowerCase().startsWith('0x') ? parseInt(s, 16) : Number(s);
    if (!Number.isFinite(n) || s === '') return;
    moveTo(n);
    box.current?.focus();
  };

  const find = async () => {
    if (!doc.ref) return;
    const needle = searchBytes(query, hexQuery);
    if (!needle) {
      toast.error(t('viewer.hexBadQuery'));
      return;
    }
    if (search.current) search.current.cancelled = true;
    const signal = { cancelled: false };
    search.current = signal;
    setSearching(true);
    try {
      // After a match (selected), the next one; otherwise from the cursor.
      const start = anchor !== null ? selStart + 1 : cursor;
      const hit = await findNext(
        doc.ref.source,
        doc.ref.path,
        size,
        needle,
        start >= size ? 0 : start,
        edits ?? new Map(),
        signal,
      );
      if (signal.cancelled) return;
      if (hit === null) toast.info(t('viewer.hexNotFound'));
      else {
        // The match is selected, with the cursor (and the inspector) at its start.
        moveTo(hit);
        setAnchor(hit + needle.length - 1);
      }
    } catch (e) {
      toast.error(String(e));
    } finally {
      if (search.current === signal) {
        search.current = null;
        setSearching(false);
      }
    }
  };

  /** The selected bytes (edited), read from the file if they are not on screen. */
  const selected = async (): Promise<Uint8Array | null> => {
    if (!doc.ref) return null;
    const len = Math.min(selEnd - selStart + 1, MAX_CLIP);
    const data = await readBytes(doc.ref.source, doc.ref.path, selStart, len);
    return patched(data, selStart, edits ?? new Map());
  };

  const copy = async () => {
    const data = await selected();
    if (!data) return;
    await copyText(
      pane === 'hex'
        ? Array.from(data, (b) => b.toString(16).padStart(2, '0')).join(' ')
        : Array.from(data, (b) => (isPrintable(b) ? String.fromCharCode(b) : '.')).join(''),
    );
  };

  const paste = async () => {
    if (!editable) return;
    const text = await clipboardText().catch(() => '');
    const data = pane === 'hex' ? searchBytes(text, true) : new TextEncoder().encode(text);
    if (!data || data.length === 0) {
      toast.error(t('viewer.hexBadPaste'));
      return;
    }
    const n = Math.min(data.length, size - cursor, MAX_CLIP);
    editBytes(
      doc.id,
      Array.from(data.subarray(0, n), (b, i) => [cursor + i, b] as const),
    );
    moveTo(cursor + n);
  };

  const typeHex = (digit: number) => {
    const cur = byte(cursor);
    if (cur === null) return;
    if (!lowNibble) {
      editBytes(doc.id, [[cursor, (digit << 4) | (cur & 0x0f)]]);
      setAnchor(null);
      setLowNibble(true);
    } else {
      editBytes(doc.id, [[cursor, (cur & 0xf0) | digit]]);
      moveTo(cursor + 1);
    }
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const mod = e.ctrlKey || e.metaKey;
    const page = Math.max(1, visible - 2) * PER_ROW;
    const moves: Record<string, number> = {
      ArrowLeft: cursor - 1,
      ArrowRight: cursor + 1,
      ArrowUp: cursor - PER_ROW,
      ArrowDown: cursor + PER_ROW,
      PageUp: cursor - page,
      PageDown: cursor + page,
      Home: mod ? 0 : cursor - (cursor % PER_ROW),
      End: mod ? size - 1 : cursor - (cursor % PER_ROW) + PER_ROW - 1,
    };
    const target = moves[e.key];
    if (target !== undefined && !e.altKey) {
      e.preventDefault();
      moveTo(target, e.shiftKey);
      return;
    }
    if (e.key === 'Tab' && !mod) {
      e.preventDefault();
      setPane((p) => (p === 'hex' ? 'text' : 'hex'));
      setLowNibble(false);
      return;
    }
    if (mod && !e.altKey) {
      const k = e.key.toLowerCase();
      if (k === 'c') void copy();
      else if (k === 'v') void paste();
      else if (k === 'a') {
        setAnchor(0);
        setCursor(size - 1);
      } else if (k === 'z' && !e.shiftKey) undoHex(doc.id);
      else if (k === 'y' || (k === 'z' && e.shiftKey)) redoHex(doc.id);
      else return;
      e.preventDefault();
      e.stopPropagation();
      return;
    }
    if (!editable || e.altKey || e.key.length !== 1) return;
    if (pane === 'hex') {
      if (!/^[\da-f]$/i.test(e.key)) return;
      e.preventDefault();
      typeHex(parseInt(e.key, 16));
    } else {
      const code = e.key.charCodeAt(0);
      if (!isPrintable(code)) return;
      e.preventDefault();
      editBytes(doc.id, [[cursor, code]]);
      moveTo(cursor + 1);
    }
  };

  /** The byte (and column) under a pointer event, from the cell's data attributes. */
  const cellAt = (e: React.MouseEvent): { offset: number; pane: Pane } | null => {
    const el = (e.target as HTMLElement).closest<HTMLElement>('[data-o]');
    if (!el) return null;
    return { offset: Number(el.dataset.o), pane: el.dataset.pane === 'text' ? 'text' : 'hex' };
  };

  const cellClass = (o: number) =>
    cn(
      o === cursor
        ? 'bg-accent text-accent-fg rounded-[3px]'
        : o >= selStart && o <= selEnd && anchor !== null
          ? 'bg-accent-soft'
          : null,
      o !== cursor && edits?.has(o) && 'text-warning font-bold',
    );

  const lines = [];
  for (let r = first; r < Math.min(rows, first + visible); r++) {
    const base = r * PER_ROW;
    const hex = [];
    const ascii = [];
    for (let i = 0; i < PER_ROW; i++) {
      const o = base + i;
      if (i > 0) hex.push(i === 8 ? '  ' : ' ');
      if (o >= size) {
        hex.push('  ');
        continue;
      }
      const b = byte(o);
      hex.push(
        <span
          key={i}
          data-o={o}
          data-pane="hex"
          className={cn(pane !== 'hex' && o === cursor && 'opacity-60', cellClass(o))}
        >
          {b === null ? '··' : b.toString(16).padStart(2, '0')}
        </span>,
      );
      ascii.push(
        <span
          key={i}
          data-o={o}
          data-pane="text"
          className={cn(pane !== 'text' && o === cursor && 'opacity-60', cellClass(o))}
        >
          {b === null ? '·' : isPrintable(b) ? String.fromCharCode(b) : '.'}
        </span>,
      );
    }
    lines.push(
      <div
        key={r}
        className="absolute inset-x-0 flex gap-6 px-4 whitespace-pre"
        style={{ top: r * ROW, height: ROW, lineHeight: `${String(ROW)}px` }}
      >
        <span className="text-subtle select-none">{base.toString(16).padStart(8, '0')}</span>
        <span className="text-text">{hex}</span>
        <span className="text-muted">{ascii}</span>
      </div>,
    );
  }

  const inspectorBytes = Array.from({ length: 8 }, (_, i) => byte(cursor + i));
  const inspected = size > 0 ? inspectBytes(inspectorBytes, littleEndian) : [];
  const edited = edits?.size ?? 0;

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
            className="h-7 w-56 font-mono text-[12.5px]"
          />
        </form>
        <form
          role="search"
          className="ml-1 flex items-center gap-0.5"
          onSubmit={(e) => {
            e.preventDefault();
            void find();
          }}
        >
          <div className="relative">
            <Search className="text-subtle absolute top-1/2 left-2 size-3.5 -translate-y-1/2" />
            <Input
              aria-label={t('viewer.hexSearch')}
              placeholder={hexQuery ? t('viewer.hexSearchBytes') : t('viewer.hexSearchText')}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              className="h-7 w-48 pl-7 font-mono text-[12.5px]"
            />
          </div>
          <ToolButton
            label={t('viewer.hexSearchAsHex')}
            pressed={hexQuery}
            onClick={() => setHexQuery((h) => !h)}
          >
            <Binary />
          </ToolButton>
          {searching ? <BarText>{t('viewer.hexSearching')}</BarText> : null}
        </form>
        <Gap />
        {editable ? (
          <>
            {edited > 0 ? <BarText>{t('viewer.hexEdited', { count: edited })}</BarText> : null}
            <ToolButton
              label={t('imageEdit.undo')}
              disabled={!session || session.at === 0}
              onClick={() => undoHex(doc.id)}
            >
              <Undo2 />
            </ToolButton>
            <ToolButton
              label={t('imageEdit.redo')}
              disabled={!session || session.at >= session.steps.length}
              onClick={() => redoHex(doc.id)}
            >
              <Redo2 />
            </ToolButton>
            <ToolButton
              label={t('viewer.hexRevert')}
              disabled={!session}
              onClick={() => discardHex(doc.id)}
            >
              <RotateCcw />
            </ToolButton>
          </>
        ) : null}
        {rows === MAX_ROWS ? <BarText>{t('viewer.hexTruncated')}</BarText> : null}
        <BarText>{formatBytes(size)}</BarText>
      </ViewerBar>
      <div
        ref={box}
        role="textbox"
        aria-multiline="true"
        aria-readonly={!editable}
        tabIndex={0}
        aria-label={t('viewer.hex', { name: doc.name })}
        aria-roledescription={editable ? t('viewer.hexEditor') : undefined}
        onScroll={(e) => setScroll(e.currentTarget.scrollTop)}
        onKeyDown={onKeyDown}
        onMouseDown={(e) => {
          const cell = cellAt(e);
          if (!cell || e.button !== 0) return;
          e.preventDefault();
          box.current?.focus();
          setPane(cell.pane);
          moveTo(cell.offset, e.shiftKey);
        }}
        onMouseMove={(e) => {
          if (e.buttons !== 1) return;
          const cell = cellAt(e);
          if (cell && cell.offset !== cursor) moveTo(cell.offset, true);
        }}
        className="relative min-h-0 flex-1 cursor-text overflow-auto font-mono text-[12.5px] outline-none select-none"
      >
        <div className="relative" style={{ height: rows * ROW + 8 }}>
          {lines}
        </div>
      </div>
      {size > 0 ? (
        <footer
          aria-label={t('viewer.hexInspector')}
          className="text-muted flex shrink-0 flex-wrap items-center gap-x-4 gap-y-0.5 border-t border-[var(--border)] px-3 py-1.5 font-mono text-[11.5px]"
        >
          <span>
            <span className="text-subtle">{t('viewer.hexOffset')} </span>
            <span className="text-text" data-hex-cursor>
              0x{cursor.toString(16).toUpperCase()}
            </span>{' '}
            ({cursor})
          </span>
          {anchor !== null ? (
            <span>
              <span className="text-subtle">{t('viewer.hexSelection')} </span>
              {selEnd - selStart + 1}
            </span>
          ) : null}
          {inspected.map((i) => (
            <span key={i.label}>
              <span className="text-subtle">{i.label} </span>
              <span className="text-text">{i.value}</span>
            </span>
          ))}
          <button
            type="button"
            onClick={() => setLittleEndian((l) => !l)}
            className="text-accent-text hover:underline"
            aria-label={t('viewer.hexEndian')}
          >
            {littleEndian ? 'LE' : 'BE'}
          </button>
        </footer>
      ) : null}
    </div>
  );
}
