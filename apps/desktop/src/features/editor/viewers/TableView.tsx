// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * CSV and TSV files as a table: sticky header row, row numbers, sorting by a column, filtering,
 * and only the visible rows rendered (large files scroll smoothly). Edits happen in the text view.
 */
import { ArrowDown, ArrowUp, Rows3, Search } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { Spinner } from '@/components/ui/controls';
import { Input } from '@/components/ui/input';
import { cn } from '@/lib/cn';

import { modelOf } from '../documents';
import { tableSeparator } from '../fileTypes';
import type { EditorDoc } from '../store';
import { BarText, Gap, ToolButton, ViewerBar } from './common';
import { compareCells, parseDelimited } from './csv';

const ROW = 30;
const OVERSCAN = 10;

export function TableView({ doc }: { doc: EditorDoc }) {
  const { t } = useTranslation();
  const [text, setText] = useState<string | null>(null);
  const [header, setHeader] = useState(true);
  const [sort, setSort] = useState<{ col: number; asc: boolean } | null>(null);
  const [filter, setFilter] = useState('');
  const [scroll, setScroll] = useState(0);
  const [height, setHeight] = useState(400);
  const box = useRef<HTMLDivElement>(null);
  const ready = doc.state === 'ready';

  // The table follows the document (edits in the text view show up here).
  useEffect(() => {
    const model = modelOf(doc.id);
    if (!ready || !model) return;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const update = () => setText(model.getValue());
    update();
    const sub = model.onDidChangeContent(() => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(update, 200);
    });
    return () => {
      sub.dispose();
      if (timer) clearTimeout(timer);
    };
  }, [doc.id, ready]);

  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setHeight(el.clientHeight));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const parsed = useMemo(() => {
    if (text === null) return null;
    const sep = tableSeparator(doc.name, text.split('\n', 1)[0] ?? '');
    return parseDelimited(text, sep);
  }, [text, doc.name]);

  const columns = useMemo(() => Math.max(0, ...(parsed ?? []).map((r) => r.length)), [parsed]);
  const head = header ? (parsed?.[0] ?? []) : [];
  const body = useMemo(() => {
    const rows = (header ? parsed?.slice(1) : parsed) ?? [];
    const indexed = rows.map((r, i) => ({ r, i: i + (header ? 2 : 1) }));
    const f = filter.trim().toLowerCase();
    const shown = f
      ? indexed.filter(({ r }) => r.some((c) => c.toLowerCase().includes(f)))
      : indexed;
    if (!sort) return shown;
    return [...shown].sort((a, b) => {
      const d = compareCells(a.r[sort.col] ?? '', b.r[sort.col] ?? '');
      return sort.asc ? d : -d;
    });
  }, [parsed, header, filter, sort]);

  if (!parsed) {
    return (
      <div className="flex h-full items-center justify-center">
        <Spinner />
      </div>
    );
  }
  const first = Math.max(0, Math.floor(scroll / ROW) - OVERSCAN);
  const last = Math.min(body.length, Math.ceil((scroll + height) / ROW) + OVERSCAN);
  const template = `56px repeat(${String(Math.max(1, columns))}, minmax(120px, max-content))`;
  const cell = 'truncate border-r border-b border-[var(--border)] px-2.5 leading-[29px]';
  return (
    <div className="flex h-full min-h-0 flex-col">
      <ViewerBar>
        <ToolButton
          label={t('viewer.headerRow')}
          pressed={header}
          onClick={() => setHeader(!header)}
        >
          <Rows3 />
        </ToolButton>
        <div className="relative ml-1 w-56 shrink-0">
          <Search className="text-subtle absolute top-1/2 left-2 size-3.5 -translate-y-1/2" />
          <Input
            aria-label={t('viewer.filterRows')}
            placeholder={t('viewer.filterRows')}
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            className="h-7 pl-7 text-[12.5px]"
          />
        </div>
        <Gap />
        <BarText>{t('viewer.rowsColumns', { rows: body.length, columns })}</BarText>
      </ViewerBar>
      <div
        ref={box}
        role="grid"
        aria-label={doc.name}
        aria-rowcount={body.length + 1}
        onScroll={(e) => setScroll(e.currentTarget.scrollTop)}
        className="relative min-h-0 flex-1 overflow-auto font-mono text-[12.5px]"
      >
        <div className="min-w-max">
          <div
            role="row"
            className="bg-surface-1 glass sticky top-0 z-10 grid font-sans font-bold"
            style={{ gridTemplateColumns: template }}
          >
            <span role="columnheader" className={cn(cell, 'text-subtle text-right')}>
              #
            </span>
            {Array.from({ length: columns }, (_, c) => (
              <button
                key={c}
                type="button"
                role="columnheader"
                aria-sort={sort?.col === c ? (sort.asc ? 'ascending' : 'descending') : 'none'}
                onClick={() =>
                  setSort((s) =>
                    s?.col === c ? (s.asc ? { col: c, asc: false } : null) : { col: c, asc: true },
                  )
                }
                className={cn(cell, 'hover:bg-text/[0.06] flex items-center gap-1 text-left')}
              >
                <span className="min-w-0 truncate">
                  {header ? (head[c] ?? '') : `${t('viewer.column')} ${String(c + 1)}`}
                </span>
                {sort?.col === c ? (
                  sort.asc ? (
                    <ArrowUp className="size-3 shrink-0" />
                  ) : (
                    <ArrowDown className="size-3 shrink-0" />
                  )
                ) : null}
              </button>
            ))}
          </div>
          <div className="relative" style={{ height: body.length * ROW }}>
            {body.slice(first, last).map(({ r, i }, k) => (
              <div
                key={i}
                role="row"
                className="hover:bg-text/[0.04] absolute inset-x-0 grid"
                style={{ top: (first + k) * ROW, gridTemplateColumns: template, height: ROW }}
              >
                <span role="rowheader" className={cn(cell, 'text-subtle text-right')}>
                  {i}
                </span>
                {Array.from({ length: columns }, (_, c) => (
                  <span key={c} role="gridcell" title={r[c]} className={cn(cell, 'text-text')}>
                    {r[c] ?? ''}
                  </span>
                ))}
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
