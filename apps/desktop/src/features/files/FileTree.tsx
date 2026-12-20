// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * A folder tree: folders load when they are expanded, only the visible rows are rendered (so a
 * folder with thousands of entries scrolls smoothly), arrow keys move and expand, and entries
 * can be dragged onto folders to move them. Used by the editor's explorer and the file explorer beside the terminal.
 */
import { useQueries, useQueryClient } from '@tanstack/react-query';
import { ChevronRight } from 'lucide-react';
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';
import { create } from 'zustand';

import { ContextMenu, type MenuItemDef } from '@/components/ui/overlay';
import { cn } from '@/lib/cn';
import { compareNatural } from '@/lib/collate';
import { commands, errorMessage, type FileEntry, type FsSource } from '@/lib/ipc';

import { useEditorSettings } from '../editor/settings';
import { sourceKey } from '../editor/store';
import { EntryIcon } from './fileIcons';
import { listingKey, REMOTE_REFRESH, useFolderWatch, useRefreshWhenShown } from './listing';
import { useKeepFocusInList } from './keepFocus';
import { useRowHeight } from './rowHeight';

/** Row height with a mouse (taller with a finger: see rowHeight.ts). */
const ROW_FINE = 26;
const OVERSCAN = 12;
const DRAG_THRESHOLD = 5;
/**
 * Layout of a row around its name (see the row): its indent per level, and the room before the
 * name (margin `inset-x-1`, left padding, chevron, gap, icon, gap) and after it (gap, git
 * letter, right padding and margin).
 */
const INDENT = 14;
const BEFORE_NAME = 4 + 8 + 16 + 6 + 16 + 6;
const AFTER_NAME = 6 + 12 + 8 + 4;

/**
 * The width of the widest of `rows` in `host`'s font. Names are measured by the webview's
 * layout (they inherit the tree's font, weight and font features), each once: `widths` keeps
 * them, so rows that come and go (a folder expanded, a listing read again) measure only names
 * not seen before, all in one layout pass (a hidden box with one line per name).
 */
export function widestRow(
  host: HTMLElement,
  rows: readonly Row[],
  widths: Map<string, number>,
): number {
  const missing = new Set<string>();
  for (const r of rows) if (!widths.has(r.entry.name)) missing.add(r.entry.name);
  if (missing.size > 0) {
    const box = document.createElement('div');
    box.setAttribute('aria-hidden', 'true');
    box.style.cssText =
      'position:absolute;top:0;left:0;height:0;overflow:hidden;visibility:hidden;white-space:pre;font-size:13px;pointer-events:none';
    const lines: [string, HTMLElement][] = [];
    for (const name of missing) {
      const line = document.createElement('div');
      line.style.width = 'max-content';
      line.textContent = name;
      box.append(line);
      lines.push([name, line]);
    }
    host.append(box);
    // (All reads after all writes: one layout.)
    for (const [name, line] of lines) widths.set(name, line.getBoundingClientRect().width);
    box.remove();
  }
  let widest = 0;
  for (const r of rows)
    widest = Math.max(widest, r.depth * INDENT + (widths.get(r.entry.name) ?? 0));
  return Math.ceil(BEFORE_NAME + widest + AFTER_NAME);
}

/** Expanded folders per tree (kept while the tree is hidden or remounted). */
const useExpanded = create<{ byTree: Record<string, string[]> }>()(() => ({ byTree: {} }));

function setExpanded(treeId: string, fn: (open: string[]) => string[]): void {
  useExpanded.setState((s) => ({ byTree: { ...s.byTree, [treeId]: fn(s.byTree[treeId] ?? []) } }));
}

/** Forgets the expanded folders of every tree (the vault locked or another one opened). */
export function clearExpanded(): void {
  if (Object.keys(useExpanded.getState().byTree).length > 0) useExpanded.setState({ byTree: {} });
}

/** Forgets the expanded folders of the trees `keep` says no (their place is gone). */
export function pruneExpanded(keep: (treeId: string) => boolean): void {
  const { byTree } = useExpanded.getState();
  const kept = Object.entries(byTree).filter(([id]) => keep(id));
  if (kept.length < Object.keys(byTree).length)
    useExpanded.setState({ byTree: Object.fromEntries(kept) });
}

/** The expanded folders of tree `treeId` (for tests). */
export function expandedOf(treeId: string): readonly string[] | undefined {
  return useExpanded.getState().byTree[treeId];
}

/** Collapses every folder of tree `treeId`. */
export function collapseAll(treeId: string): void {
  setExpanded(treeId, () => []);
}

/** Sorted listings, by the listing (a listing read again unchanged keeps its array). */
const sorted = new WeakMap<readonly FileEntry[], FileEntry[]>();

/** Folders first, then by name (natural order); the same array for the same listing. */
export function sortEntries(entries: readonly FileEntry[]): FileEntry[] {
  let out = sorted.get(entries);
  if (!out) {
    out = [...entries].sort((a, b) => {
      const d = (a.kind === 'dir' ? 0 : 1) - (b.kind === 'dir' ? 0 : 1);
      return d !== 0 ? d : compareNatural(a.name, b.name);
    });
    sorted.set(entries, out);
  }
  return out;
}

interface DirState {
  entries: readonly FileEntry[] | null;
  loading: boolean;
  error: unknown;
}

/**
 * What the tree needs of its folders' listings. A stable function: TanStack shares the result
 * structurally, so the tree gets the same array back until a listing actually changes.
 */
function combineListings(
  results: { data?: { entries: FileEntry[] } | undefined; isLoading: boolean; error: unknown }[],
): DirState[] {
  return results.map((q) => ({
    entries: q.data?.entries ?? null,
    loading: q.isLoading,
    error: q.error ?? null,
  }));
}

/** A mark next to an entry (git status in the editor's explorer). */
export interface EntryDecoration {
  /** A letter (`M`, `U`…) for files; `null` shows a dot (a folder with changes inside). */
  letter: string | null;
  tone: 'success' | 'warning' | 'danger' | 'info';
  title?: string;
}

export const TONE_TEXT: Record<EntryDecoration['tone'], string> = {
  success: 'text-success',
  warning: 'text-warning',
  danger: 'text-danger',
  info: 'text-info',
};
export const TONE_BG: Record<EntryDecoration['tone'], string> = {
  success: 'bg-success',
  warning: 'bg-warning',
  danger: 'bg-danger',
  info: 'bg-info',
};

interface Row {
  entry: FileEntry;
  depth: number;
  open: boolean;
  loading: boolean;
}

export interface FileTreeProps {
  /** Identity of the tree (expanded folders are remembered per id). */
  treeId: string;
  source: FsSource;
  root: string;
  /** The highlighted entry (the active document). */
  selected?: string | null;
  /** Expands the folders leading to this path once (revealing the active document). */
  reveal?: string | null;
  onOpen: (entry: FileEntry, how: { preview: boolean }) => void;
  menuFor?: (entry: FileEntry) => MenuItemDef[];
  onSelect?: (entry: FileEntry) => void;
  className?: string;
  label: string;
  /** A mark for an entry (its name takes the mark's colour). */
  decorate?: (entry: FileEntry) => EntryDecoration | null;
  /**
   * Entries dropped outside the tree (on a terminal…) at viewport point `x`, `y`; returns
   * whether something took them.
   */
  onDropOutside?: (paths: string[], x: number, y: number) => boolean;
  /**
   * The tree is shown (default). A hidden one does not read folders on servers again every
   * few seconds; it reads them when it shows again.
   */
  active?: boolean;
}

function isUnder(dir: string, path: string): boolean {
  const n = (p: string) => p.replace(/\\/g, '/').replace(/\/+$/, '');
  return n(path).startsWith(`${n(dir)}/`);
}

export function FileTree({
  treeId,
  source,
  root,
  selected = null,
  reveal = null,
  onOpen,
  menuFor,
  onSelect,
  className,
  label,
  decorate,
  onDropOutside,
  active = true,
}: FileTreeProps) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const ROW = useRowHeight(ROW_FINE);
  // Hidden files follow Settings → Editor → Files.
  const showHidden = useEditorSettings().settings.showHidden;
  const expanded = useExpanded((s) => s.byTree[treeId]);
  const open = useMemo(() => new Set(expanded ?? []), [expanded]);
  const [focus, setFocus] = useState<string | null>(null);
  const [scroll, setScroll] = useState(0);
  const [height, setHeight] = useState(400);
  const [drag, setDrag] = useState<{
    paths: string[];
    over: string | null;
    x: number;
    y: number;
  } | null>(null);
  const list = useRef<HTMLDivElement>(null);
  const keepFocus = useKeepFocusInList(list);
  const dragRef = useRef<typeof drag>(null);

  const dirs = useMemo(() => [root, ...[...open].filter((d) => isUnder(root, d))], [root, open]);
  const local = source.type === 'local';
  const listings = useQueries({
    combine: combineListings,
    queries: dirs.map((d) => ({
      queryKey: listingKey(source, d),
      queryFn: () => commands.fsList(source, d),
      staleTime: 5_000,
      retry: false,
      // Folders here are watched (below); those on servers are read again now and then. A
      // folder shown again (expanded again, the tree opened again) was not watched meanwhile.
      refetchInterval: local || !active ? false : REMOTE_REFRESH,
      refetchOnWindowFocus: true,
      refetchOnMount: 'always' as const,
    })),
  });
  useFolderWatch(source, dirs);
  useRefreshWhenShown(active && !local, () => {
    for (const d of dirs)
      void qc.invalidateQueries({ queryKey: listingKey(source, d), exact: true });
  });
  const byDir = useMemo(() => {
    const m = new Map<string, DirState>();
    dirs.forEach((d, i) => {
      const q = listings[i];
      m.set(d, {
        entries: q?.entries ? sortEntries(q.entries) : null,
        loading: q?.loading ?? true,
        error: q?.error ?? null,
      });
    });
    return m;
  }, [dirs, listings]);

  const rows = useMemo(() => {
    const out: Row[] = [];
    const walk = (dir: string, depth: number) => {
      const l = byDir.get(dir);
      for (const e of l?.entries ?? []) {
        if (!showHidden && e.hidden) continue;
        const isOpen = e.kind === 'dir' && open.has(e.path);
        out.push({
          entry: e,
          depth,
          open: isOpen,
          loading: isOpen && (byDir.get(e.path)?.loading ?? false),
        });
        if (isOpen) walk(e.path, depth + 1);
      }
    };
    walk(root, 0);
    return out;
  }, [byDir, root, open, showHidden]);
  const rootState = byDir.get(root);
  // The content is as wide as the widest row: all of them, not only the rendered ones (the
  // width must not change while scrolling up and down). Set on the element, measured again
  // when the rows change (only names not measured before), and from scratch when the theme
  // changes its tokens (fonts) or web fonts finish loading.
  const content = useRef<HTMLDivElement>(null);
  const widths = useRef(new Map<string, number>());
  const shownRows = useRef(rows);
  const size = useCallback(() => {
    const host = list.current;
    const box = content.current;
    if (!host || !box) return;
    const all = shownRows.current;
    // Names of rows long gone are not kept for ever.
    if (widths.current.size > 2 * all.length + 1000) widths.current.clear();
    box.style.width = `${String(widestRow(host, all, widths.current))}px`;
  }, []);
  useLayoutEffect(() => {
    shownRows.current = rows;
    size();
  }, [rows, size]);
  useEffect(() => {
    const remeasure = () => {
      widths.current.clear();
      size();
    };
    const mo = new MutationObserver(remeasure);
    mo.observe(document.documentElement, { attributeFilter: ['style', 'class', 'data-theme'] });
    // Not every environment has the font loading API (jsdom).
    const fonts = 'fonts' in document ? document.fonts : null;
    fonts?.addEventListener('loadingdone', remeasure);
    return () => {
      mo.disconnect();
      fonts?.removeEventListener('loadingdone', remeasure);
    };
  }, [size]);

  /** Scrolls sideways so that row `r`'s start (its chevron and icon) is in view. */
  const revealStart = (el: HTMLElement, r: Row) => {
    const start = r.depth * INDENT;
    if (start < el.scrollLeft || start + BEFORE_NAME > el.scrollLeft + el.clientWidth)
      el.scrollLeft = Math.max(0, start - INDENT);
  };

  // Reveal: expand the folders above the path.
  useEffect(() => {
    if (!reveal || !isUnder(root, reveal)) return;
    const parents: string[] = [];
    let p = reveal.replace(/[\\/][^\\/]*$/, '');
    while (isUnder(root, p) || p === root) {
      if (p !== root) parents.push(p);
      const up = p.replace(/[\\/][^\\/]*$/, '');
      if (up === p || up === '') break;
      p = up;
    }
    if (parents.length > 0) setExpanded(treeId, (o) => [...new Set([...o, ...parents])]);
  }, [reveal, root, treeId]);

  // Scroll the selected row into view when it changes.
  useEffect(() => {
    if (!selected) return;
    const i = rows.findIndex((r) => r.entry.path === selected);
    const el = list.current;
    const r = rows[i];
    if (!r || !el) return;
    const top = i * ROW;
    if (top < el.scrollTop || top + ROW > el.scrollTop + el.clientHeight)
      el.scrollTop = Math.max(0, top - el.clientHeight / 2);
    revealStart(el, r);
    // Only when the selection changes, not on every listing refresh.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selected]);

  useEffect(() => {
    const el = list.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setHeight(el.clientHeight));
    ro.observe(el);
    setHeight(el.clientHeight);
    return () => ro.disconnect();
  }, []);

  const toggle = useCallback(
    (path: string, to?: boolean) =>
      setExpanded(treeId, (o) => {
        const has = o.includes(path);
        const want = to ?? !has;
        if (want === has) return o;
        return want ? [...o, path] : o.filter((x) => x !== path && !isUnder(path, x));
      }),
    [treeId],
  );

  const activate = (r: Row, preview: boolean) => {
    if (r.entry.kind === 'dir') toggle(r.entry.path);
    else onOpen(r.entry, { preview });
  };

  const focusIndex = Math.max(
    0,
    rows.findIndex((r) => r.entry.path === (focus ?? selected)),
  );
  const moveTo = (i: number) => {
    const r = rows[Math.max(0, Math.min(rows.length - 1, i))];
    if (!r) return;
    setFocus(r.entry.path);
    onSelect?.(r.entry);
    const el = list.current;
    if (el) {
      const top = rows.indexOf(r) * ROW;
      if (top < el.scrollTop) el.scrollTop = top;
      else if (top + ROW > el.scrollTop + el.clientHeight)
        el.scrollTop = top + ROW - el.clientHeight;
      revealStart(el, r);
    }
  };

  const onKeyDown = (e: KeyboardEvent) => {
    const r = rows[focusIndex];
    switch (e.key) {
      case 'ArrowDown':
        e.preventDefault();
        moveTo(focusIndex + 1);
        break;
      case 'ArrowUp':
        e.preventDefault();
        moveTo(focusIndex - 1);
        break;
      case 'Home':
        e.preventDefault();
        moveTo(0);
        break;
      case 'End':
        e.preventDefault();
        moveTo(rows.length - 1);
        break;
      case 'PageDown':
        e.preventDefault();
        moveTo(focusIndex + Math.floor(height / ROW));
        break;
      case 'PageUp':
        e.preventDefault();
        moveTo(focusIndex - Math.floor(height / ROW));
        break;
      case 'ArrowRight':
        if (r?.entry.kind === 'dir') {
          e.preventDefault();
          if (!r.open) toggle(r.entry.path, true);
          else moveTo(focusIndex + 1);
        }
        break;
      case 'ArrowLeft': {
        if (!r) break;
        e.preventDefault();
        if (r.entry.kind === 'dir' && r.open) toggle(r.entry.path, false);
        else {
          const parent = r.entry.path.replace(/[\\/][^\\/]*$/, '');
          const pi = rows.findIndex((x) => x.entry.path === parent);
          if (pi >= 0) moveTo(pi);
        }
        break;
      }
      case 'Enter':
        if (r) {
          e.preventDefault();
          activate(r, false);
        }
        break;
      case ' ':
        if (r) {
          e.preventDefault();
          activate(r, true);
        }
        break;
      default:
    }
  };

  /** Mouse drag of an entry onto a folder moves it there. */
  const startDrag = (ev: ReactPointerEvent, r: Row) => {
    if (ev.button !== 0 || ev.pointerType === 'touch') return;
    const start = { x: ev.clientX, y: ev.clientY };
    let active = false;
    const targetAt = (x: number, y: number): string | null => {
      const el = document.elementFromPoint(x, y)?.closest<HTMLElement>('[data-tree-dir]');
      return el?.dataset.treeDir ?? null;
    };
    const move = (m: PointerEvent) => {
      if (!active && Math.hypot(m.clientX - start.x, m.clientY - start.y) < DRAG_THRESHOLD) return;
      active = true;
      const over = targetAt(m.clientX, m.clientY);
      const valid =
        over &&
        over !== r.entry.path &&
        !isUnder(r.entry.path, over) &&
        over !== parentOf(r.entry.path)
          ? over
          : null;
      const next = { paths: [r.entry.path], over: valid, x: m.clientX, y: m.clientY };
      dragRef.current = next;
      setDrag(next);
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      const d = dragRef.current;
      dragRef.current = null;
      setDrag(null);
      if (!active || !d) return;
      const swallowClick = () =>
        window.addEventListener('click', (c) => c.stopPropagation(), { capture: true, once: true });
      if (!d.over) {
        if (onDropOutside?.(d.paths, d.x, d.y)) swallowClick();
        return;
      }
      void commands
        .fsMove(source, d.paths, d.over, 'skip')
        .then((res) => {
          if (res.failed.length > 0) toast.error(res.failed.join('\n'));
          refreshTree(qc, source);
        })
        .catch((e: unknown) => toast.error(errorMessage(e)));
      // Swallow the click that ends the drag.
      swallowClick();
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };

  const first = Math.max(0, Math.floor(scroll / ROW) - OVERSCAN);
  const last = Math.min(rows.length, Math.ceil((scroll + height) / ROW) + OVERSCAN);
  const tabStop = rows[focusIndex]?.entry.path;

  return (
    <div
      ref={list}
      role="tree"
      aria-label={label}
      tabIndex={rows.length === 0 ? 0 : -1}
      data-tree-dir={root}
      onScroll={(e) => setScroll(e.currentTarget.scrollTop)}
      onKeyDown={onKeyDown}
      className={cn(
        'relative min-h-0 overflow-auto py-1 outline-none select-none',
        drag?.over === root && 'shadow-[inset_0_0_0_2px_var(--accent)]',
        className,
      )}
    >
      {rootState?.error ? (
        <p className="text-danger px-3 py-2 text-[12.5px]">{errorMessage(rootState.error)}</p>
      ) : rootState?.loading ? (
        <p className="text-subtle px-3 py-2 text-[12.5px]">{t('common.loading')}</p>
      ) : rows.length === 0 ? (
        <p className="text-subtle px-3 py-2 text-[12.5px]">{t('files.empty')}</p>
      ) : null}
      {/* As wide as the widest row (at least the panel): the rows span it, so a row's
          highlight reaches across, and the tree scrolls sideways when it is wider. */}
      <div
        ref={content}
        style={{ height: rows.length * ROW, minWidth: '100%' }}
        className="relative"
        data-tree-content=""
      >
        {rows.slice(first, last).map((r, k) => {
          const i = first + k;
          const e = r.entry;
          const isSel = e.path === selected;
          const isFocus = e.path === tabStop;
          const mark = decorate?.(e) ?? null;
          const row = (
            <div
              ref={keepFocus}
              role="treeitem"
              aria-level={r.depth + 1}
              aria-expanded={e.kind === 'dir' ? r.open : undefined}
              aria-selected={isSel}
              tabIndex={isFocus ? 0 : -1}
              data-tree-path={e.path}
              data-tree-dir={e.kind === 'dir' ? e.path : undefined}
              title={e.path}
              onPointerDown={(ev) => startDrag(ev, r)}
              onClick={() => {
                setFocus(e.path);
                onSelect?.(e);
                activate(r, true);
              }}
              onDoubleClick={() => {
                if (e.kind !== 'dir') onOpen(e, { preview: false });
              }}
              onFocus={() => setFocus(e.path)}
              onKeyDown={() => undefined}
              style={{ top: i * ROW, height: ROW, paddingLeft: 8 + r.depth * 14 }}
              className={cn(
                'absolute inset-x-1 flex cursor-default items-center gap-1.5 rounded-md pr-2 text-[13px] outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]',
                isSel
                  ? 'bg-text/[0.08] text-text'
                  : 'text-muted hover:bg-text/[0.05] hover:text-text',
                e.hidden && 'opacity-60',
                drag?.over === e.path && 'bg-accent-soft ring-accent ring-1',
                drag?.paths.includes(e.path) && 'opacity-50',
              )}
            >
              <span className="flex size-4 shrink-0 items-center justify-center">
                {e.kind === 'dir' ? (
                  <ChevronRight
                    className={cn(
                      'size-3.5 transition-transform duration-150',
                      r.open && 'rotate-90',
                      r.loading && 'animate-pulse',
                    )}
                  />
                ) : null}
              </span>
              <EntryIcon name={e.name} kind={e.kind} open={r.open} path={e.path} />
              <span className={cn('min-w-0 flex-1 truncate', mark && TONE_TEXT[mark.tone])}>
                {e.name}
              </span>
              {mark ? (
                mark.letter ? (
                  <span
                    title={mark.title}
                    data-git-letter={mark.letter}
                    className={cn(
                      'w-3 shrink-0 text-center font-mono text-[11px] font-semibold',
                      TONE_TEXT[mark.tone],
                    )}
                  >
                    {mark.letter}
                  </span>
                ) : (
                  <span
                    aria-hidden
                    data-git-dot=""
                    className={cn('mx-[3px] size-1.5 shrink-0 rounded-full', TONE_BG[mark.tone])}
                  />
                )
              ) : null}
            </div>
          );
          return menuFor ? (
            <ContextMenu key={e.path} items={menuFor(e)}>
              {row}
            </ContextMenu>
          ) : (
            <div key={e.path}>{row}</div>
          );
        })}
      </div>
      {/* In the body: a pane's backdrop filter would make it the box `fixed` places it in. */}
      {drag
        ? createPortal(
            <div
              className="bg-surface-3 border-border-strong pointer-events-none fixed z-[60] max-w-64 truncate rounded-[10px] border px-3 py-1.5 text-[12.5px] font-semibold shadow-[var(--shadow)]"
              // Beside the pointer, on its left in the right half of the window so it stays in view.
              style={
                drag.x > window.innerWidth / 2
                  ? { right: window.innerWidth - drag.x + 14, top: drag.y + 12 }
                  : { left: drag.x + 14, top: drag.y + 12 }
              }
            >
              {drag.paths[0]?.split(/[\\/]/).pop()}
            </div>,
            document.body,
          )
        : null}
    </div>
  );
}

function parentOf(path: string): string {
  return path.replace(/[\\/][^\\/]*$/, '') || '/';
}

/** Re-reads the listings of a source (after creating, renaming or deleting files). */
export function refreshTree(qc: ReturnType<typeof useQueryClient>, source?: FsSource): void {
  void qc.invalidateQueries({ queryKey: source ? ['fs', sourceKey(source)] : ['fs'] });
  void qc.invalidateQueries({ queryKey: ['sftp'] });
}
