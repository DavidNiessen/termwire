// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * CSV and TSV files as a table: sticky header row, row numbers, sorting by a column, filtering,
 * and only the visible rows rendered (large files scroll smoothly). Double-click a cell to edit
 * it; rows can be added and deleted. Edits change only the fields they touch in the text (with
 * undo), and the file saves like any other.
 */
import { ArrowDown, ArrowUp, Plus, Rows3, Search, Trash2 } from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { useTranslation } from 'react-i18next';

import { Spinner } from '@/components/ui/controls';
import { Input } from '@/components/ui/input';
import { cn } from '@/lib/cn';

import { modelOf } from '../documents';
import { tableSeparator } from '../fileTypes';
import type { EditorDoc } from '../store';
import { BarText, Gap, ToolButton, ViewerBar } from './common';
import { ContextMenu } from '@/components/ui/overlay';

import { compareCells, encodeField, parseWithSpans } from './csv';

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

  const table = useMemo(() => {
    if (text === null) return null;
    const sep = tableSeparator(doc.name, text.split('\n', 1)[0] ?? '');
    return { sep, ...parseWithSpans(text, sep) };
  }, [text, doc.name]);
  const columns = useMemo(() => Math.max(0, ...(table?.rows ?? []).map((r) => r.length)), [table]);
  const parsed = table?.rows ?? null;
  const editable = !doc.readOnly && ready;
  const [editing, setEditing] = useState<{ row: number; col: number; value: string } | null>(null);

  /** Replaces `[start, end)` of the document with `insert` (one undo step). */
  const edit = (start: number, end: number, insert: string) => {
    const model = modelOf(doc.id);
    if (!model) return;
    const a = model.getPositionAt(start);
    const b = model.getPositionAt(end);
    model.pushEditOperations(
      [],
      [
        {
          range: {
            startLineNumber: a.lineNumber,
            startColumn: a.column,
            endLineNumber: b.lineNumber,
            endColumn: b.column,
          },
          text: insert,
        },
      ],
      () => null,
    );
    setText(model.getValue());
  };
  const eol = doc.eol === 'CRLF' ? '\r\n' : '\n';
  const commitCell = (row: number, col: number, value: string) => {
    const span = table?.spans[row];
    if (!table || !span) return;
    const field = span.fields[col];
    const encoded = encodeField(value, table.sep);
    if (field) {
      if ((table.rows[row]?.[col] ?? '') !== value) edit(field[0], field[1], encoded);
      return;
    }
    // A short row: add the missing fields.
    const lastEnd = span.fields.at(-1)?.[1] ?? span.start;
    const missing = col - span.fields.length + 1;
    if (value !== '') edit(lastEnd, lastEnd, `${table.sep.repeat(missing)}${encoded}`);
  };
  const emptyRow = () => (table ? table.sep.repeat(Math.max(0, columns - 1)) : '');
  const insertRowAfter = (row: number | null) => {
    if (!table || text === null) return;
    const span = row === null ? table.spans.at(-1) : table.spans[row];
    if (!span) {
      edit(text.length, text.length, `${emptyRow()}${eol}`);
      return;
    }
    // The row may be the last one without a line break.
    const ends = /\r?\n$/.test(text.slice(span.start, span.end));
    edit(span.end, span.end, ends ? `${emptyRow()}${eol}` : `${eol}${emptyRow()}`);
  };
  const deleteRow = (row: number) => {
    const span = table?.spans[row];
    if (span) edit(span.start, span.end, '');
  };
  const handled = useRef(false);
  const onCellKey = (e: KeyboardEvent<HTMLInputElement>) => {
    // Keys typed into a cell are not the cell's own shortcuts (Enter starts editing there).
    e.stopPropagation();
    if (!editing) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      handled.current = true;
      setEditing(null);
    } else if (e.key === 'Enter' || e.key === 'Tab') {
      e.preventDefault();
      handled.current = true;
      commitCell(editing.row, editing.col, editing.value);
      const col = editing.col + (e.key === 'Tab' ? (e.shiftKey ? -1 : 1) : 0);
      const row = editing.row + (e.key === 'Enter' ? (e.shiftKey ? -1 : 1) : 0);
      const next = table?.rows[row];
      if (e.key === 'Tab' && col >= 0 && col < columns)
        setEditing({ row, col, value: table?.rows[row]?.[col] ?? '' });
      else if (e.key === 'Enter' && next && row >= 0)
        setEditing({ row, col, value: next[col] ?? '' });
      else setEditing(null);
    }
  };
  const cellInput = (row: number, col: number) =>
    editing?.row === row && editing.col === col ? (
      <input
        // Focused on purpose: the cell was just double-clicked.
        autoFocus
        aria-label={t('viewer.editCell')}
        value={editing.value}
        onChange={(e) => setEditing({ ...editing, value: e.target.value })}
        onKeyDown={onCellKey}
        onFocus={() => {
          handled.current = false;
        }}
        onBlur={() => {
          // Enter, Tab and Escape already handled the cell (a removed input may still blur).
          if (handled.current) {
            handled.current = false;
            return;
          }
          commitCell(row, col, editing.value);
          setEditing(null);
        }}
        className="bg-surface-2 ring-accent absolute inset-0 z-10 px-2.5 font-mono text-[12.5px] ring-2 outline-none ring-inset"
      />
    ) : null;
  const startEdit = (row: number, col: number) => {
    if (editable) setEditing({ row, col, value: table?.rows[row]?.[col] ?? '' });
  };

  const head = header ? (parsed?.[0] ?? []) : [];
  const body = useMemo(() => {
    const all = table?.rows;
    const rows = (header ? all?.slice(1) : all) ?? [];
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
  }, [table, header, filter, sort]);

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
        {editable ? (
          <ToolButton label={t('viewer.addRow')} onClick={() => insertRowAfter(null)}>
            <Plus />
          </ToolButton>
        ) : null}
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
            className="bg-surface-1 glass sticky top-0 z-10 grid font-sans font-semibold"
            style={{ gridTemplateColumns: template }}
          >
            <span role="columnheader" className={cn(cell, 'text-subtle text-right')}>
              #
            </span>
            {Array.from({ length: columns }, (_, c) =>
              header && editing?.row === 0 && editing.col === c ? (
                // Editing a header: an input in its cell, not inside the sort button.
                <span key={c} role="columnheader" className={cn(cell, 'relative')}>
                  {cellInput(0, c)}
                </span>
              ) : (
                <button
                  key={c}
                  type="button"
                  role="columnheader"
                  aria-sort={sort?.col === c ? (sort.asc ? 'ascending' : 'descending') : 'none'}
                  onClick={() =>
                    setSort((s) =>
                      s?.col === c
                        ? s.asc
                          ? { col: c, asc: false }
                          : null
                        : { col: c, asc: true },
                    )
                  }
                  onDoubleClick={() => header && startEdit(0, c)}
                  className={cn(
                    cell,
                    'hover:bg-text/[0.05] relative flex items-center gap-1 text-left',
                  )}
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
              ),
            )}
          </div>
          <div className="relative" style={{ height: body.length * ROW }}>
            {body.slice(first, last).map(({ r, i }, k) => (
              <div
                key={i}
                role="row"
                className="hover:bg-text/[0.04] absolute inset-x-0 grid"
                style={{ top: (first + k) * ROW, gridTemplateColumns: template, height: ROW }}
              >
                <ContextMenu
                  items={
                    editable
                      ? [
                          {
                            label: t('viewer.insertRow'),
                            icon: <Plus />,
                            onSelect: () => insertRowAfter(i - 1),
                          },
                          {
                            label: t('viewer.deleteRow'),
                            icon: <Trash2 />,
                            onSelect: () => deleteRow(i - 1),
                          },
                        ]
                      : []
                  }
                >
                  <span role="rowheader" className={cn(cell, 'text-subtle text-right')}>
                    {i}
                  </span>
                </ContextMenu>
                {Array.from({ length: columns }, (_, c) => (
                  <span
                    key={c}
                    role="gridcell"
                    title={r[c]}
                    tabIndex={-1}
                    onDoubleClick={() => startEdit(i - 1, c)}
                    onKeyDown={(e) => {
                      if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === 'F2'))
                        startEdit(i - 1, c);
                    }}
                    className={cn(cell, 'text-text relative')}
                  >
                    {r[c] ?? ''}
                    {cellInput(i - 1, c)}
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
