// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Archives (zip, jar, apk, whl, epub…, tar, tar.gz and gz) as a tree of their entries: name,
 * size, packed size and date, sorting by any column, a filter, folders that open and close,
 * and a summary. Double-click or Enter opens a file read-only in a new document; the entries
 * extract into a folder on the same computer or host ("Extract all…", "Extract selected…").
 */
import { useQuery } from '@tanstack/react-query';
import {
  ArrowDown,
  ArrowUp,
  ChevronRight,
  ChevronsDownUp,
  ChevronsUpDown,
  Copy,
  ExternalLink,
  FolderDown,
  Lock,
  Search,
  TriangleAlert,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent } from 'react';
import { useTranslation } from 'react-i18next';

import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/controls';
import { Input } from '@/components/ui/input';
import { PointMenu, type MenuItemDef } from '@/components/ui/overlay';
import { cn } from '@/lib/cn';
import { commands, errorMessage } from '@/lib/ipc';

import { copyText } from '../../files/actions';
import { EntryIcon } from '../../files/fileIcons';
import { useRowHeight } from '../../files/rowHeight';
import { sourceKey, useEditor, type EditorDoc } from '../store';
import {
  allFolders,
  buildTree,
  selectionPaths,
  summarize,
  visibleRows,
  type ArchiveNode,
  type ArchiveSort,
  type SortKey,
} from './archive';
import { extractArchive, openArchiveEntry } from './archiveActions';
import { BarText, formatBytes, Gap, ToolButton, ViewerBar } from './common';
import { ViewerError } from './ViewerError';

/** Row height with a mouse (taller with a finger: see files/rowHeight.ts). */
const ROW_FINE = 28;
const OVERSCAN = 12;

/** What a viewer showed, per document: kept while it is switched away from and back. */
interface ViewState {
  filter: string;
  sort: ArchiveSort;
  expanded: ReadonlySet<string>;
  selected: ReadonlySet<string>;
}

const viewStates = new Map<string, ViewState>();

/** Forgets the view state of documents that closed (called with the open ones). */
function forgetClosed(open: Set<string>): void {
  for (const id of viewStates.keys()) if (!open.has(id)) viewStates.delete(id);
}

function formatTime(ms: number | null): string {
  return ms === null
    ? ''
    : new Date(ms).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
}

export function ArchiveViewer({ paneId, doc }: { paneId: string; doc: EditorDoc }) {
  const ROW = useRowHeight(ROW_FINE);
  const { t } = useTranslation();
  const ref = doc.ref;
  const listing = useQuery({
    queryKey: ['archive', ref ? sourceKey(ref.source) : '', ref?.path ?? '', doc.version ?? ''],
    queryFn: () => (ref ? commands.archiveList(ref.source, ref.path) : Promise.reject(new Error())),
    enabled: Boolean(ref) && doc.state === 'ready',
    staleTime: Infinity,
    retry: false,
  });
  const data = listing.data;
  const [saved] = useState(() => viewStates.get(doc.id));
  const [filter, setFilter] = useState(saved?.filter ?? '');
  const [sort, setSort] = useState<ArchiveSort>(saved?.sort ?? { key: 'name', asc: true });
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(saved?.expanded ?? new Set());
  const [selected, setSelected] = useState<ReadonlySet<string>>(saved?.selected ?? new Set());
  useEffect(() => {
    viewStates.set(doc.id, { filter, sort, expanded, selected });
    forgetClosed(new Set(Object.keys(useEditor.getState().docs)));
  }, [doc.id, filter, sort, expanded, selected]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [anchor, setAnchor] = useState<string | null>(null);
  const [menu, setMenu] = useState<{ x: number; y: number; node: ArchiveNode } | null>(null);
  const [scroll, setScroll] = useState(0);
  const [height, setHeight] = useState(400);
  const box = useRef<HTMLDivElement>(null);

  const tree = useMemo(() => (data ? buildTree(data.entries, data.localTimes) : null), [data]);
  const rows = useMemo(
    () => (tree ? visibleRows(tree, expanded, sort, filter) : []),
    [tree, expanded, sort, filter],
  );
  const summary = useMemo(() => (data ? summarize(data.entries) : null), [data]);
  const packed = summary !== null && summary.compressedSize !== null;

  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setHeight(el.clientHeight));
    ro.observe(el);
    return () => ro.disconnect();
  }, [tree]);

  if (!ref) return null;
  if (listing.error) return <ViewerError doc={doc} message={errorMessage(listing.error)} />;
  if (!tree || !data || !summary) {
    return (
      <div className="text-subtle flex h-full flex-col items-center justify-center gap-3 text-[13px]">
        <Spinner />
        {t('archive.reading')}
      </div>
    );
  }

  const indexOf = (path: string | null) => rows.findIndex((r) => r.node.path === path);
  const toggle = (path: string, open?: boolean) =>
    setExpanded((s) => {
      const next = new Set(s);
      if (open ?? !next.has(path)) next.add(path);
      else next.delete(path);
      return next;
    });
  const open = (node: ArchiveNode) => {
    if (node.kind === 'dir') toggle(node.path);
    else if (node.kind === 'file' && node.entry) void openArchiveEntry(paneId, ref, node.entry);
  };
  /** Moves the cursor to row `i` (selecting it, or extending the selection with Shift). */
  const moveTo = (i: number, extend: boolean) => {
    const row = rows[Math.max(0, Math.min(rows.length - 1, i))];
    if (!row) return;
    const path = row.node.path;
    setCursor(path);
    if (extend && anchor !== null) {
      const a = indexOf(anchor);
      const b = rows.indexOf(row);
      const [lo, hi] = a < b ? [a, b] : [b, a];
      setSelected(new Set(rows.slice(Math.max(0, lo), hi + 1).map((r) => r.node.path)));
    } else {
      setSelected(new Set([path]));
      setAnchor(path);
    }
    // Keep the cursor's row on screen.
    const el = box.current;
    const at = rows.indexOf(row) * ROW;
    if (el) {
      const top = el.scrollTop;
      const visible = el.clientHeight - ROW;
      if (at < top) el.scrollTop = at;
      else if (at + ROW > top + visible) el.scrollTop = at + ROW - visible;
    }
  };
  const onRowClick = (e: MouseEvent, node: ArchiveNode) => {
    const path = node.path;
    setCursor(path);
    if (e.shiftKey && anchor !== null) {
      moveTo(
        rows.findIndex((r) => r.node === node),
        true,
      );
    } else if (e.metaKey || e.ctrlKey) {
      setSelected((s) => {
        const next = new Set(s);
        if (next.has(path)) next.delete(path);
        else next.add(path);
        return next;
      });
      setAnchor(path);
    } else {
      setSelected(new Set([path]));
      setAnchor(path);
    }
  };
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const i = indexOf(cursor);
    const row = rows[i];
    const page = Math.max(1, Math.floor(height / ROW) - 1);
    switch (e.key) {
      case 'ArrowDown':
        moveTo(i + 1, e.shiftKey);
        break;
      case 'ArrowUp':
        moveTo(i < 0 ? 0 : i - 1, e.shiftKey);
        break;
      case 'PageDown':
        moveTo(i + page, e.shiftKey);
        break;
      case 'PageUp':
        moveTo(i - page, e.shiftKey);
        break;
      case 'Home':
        moveTo(0, e.shiftKey);
        break;
      case 'End':
        moveTo(rows.length - 1, e.shiftKey);
        break;
      case 'ArrowRight':
        if (row?.node.kind === 'dir') {
          if (!expanded.has(row.node.path) && !filter) toggle(row.node.path, true);
          else moveTo(i + 1, false);
        }
        break;
      case 'ArrowLeft':
        if (row?.node.kind === 'dir' && expanded.has(row.node.path) && !filter) {
          toggle(row.node.path, false);
        } else if (row) {
          // To the folder the row is in.
          const cut = row.node.path.lastIndexOf('/');
          if (cut > 0) moveTo(indexOf(row.node.path.slice(0, cut)), false);
        }
        break;
      case 'Enter':
        if (row) open(row.node);
        break;
      case 'a':
        if (!(e.metaKey || e.ctrlKey)) return;
        setSelected(new Set(rows.map((r) => r.node.path)));
        break;
      default:
        return;
    }
    e.preventDefault();
  };

  const extractSelected = (paths: string[]) => void extractArchive(ref, selectionPaths(paths));
  const menuItems = (node: ArchiveNode): MenuItemDef[] => {
    const targets = selected.has(node.path) ? [...selected] : [node.path];
    return [
      ...(node.kind === 'file'
        ? [
            {
              label: t('archive.open'),
              icon: <ExternalLink />,
              onSelect: () => open(node),
            },
          ]
        : []),
      {
        label:
          targets.length > 1
            ? t('archive.extractCount', { count: targets.length })
            : t('archive.extractOne'),
        icon: <FolderDown />,
        onSelect: () => extractSelected(targets),
      },
      { separator: true },
      {
        label: t('archive.copyPath'),
        icon: <Copy />,
        onSelect: () => void copyText(node.path),
      },
    ];
  };

  const sortBy = (key: SortKey) =>
    setSort((s) => (s.key === key ? { key, asc: !s.asc } : { key, asc: key === 'name' }));
  const first = Math.max(0, Math.floor(scroll / ROW) - OVERSCAN);
  const last = Math.min(rows.length, Math.ceil((scroll + height) / ROW) + OVERSCAN);
  const template = packed ? 'minmax(220px, 1fr) 92px 92px 168px' : 'minmax(220px, 1fr) 92px 168px';
  const columns: { key: SortKey; label: string; right?: boolean }[] = [
    { key: 'name', label: t('archive.name') },
    { key: 'size', label: t('archive.size'), right: true },
    ...(packed ? [{ key: 'compressed' as const, label: t('archive.packed'), right: true }] : []),
    { key: 'modified', label: t('archive.modified') },
  ];
  const cell = 'truncate px-2.5 leading-[27px]';
  return (
    <div className="flex h-full min-h-0 flex-col">
      <ViewerBar>
        <div className="relative w-56 shrink-0">
          <Search className="text-subtle absolute top-1/2 left-2 size-3.5 -translate-y-1/2" />
          <Input
            aria-label={t('archive.filter')}
            placeholder={t('archive.filter')}
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            className="h-7 pl-7 text-[12.5px]"
          />
        </div>
        <ToolButton
          label={t('archive.expandAll')}
          onClick={() => setExpanded(new Set(allFolders(tree)))}
        >
          <ChevronsUpDown />
        </ToolButton>
        <ToolButton label={t('archive.collapseAll')} onClick={() => setExpanded(new Set())}>
          <ChevronsDownUp />
        </ToolButton>
        <Button
          size="sm"
          variant="ghost"
          className="ml-1 h-7 shrink-0"
          onClick={() => void extractArchive(ref, null)}
        >
          <FolderDown className="size-3.5" />
          {t('archive.extractAll')}
        </Button>
        <Button
          size="sm"
          variant="ghost"
          className="h-7 shrink-0"
          disabled={selected.size === 0}
          onClick={() => extractSelected([...selected])}
        >
          {t('archive.extractSelected')}
        </Button>
        <Gap />
        <BarText>
          {t('archive.summary', {
            count: summary.files,
            size: formatBytes(summary.size),
          })}
          {summary.compressedSize !== null
            ? ` · ${t('archive.packedSummary', { size: formatBytes(summary.compressedSize) })}`
            : ''}
          {` · ${data.format}`}
        </BarText>
      </ViewerBar>
      {data.truncated || data.warning ? (
        <p
          role="status"
          className="text-warning flex shrink-0 items-center gap-2 border-b border-[var(--border)] px-3 py-1.5 text-[12.5px]"
        >
          <TriangleAlert className="size-3.5 shrink-0" />
          {data.warning
            ? t('archive.partial', { error: data.warning })
            : t('archive.truncated', { count: data.entries.length })}
        </p>
      ) : null}
      <div
        ref={box}
        role="treegrid"
        aria-label={doc.name}
        aria-multiselectable
        aria-rowcount={rows.length + 1}
        tabIndex={0}
        onKeyDown={onKeyDown}
        onScroll={(e) => setScroll(e.currentTarget.scrollTop)}
        className="relative min-h-0 flex-1 overflow-auto text-[12.5px] outline-none"
      >
        <div className="min-w-max">
          <div
            role="row"
            className="bg-surface-1 glass sticky top-0 z-10 grid border-b border-[var(--border)] font-semibold"
            style={{ gridTemplateColumns: template }}
          >
            {columns.map((c) => (
              <button
                key={c.key}
                type="button"
                role="columnheader"
                aria-sort={sort.key === c.key ? (sort.asc ? 'ascending' : 'descending') : 'none'}
                onClick={() => sortBy(c.key)}
                className={cn(
                  cell,
                  'hover:bg-text/[0.05] flex items-center gap-1',
                  c.right ? 'justify-end text-right' : 'text-left',
                )}
              >
                <span className="min-w-0 truncate">{c.label}</span>
                {sort.key === c.key ? (
                  sort.asc ? (
                    <ArrowUp className="size-3 shrink-0" />
                  ) : (
                    <ArrowDown className="size-3 shrink-0" />
                  )
                ) : null}
              </button>
            ))}
          </div>
          {rows.length === 0 ? (
            <p className="text-subtle p-4 text-[13px]">
              {filter ? t('archive.noMatches') : t('archive.empty')}
            </p>
          ) : null}
          <div className="relative" style={{ height: rows.length * ROW }}>
            {rows.slice(first, last).map(({ node, depth }, k) => {
              const isDir = node.kind === 'dir';
              const isOpen = isDir && (filter !== '' || expanded.has(node.path));
              const isSelected = selected.has(node.path);
              return (
                // The tree grid takes the keys (arrows, Enter) for the row under its cursor.
                // eslint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/interactive-supports-focus
                <div
                  key={node.path}
                  role="row"
                  aria-level={depth + 1}
                  aria-expanded={isDir ? isOpen : undefined}
                  aria-selected={isSelected}
                  data-path={node.path}
                  onClick={(e) => onRowClick(e, node)}
                  onDoubleClick={() => open(node)}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    if (!selected.has(node.path)) {
                      setSelected(new Set([node.path]));
                      setAnchor(node.path);
                    }
                    setCursor(node.path);
                    setMenu({ x: e.clientX, y: e.clientY, node });
                  }}
                  className={cn(
                    'absolute inset-x-0 grid cursor-default select-none',
                    isSelected ? 'bg-accent-soft' : 'hover:bg-text/[0.04]',
                    cursor === node.path && 'ring-accent/60 ring-1 ring-inset',
                  )}
                  style={{ top: (first + k) * ROW, height: ROW, gridTemplateColumns: template }}
                >
                  <span
                    role="gridcell"
                    className={cn(cell, 'text-text flex min-w-0 items-center gap-1.5')}
                    style={{ paddingLeft: 8 + depth * 16 }}
                  >
                    {isDir ? (
                      <button
                        type="button"
                        tabIndex={-1}
                        aria-label={isOpen ? t('archive.collapse') : t('archive.expand')}
                        onClick={(e) => {
                          e.stopPropagation();
                          toggle(node.path);
                        }}
                        className="text-subtle hover:text-text -mr-1 -ml-1.5 flex size-6 shrink-0 items-center justify-center"
                      >
                        <ChevronRight
                          className={cn('size-3.5 transition-transform', isOpen && 'rotate-90')}
                        />
                      </button>
                    ) : (
                      <span className="size-4 shrink-0" />
                    )}
                    <EntryIcon
                      name={node.name}
                      kind={node.kind}
                      open={isOpen}
                      className="size-4 shrink-0"
                    />
                    <span className="min-w-0 truncate" title={node.path}>
                      {node.name}
                    </span>
                    {node.kind === 'symlink' && node.entry?.linkTarget ? (
                      <span className="text-subtle min-w-0 truncate">
                        → {node.entry.linkTarget}
                      </span>
                    ) : null}
                    {node.entry?.encrypted ? (
                      <Lock
                        aria-label={t('archive.encryptedBadge')}
                        className="text-warning size-3.5 shrink-0"
                      />
                    ) : null}
                    {node.entry?.unsafePath ? (
                      <TriangleAlert
                        aria-label={t('archive.unsafeBadge')}
                        className="text-danger size-3.5 shrink-0"
                      />
                    ) : null}
                    {isDir ? (
                      <span className="text-subtle shrink-0 text-[11.5px]">
                        {t('archive.folderCount', { count: node.files })}
                      </span>
                    ) : null}
                  </span>
                  <span role="gridcell" className={cn(cell, 'text-muted text-right tabular-nums')}>
                    {node.kind === 'file' || isDir ? formatBytes(node.size) : ''}
                  </span>
                  {packed ? (
                    <span
                      role="gridcell"
                      className={cn(cell, 'text-subtle text-right tabular-nums')}
                    >
                      {formatBytes(node.compressedSize)}
                    </span>
                  ) : null}
                  <span role="gridcell" className={cn(cell, 'text-subtle tabular-nums')}>
                    {formatTime(node.mtime)}
                  </span>
                </div>
              );
            })}
          </div>
        </div>
      </div>
      {menu ? (
        <PointMenu
          x={menu.x}
          y={menu.y}
          items={menuItems(menu.node)}
          onClose={() => setMenu(null)}
        />
      ) : null}
    </div>
  );
}
