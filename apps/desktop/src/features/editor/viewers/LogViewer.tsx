// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Large and growing text files (logs): opens at the end, loads earlier parts while scrolling
 * up, and follows the file as it grows (like `tail -f`), on this device and over SFTP. Lines
 * can be filtered; errors and warnings stand out. Only part of the file is kept in memory.
 */
import { ArrowDownToLine, ArrowUpToLine, Radio, Search, WrapText } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { Spinner } from '@/components/ui/controls';
import { Input } from '@/components/ui/input';
import { commands, errorMessage } from '@/lib/ipc';
import { cn } from '@/lib/cn';

import type { EditorDoc } from '../store';
import { BarText, formatBytes, Gap, ToolButton, ViewerBar } from './common';
import { ViewerError } from './ViewerError';

const ROW = 20;
const OVERSCAN = 20;
const CHUNK = 1024 * 1024;
/** Bytes read when opening (from the end). */
const INITIAL = 2 * CHUNK;
/** Most lines kept; the farthest from the view go first. */
const MAX_LINES = 200_000;
/** How often a followed file is checked for new content. */
const POLL_MS = 1000;
/** Longest line shown in full (longer ones are cut). */
const MAX_LINE = 4000;

function fromBase64(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function concat(a: Uint8Array, b: Uint8Array): Uint8Array {
  const out = new Uint8Array(a.length + b.length);
  out.set(a);
  out.set(b, a.length);
  return out;
}

const decoder = new TextDecoder('utf-8');
const decode = (b: Uint8Array) => decoder.decode(b).replace(/\r$/, '');

/**
 * Splits `bytes` at line feeds: the complete lines, their sizes in bytes (line feed included)
 * and the bytes after the last one.
 */
export function splitLines(bytes: Uint8Array): {
  lines: string[];
  sizes: number[];
  rest: Uint8Array;
} {
  const lines: string[] = [];
  const sizes: number[] = [];
  let start = 0;
  for (let i = 0; i < bytes.length; i++) {
    if (bytes[i] === 0x0a) {
      lines.push(decode(bytes.subarray(start, i)));
      sizes.push(i + 1 - start);
      start = i + 1;
    }
  }
  return { lines, sizes, rest: bytes.slice(start) };
}

/** The severity a log line shows, for its colour. */
export function levelOf(line: string): 'error' | 'warn' | null {
  if (/\b(?:error|err|fatal|crit(?:ical)?|panic|emerg|alert|exception)\b/i.test(line))
    return 'error';
  if (/\b(?:warn(?:ing)?)\b/i.test(line)) return 'warn';
  return null;
}

interface State {
  lines: string[];
  /** Size in bytes of each line (with its line feed). */
  sizes: number[];
  /** Byte offset where the loaded part starts (0: the start of the file). */
  start: number;
  /** `start` is the start of a line (`head` is empty), not the middle of one. */
  atLine: boolean;
  /** Byte offset up to which the file was read. */
  end: number;
  /** Bytes of the first loaded line when it may be incomplete (start > 0). */
  head: Uint8Array;
  /** Bytes after the last line feed (a line still being written). */
  tail: Uint8Array;
}

export function LogViewer({ doc }: { doc: EditorDoc }) {
  const { t } = useTranslation();
  const [state, setState] = useState<State | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [follow, setFollow] = useState(true);
  const [wrap, setWrap] = useState(false);
  const [filter, setFilter] = useState('');
  const [scroll, setScroll] = useState(0);
  const [height, setHeight] = useState(400);
  const [size, setSize] = useState<number | null>(doc.size);
  const box = useRef<HTMLDivElement>(null);
  const stateRef = useRef<State | null>(null);
  const busy = useRef(false);
  const ref = doc.ref;

  const read = async (offset: number, length: number) => {
    if (!ref) return new Uint8Array();
    return fromBase64(await commands.fsReadRange(ref.source, ref.path, offset, length));
  };

  const set = (s: State) => {
    stateRef.current = s;
    setState(s);
  };

  // Open at the end of the file.
  useEffect(() => {
    if (!ref) return;
    const run = { cancelled: false };
    stateRef.current = null;
    void (async () => {
      try {
        const entry = await commands.fsStat(ref.source, ref.path);
        const total = entry.size ?? 0;
        const start = Math.max(0, total - INITIAL);
        let bytes: Uint8Array = new Uint8Array();
        let at = start;
        while (at < total) {
          const piece = await read(at, Math.min(CHUNK, total - at));
          if (piece.length === 0) break;
          bytes = concat(bytes, piece);
          at += piece.length;
        }
        if (run.cancelled) return;
        // From the middle of the file: the first line may be cut; keep it aside.
        let head: Uint8Array = new Uint8Array();
        if (start > 0) {
          const nl = bytes.indexOf(0x0a);
          head = nl < 0 ? bytes : bytes.slice(0, nl);
          bytes = nl < 0 ? new Uint8Array() : bytes.subarray(nl + 1);
        }
        const { lines, sizes, rest } = splitLines(bytes);
        setSize(total);
        set({ lines, sizes, start, atLine: start === 0, end: at, head, tail: rest });
      } catch (e) {
        if (!run.cancelled) setError(errorMessage(e));
      }
    })();
    return () => {
      run.cancelled = true;
    };
    // The document's file, not its other fields, decides what to read.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ref?.path, ref ? JSON.stringify(ref.source) : '']);

  // Follow: read what was appended (and start over when the file was truncated or rotated).
  useEffect(() => {
    if (!follow || !ref) return;
    const timer = setInterval(() => {
      const s = stateRef.current;
      if (!s || busy.current) return;
      busy.current = true;
      void (async () => {
        try {
          const entry = await commands.fsStat(ref.source, ref.path);
          const total = entry.size ?? 0;
          setSize(total);
          if (total < s.end) {
            // Truncated: show it from the start again.
            set({
              lines: [],
              sizes: [],
              start: 0,
              atLine: true,
              end: 0,
              head: new Uint8Array(),
              tail: new Uint8Array(),
            });
            return;
          }
          if (total === s.end) return;
          let bytes = s.tail;
          for (let at = s.end; at < total;) {
            const piece = await read(at, Math.min(CHUNK, total - at));
            if (piece.length === 0) break;
            bytes = concat(bytes, piece);
            at += piece.length;
          }
          const cur = stateRef.current ?? s;
          const split = splitLines(bytes);
          let lines = cur.lines.concat(split.lines);
          let sizes = cur.sizes.concat(split.sizes);
          let { start, head, atLine } = cur;
          if (lines.length > MAX_LINES) {
            // Drop the oldest lines; they can be loaded again from where they start.
            const drop = lines.length - MAX_LINES;
            const first = start === 0 || atLine ? start : start + head.length + 1;
            start = first + sizes.slice(0, drop).reduce((a, b) => a + b, 0);
            lines = lines.slice(drop);
            sizes = sizes.slice(drop);
            head = new Uint8Array();
            atLine = true;
          }
          set({
            lines,
            sizes,
            start,
            atLine,
            end: s.end + (bytes.length - s.tail.length),
            head,
            tail: split.rest,
          });
        } catch {
          // The file is gone or the connection dropped: try again on the next tick.
        } finally {
          busy.current = false;
        }
      })();
    }, POLL_MS);
    return () => clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [follow, ref?.path]);

  // Earlier parts, when scrolled to the top.
  const loadEarlier = async () => {
    const s = stateRef.current;
    if (!s || s.start <= 0 || busy.current) return;
    busy.current = true;
    try {
      const from = Math.max(0, s.start - CHUNK);
      let bytes: Uint8Array = concat(await read(from, s.start - from), s.head);
      let head: Uint8Array = new Uint8Array();
      if (from > 0) {
        const nl = bytes.indexOf(0x0a);
        head = nl < 0 ? bytes : bytes.slice(0, nl);
        bytes = nl < 0 ? new Uint8Array() : bytes.subarray(nl + 1);
      }
      // The first loaded line was cut (its rest is `head`): complete it. At a line start the
      // read part ends with its line feed already.
      const split = splitLines(s.atLine ? bytes : concat(bytes, new Uint8Array([0x0a])));
      const lines = split.lines.concat(split.rest.length > 0 ? [decode(split.rest)] : []);
      const sizes = split.sizes.concat(split.rest.length > 0 ? [split.rest.length] : []);
      const cur = stateRef.current ?? s;
      const before = lines.length;
      set({
        ...cur,
        lines: lines.concat(cur.lines),
        sizes: sizes.concat(cur.sizes),
        start: from,
        atLine: from === 0,
        head,
      });
      // Keep the view where it was.
      const el = box.current;
      if (el) el.scrollTop += before * ROW;
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      busy.current = false;
    }
  };

  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setHeight(el.clientHeight));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const all = useMemo(() => {
    if (!state) return [];
    const tail = state.tail.length > 0 ? [decode(state.tail)] : [];
    return state.lines.concat(tail);
  }, [state]);
  const shown = useMemo(() => {
    const f = filter.trim().toLowerCase();
    return f ? all.filter((l) => l.toLowerCase().includes(f)) : all;
  }, [all, filter]);

  // Stay at the bottom while following.
  const atBottom = useRef(true);
  useEffect(() => {
    const el = box.current;
    if (el && follow && atBottom.current) el.scrollTop = el.scrollHeight;
  }, [shown, follow]);

  if (error) return <ViewerError doc={doc} message={error} />;

  const first = Math.max(0, Math.floor(scroll / ROW) - OVERSCAN);
  const last = Math.min(shown.length, Math.ceil((scroll + height) / ROW) + OVERSCAN);
  const needle = filter.trim().toLowerCase();
  const finder = needle ? new RegExp(needle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi') : null;
  const mark = (line: string) => {
    const text = line.length > MAX_LINE ? `${line.slice(0, MAX_LINE)}…` : line;
    if (!finder) return text;
    // Matched on the text itself (lower-casing can change lengths).
    const parts: React.ReactNode[] = [];
    let at = 0;
    for (const m of text.matchAll(finder)) {
      parts.push(text.slice(at, m.index));
      parts.push(
        <mark key={m.index} className="bg-warning-soft text-text rounded-[2px]">
          {m[0]}
        </mark>,
      );
      at = m.index + m[0].length;
    }
    parts.push(text.slice(at));
    return parts;
  };

  return (
    <div className="flex h-full min-h-0 flex-col">
      <ViewerBar>
        <ToolButton
          label={t('log.follow')}
          pressed={follow}
          onClick={() => {
            setFollow(!follow);
            atBottom.current = true;
          }}
        >
          <Radio />
        </ToolButton>
        <ToolButton label={t('log.wrap')} pressed={wrap} onClick={() => setWrap(!wrap)}>
          <WrapText />
        </ToolButton>
        <ToolButton
          label={t('log.top')}
          disabled={!state}
          onClick={() => {
            if (box.current) box.current.scrollTop = 0;
            void loadEarlier();
          }}
        >
          <ArrowUpToLine />
        </ToolButton>
        <ToolButton
          label={t('log.bottom')}
          disabled={!state}
          onClick={() => {
            atBottom.current = true;
            if (box.current) box.current.scrollTop = box.current.scrollHeight;
          }}
        >
          <ArrowDownToLine />
        </ToolButton>
        <div className="relative ml-1 w-56 shrink-0">
          <Search className="text-subtle absolute top-1/2 left-2 size-3.5 -translate-y-1/2" />
          <Input
            aria-label={t('log.filter')}
            placeholder={t('log.filter')}
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            className="h-7 pl-7 text-[12.5px]"
          />
        </div>
        <Gap />
        <BarText>
          {needle
            ? t('log.matching', { count: shown.length })
            : t('log.lines', { count: shown.length })}
        </BarText>
        <BarText>{formatBytes(size)}</BarText>
      </ViewerBar>
      {state && state.start > 0 ? (
        <button
          type="button"
          onClick={() => void loadEarlier()}
          className="text-subtle hover:text-text border-b border-[var(--border)] py-1 text-[12px] font-semibold"
        >
          {t('log.earlier', { size: formatBytes(state.start) })}
        </button>
      ) : null}
      <div
        ref={box}
        role="log"
        aria-label={doc.name}
        aria-live={follow ? 'polite' : 'off'}
        onScroll={(e) => {
          const el = e.currentTarget;
          setScroll(el.scrollTop);
          atBottom.current = el.scrollTop + el.clientHeight >= el.scrollHeight - ROW;
          if (el.scrollTop === 0 && state && state.start > 0) void loadEarlier();
        }}
        className="relative min-h-0 flex-1 overflow-auto font-mono text-[12.5px]"
      >
        {!state ? (
          <div className="absolute inset-0 flex items-center justify-center">
            <Spinner />
          </div>
        ) : wrap ? (
          // Wrapped lines have no fixed height: shown in full (up to the newest lines kept).
          <div className="px-3 py-1">
            {shown.slice(-5000).map((l, i) => (
              <div
                key={i}
                className={cn(
                  'break-all whitespace-pre-wrap',
                  levelOf(l) === 'error' && 'text-danger',
                  levelOf(l) === 'warn' && 'text-warning',
                )}
              >
                {mark(l) || ' '}
              </div>
            ))}
          </div>
        ) : (
          <div className="relative min-w-max" style={{ height: shown.length * ROW }}>
            {shown.slice(first, last).map((l, k) => {
              const level = levelOf(l);
              return (
                <div
                  key={first + k}
                  className={cn(
                    'absolute inset-x-0 px-3 leading-5 whitespace-pre',
                    level === 'error' && 'text-danger',
                    level === 'warn' && 'text-warning',
                  )}
                  style={{ top: (first + k) * ROW, height: ROW }}
                >
                  {mark(l) || ' '}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
