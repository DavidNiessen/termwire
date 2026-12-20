// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * File explorers: browse this device, a saved host (over SFTP) or a container. A file explorer
 * is a tab of its own or a pane of a split tab, next to terminals and other file explorers; between the
 * file explorers of a split, files are copied (local ↔ remote and remote ↔ remote) by dragging
 * or with the copy buttons.
 */
import { useQuery } from '@tanstack/react-query';
import {
  ArrowDownUp,
  ArrowLeft,
  ArrowRight,
  Check,
  ChevronDown,
  Code2,
  Columns2,
  Container,
  Copy,
  Download,
  ExternalLink,
  Files,
  FolderOpen,
  FolderPlus,
  HardDrive,
  KeyRound,
  MoreHorizontal,
  Pencil,
  RefreshCw,
  Rows2,
  Search,
  SquareTerminal,
  Trash2,
  X,
} from 'lucide-react';
import {
  memo,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type FocusEvent,
  type KeyboardEvent,
  type MouseEvent,
  type PointerEvent as ReactPointerEvent,
  type Ref,
  type RefCallback,
  type RefObject,
} from 'react';
import { flushSync } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';
import { useShallow } from 'zustand/react/shallow';

import { askText } from '@/components/ask';
import { OsIcon } from '@/components/OsIcon';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  ContextMenu,
  DenseMenusProvider,
  DropdownMenu,
  type MenuItemDef,
} from '@/components/ui/overlay';
import { cn } from '@/lib/cn';
import { compareNatural } from '@/lib/collate';
import { EMPTY } from '@/lib/empty';
import { commands, errorMessage, type FileEntry, type Transfer } from '@/lib/ipc';
import { usePlatform } from '@/lib/platform';
import { useHosts } from '@/lib/queries';
import { useApp, type ExplorerTab } from '@/stores/app';

import { openInEditor } from '../editor/open';
import { useEditorSettings } from '../editor/settings';
import { EntryIcon } from '../files/fileIcons';
import { REMOTE_REFRESH, useFolderWatch, useRefreshWhenShown } from '../files/listing';
import { useKeepFocusInList } from '../files/keepFocus';
import { useRowHeight } from '../files/rowHeight';
import { requestClose, splitPane } from '../terminal/tabActions';

import {
  copyInto,
  downloadEntries,
  dropInto,
  refreshListings,
  removeEntries,
  toFsSource,
} from './actions';
import { Breadcrumbs } from './Breadcrumbs';
import {
  activeDrop,
  DRAG_THRESHOLD,
  dropTargetAt,
  fsKey,
  useDnd,
  validateDrop,
  type DropOp,
  type PaneRef,
} from './dnd';
import { listenOsDrops } from './osDrop';
import { baseName, joinPath, parentDir, samePath } from './paths';
import {
  clearSelection,
  clickSelect,
  EMPTY_SELECTION,
  ensureSelected,
  moveFocus,
  pruneSelection,
  selectAll,
  toggleSelect,
  type FocusMove,
  type Selection,
} from './selection';
import { SftpDialogs } from './SftpDialogs';
import {
  dirOn,
  explorerTitle,
  paneOf,
  placeKey,
  placeName,
  setPlace,
  setShownDir,
  siblingExplorers,
  useShownDirs,
  type PaneSource,
} from './store';
import {
  IncomingRow,
  TransferIcon,
  TransferWatcher,
  incomingTo,
  pathKey,
  transfersByPath,
  usePlaceTransfers,
} from './transfers';

const LONG_PRESS_MS = 450;
/** Row height with a mouse and with a finger (the rows' `h-8` and `pointer-coarse:h-11`). */
const ROW_FINE = 32;
const ROW_COARSE = 44;
/** Rows rendered above and below the visible ones. */
const OVERSCAN = 12;
/** Modification dates (one formatter: `toLocaleString` with options builds one per call). */
const DATE = new Intl.DateTimeFormat(undefined, { dateStyle: 'short', timeStyle: 'short' });

/**
 * The list's columns, by the width of the pane (container queries: a split can make it narrow
 * however wide the window is). As it narrows, the columns go in this order: permissions, the
 * modification date, the size; the name always stays and takes what is left.
 */
const COLUMNS =
  'grid-cols-[minmax(0,1fr)] @[14rem]:grid-cols-[minmax(0,1fr)_4rem] @sm:grid-cols-[minmax(0,1fr)_7.5rem_4rem] @xl:grid-cols-[minmax(0,1fr)_5.5rem_8.5rem_4.5rem]';
const PERMISSIONS_COLUMN = 'hidden @xl:block';
const MODIFIED_COLUMN = 'hidden @sm:block';
const SIZE_COLUMN = 'hidden @[14rem]:block';

type SortKey = 'name' | 'modified' | 'size';

/** Below this width (`@xs`) the split menu of a file explorer tab moves into its actions. */
const NARROW_PX = 320;

/** Whether element `ref` is narrower than `px`. */
function useNarrow(ref: RefObject<HTMLElement | null>, px: number): boolean {
  const [narrow, setNarrow] = useState(false);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const update = () => setNarrow(el.clientWidth < px);
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, [ref, px]);
  return narrow;
}

export function formatSize(n: number | null): string {
  if (n === null) return '—';
  if (n < 1024) return `${String(n)} B`;
  const u = ['KB', 'MB', 'GB', 'TB'];
  let v = n / 1024;
  let i = 0;
  while (v >= 1024 && i < u.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v.toFixed(v < 10 ? 1 : 0)} ${u[i] ?? 'TB'}`;
}

/**
 * The listing of the folder file explorer `paneId` shows. `active`: the explorer is in view
 * (its tab is shown, it is not a pane hidden behind a maximized one).
 */
function useListing(paneId: string, source: PaneSource, active: boolean) {
  const listing = useQuery({
    queryKey: ['sftp', paneId, placeKey(source), source.path],
    queryFn: () => commands.fsList(toFsSource(source), source.path),
    retry: false,
    // A folder on this device is watched (below); one on a server is read again now and then
    // while it is in view, and when it comes into view again.
    refetchInterval: source.kind === 'local' || !active ? false : REMOTE_REFRESH,
    refetchOnWindowFocus: true,
    refetchOnMount: 'always',
  });
  const shown = listing.data?.path;
  const { refetch } = listing;
  useFolderWatch(toFsSource(source), shown ? [shown] : [], () => void refetch());
  useRefreshWhenShown(active && source.kind !== 'local', () => void refetch());
  return listing;
}

/** The highlighted drop target, as a stable string-backed object. */
function useActiveDrop(): { paneId: string; path: string; op: DropOp } | null {
  const key = useDnd((s) => {
    const a = activeDrop(s);
    return a ? `${a.paneId}\n${a.op}\n${a.path}` : null;
  });
  return useMemo(() => {
    if (!key) return null;
    const [paneId = '', op, ...rest] = key.split('\n');
    return { paneId, op: op as DropOp, path: rest.join('\n') };
  }, [key]);
}

/** Swallows the click that follows a drag (it would otherwise change the selection). */
function swallowNextClick() {
  const swallow = (e: Event) => {
    e.stopPropagation();
    e.preventDefault();
  };
  window.addEventListener('click', swallow, { capture: true, once: true });
  setTimeout(() => window.removeEventListener('click', swallow, true), 0);
}

const KEY_MOVES: Record<string, FocusMove> = {
  ArrowUp: 'up',
  ArrowDown: 'down',
  Home: 'home',
  End: 'end',
  PageUp: 'pageUp',
  PageDown: 'pageDown',
};

function entryIcon(e: FileEntry) {
  return <EntryIcon name={e.name} kind={e.kind} path={e.path} />;
}

interface RowProps {
  entry: FileEntry;
  index: number;
  count: number;
  selected: boolean;
  /** The row the keyboard enters the list on. */
  tabStop: boolean;
  /** The highlighted drop target. */
  drop: boolean;
  /** A copy of the entry from or to here, shown on its icon. */
  transfer: Transfer | undefined;
  /** Hands the focus to the list when the row is scrolled away (`useKeepFocusInList`). */
  keepFocus: RefCallback<HTMLElement>;
}

/**
 * One row of the listing. Only what it shows: the list handles the pointer, the keyboard and
 * the context menu for all rows, so a row renders again only when its own state changes.
 */
const ExplorerRow = memo(function ExplorerRow({
  entry: e,
  index,
  count,
  selected,
  tabStop,
  drop,
  transfer,
  keepFocus,
}: RowProps) {
  return (
    <div
      ref={keepFocus}
      role="option"
      aria-selected={selected}
      // (Only the rows in view are rendered.)
      aria-posinset={index + 1}
      aria-setsize={count}
      data-index={index}
      data-drop-path={e.kind === 'dir' ? e.path : undefined}
      tabIndex={tabStop ? 0 : -1}
      draggable={false}
      className={cn(
        // One line at any width: every row is as tall as the others.
        'grid h-8 cursor-default items-center gap-3 rounded-[var(--radius-tab)] px-2.5 whitespace-nowrap outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] pointer-coarse:h-11',
        COLUMNS,
        selected ? 'bg-text/[0.08]' : 'hover:bg-text/[0.05]',
        e.hidden && 'opacity-60',
        drop && 'ring-accent bg-accent-soft ring-2',
      )}
    >
      <div className="flex min-w-0 items-center gap-2.5">
        {transfer ? <TransferIcon transfer={transfer}>{entryIcon(e)}</TransferIcon> : entryIcon(e)}
        <span className="min-w-0 truncate text-[13px]" title={e.name}>
          {e.name}
        </span>
      </div>
      <div className={cn('text-subtle truncate font-mono text-[11px]', PERMISSIONS_COLUMN)}>
        {e.permissions}
      </div>
      <div className={cn('text-subtle truncate text-xs tabular-nums', MODIFIED_COLUMN)}>
        {e.modified ? DATE.format(new Date(e.modified)) : '—'}
      </div>
      <div className={cn('text-subtle truncate text-right text-xs tabular-nums', SIZE_COLUMN)}>
        {e.kind === 'dir' ? '—' : formatSize(e.size ?? null)}
      </div>
    </div>
  );
});

/** What the pane does with the pointer and focus on its rows (the latest handlers). */
interface RowEvents {
  pointerDown: (ev: ReactPointerEvent, e: FileEntry) => void;
  click: (ev: MouseEvent, e: FileEntry) => void;
  doubleClick: (e: FileEntry) => void;
  focus: (e: FileEntry) => void;
  /** Before the context menu opens for `e`. */
  contextMenu: (e: FileEntry) => void;
}

/** Lets the pane bring a row into view (it may not be rendered). */
interface RowsHandle {
  /** Scrolls row `index` into the rendered rows; returns its element. */
  show: (index: number) => HTMLElement | null;
}

/**
 * The rows of the listing: only those in view (and a few around them) are rendered, so a
 * folder with thousands of entries opens and scrolls smoothly. `scroller` is the list that
 * scrolls them; the rows have a fixed height.
 */
const ExplorerRows = memo(function ExplorerRows({
  ref,
  entries,
  scroller,
  events,
  selected,
  tabStop,
  dropPath,
  transfers,
  menu,
  onTabStopShown,
}: {
  ref: Ref<RowsHandle>;
  entries: FileEntry[];
  scroller: RefObject<HTMLDivElement | null>;
  events: RefObject<RowEvents | null>;
  selected: ReadonlySet<string>;
  tabStop: string | undefined;
  /** The highlighted drop target in this pane, if any. */
  dropPath: string | null;
  /** Transfers from or to here, by `pathKey`. */
  transfers: ReadonlyMap<string, Transfer>;
  /** The context menu's items (for the row it was opened on). */
  menu: MenuItemDef[];
  /** Whether the tab stop row is rendered (the list takes the keyboard otherwise). */
  onTabStopShown: (shown: boolean) => void;
}) {
  const ROW = useRowHeight(ROW_FINE, ROW_COARSE);
  const box = useRef<HTMLDivElement>(null);
  const keepFocus = useKeepFocusInList(scroller);
  // The rows' part of the list in view: from `top` (may be negative), `height` tall.
  const [view, setView] = useState({ top: 0, height: 1000 });
  const measure = () => {
    const el = scroller.current;
    const rows = box.current;
    if (!el || !rows) return;
    const top = el.scrollTop - rows.offsetTop;
    const height = el.clientHeight;
    setView((v) => (v.top === top && v.height === height ? v : { top, height }));
  };
  // (After the commit: the list's ref is set after its children's layout effects.)
  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    el.addEventListener('scroll', measure, { passive: true });
    return () => {
      ro.disconnect();
      el.removeEventListener('scroll', measure);
    };
    // (Once: `measure` reads only refs.)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scroller]);

  const count = entries.length;
  const first = Math.max(0, Math.floor(view.top / ROW) - OVERSCAN);
  const last = Math.min(count, Math.ceil((view.top + view.height) / ROW) + OVERSCAN);
  const stopIndex = tabStop === undefined ? -1 : entries.findIndex((e) => e.path === tabStop);
  const stopShown = stopIndex >= first && stopIndex < last;
  useEffect(() => onTabStopShown(stopShown), [stopShown, onTabStopShown]);

  useImperativeHandle(ref, () => ({
    show: (index) => {
      const el = scroller.current;
      const rows = box.current;
      if (!el || !rows || index < 0) return null;
      const find = () => rows.querySelector<HTMLElement>(`[data-index="${String(index)}"]`);
      const found = find();
      if (found) return found;
      const top = rows.offsetTop + index * ROW;
      el.scrollTop = top < el.scrollTop ? top : top + ROW - el.clientHeight;
      flushSync(measure);
      return find();
    },
  }));

  const rowOf = (target: EventTarget): FileEntry | undefined => {
    const row = (target as HTMLElement).closest<HTMLElement>('[data-index]');
    return row ? entries[Number(row.dataset.index)] : undefined;
  };

  return (
    <ContextMenu items={menu}>
      {/* Keyboard input is handled by the listbox (roving focus). */}
      {/* eslint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-static-element-interactions */}
      <div
        ref={box}
        style={{ paddingTop: first * ROW, paddingBottom: (count - last) * ROW }}
        onPointerDown={(ev) => {
          const e = rowOf(ev.target);
          if (e) events.current?.pointerDown(ev, e);
        }}
        onClick={(ev) => {
          const e = rowOf(ev.target);
          if (e) events.current?.click(ev, e);
        }}
        onDoubleClick={(ev) => {
          const e = rowOf(ev.target);
          if (e) events.current?.doubleClick(e);
        }}
        onFocus={(ev: FocusEvent) => {
          const e = rowOf(ev.target);
          if (e) events.current?.focus(e);
        }}
        onContextMenu={(ev) => {
          const e = rowOf(ev.target);
          // (Not on a row: no menu of the rows.)
          if (e) events.current?.contextMenu(e);
          else ev.preventDefault();
        }}
      >
        {entries.slice(first, last).map((e, k) => (
          <ExplorerRow
            key={e.path}
            entry={e}
            index={first + k}
            count={count}
            selected={selected.has(e.path)}
            tabStop={e.path === tabStop}
            drop={dropPath !== null && samePath(dropPath, e.path)}
            transfer={transfers.size > 0 ? transfers.get(pathKey(e.path)) : undefined}
            keepFocus={keepFocus}
          />
        ))}
      </div>
    </ContextMenu>
  );
});

interface PaneProps {
  paneId: string;
  source: PaneSource;
  /** The split the file explorer is a pane of, if any. */
  wsId: string | null;
  /** Shows its own split and close buttons (a split's pane header has them otherwise). */
  controls: boolean;
  /** The explorer is in view. */
  active: boolean;
}

function Pane({ paneId, source, wsId, controls, active: shown }: PaneProps) {
  const { t } = useTranslation();
  const hosts = useHosts().data ?? EMPTY;
  const pane: PaneRef = useMemo(() => ({ paneId }), [paneId]);
  const { settings: editor } = useEditorSettings();
  const showHidden = editor.showHidden;
  const [history, setHistory] = useState<string[]>([]);
  const [forward, setForward] = useState<string[]>([]);
  const [filter, setFilter] = useState('');
  const [rawSel, setSel] = useState<Selection>(EMPTY_SELECTION);
  // Touch selection mode (entered by long-press): taps toggle instead of opening.
  const [selectMode, setSelectMode] = useState(false);
  const [editingPath, setEditingPath] = useState<string | null>(null);
  const [sort, setSort] = useState<{ key: SortKey; asc: boolean }>({
    key: 'name',
    asc: true,
  });
  // In a narrow pane the filter is a button until it is opened (then it takes the header).
  const [filterOpen, setFilterOpen] = useState(false);
  const filterRef = useRef<HTMLInputElement>(null);
  const sectionRef = useRef<HTMLElement>(null);
  const narrow = useNarrow(sectionRef, NARROW_PX);
  useEffect(() => {
    if (filterOpen) filterRef.current?.focus();
  }, [filterOpen]);
  const listRef = useRef<HTMLDivElement>(null);
  const rowsHandle = useRef<RowsHandle | null>(null);
  const rowHeight = useRowHeight(ROW_FINE, ROW_COARSE);
  const [stopShown, setStopShown] = useState(true);
  // The row the context menu was opened on.
  const [menuEntry, setMenuEntry] = useState<FileEntry | null>(null);
  const pointerType = useRef<string>('mouse');
  const longPressed = useRef(false);
  const active = useActiveDrop();

  const listing = useListing(paneId, source, shown);
  const path = listing.data?.path ?? source.path ?? '';
  // Other panes copy into the folder shown here.
  const loaded = listing.data?.path;
  useEffect(() => {
    if (loaded) setShownDir(paneId, source, loaded);
  }, [paneId, source, loaded]);
  const entries = useMemo(() => {
    const list = (listing.data?.entries ?? [])
      .filter((e) => showHidden || !e.hidden)
      .filter((e) => !filter || e.name.toLowerCase().includes(filter.toLowerCase()));
    const dir = (e: FileEntry) => (e.kind === 'dir' ? 0 : 1);
    return [...list].sort((a, b) => {
      const d = dir(a) - dir(b);
      if (d !== 0) return d;
      const v =
        sort.key === 'name'
          ? compareNatural(a.name, b.name)
          : sort.key === 'size'
            ? (a.size ?? 0) - (b.size ?? 0)
            : (a.modified ?? 0) - (b.modified ?? 0);
      return sort.asc ? v : -v;
    });
  }, [listing.data, showHidden, filter, sort]);
  const order = useMemo(() => entries.map((e) => e.path), [entries]);
  // Copies from or to this pane show their progress on the entry's icon.
  const transfers = usePlaceTransfers(source);
  const transferMap = useMemo(() => transfersByPath(transfers, source), [transfers, source]);
  const incoming = useMemo(
    () =>
      path
        ? incomingTo(
            transfers,
            source,
            path,
            (listing.data?.entries ?? []).map((e) => e.path),
          )
        : [],
    [transfers, source, path, listing.data],
  );

  // Entries that vanished (refresh, filter, hidden files) are not part of the selection.
  const sel = useMemo(() => pruneSelection(rawSel, order), [rawSel, order]);
  const selecting = selectMode && sel.selected.size > 0;

  const clearSelected = () => {
    setSel(clearSelection);
    setSelectMode(false);
  };
  const clearAll = () => {
    setSel(EMPTY_SELECTION);
    setSelectMode(false);
  };
  const navigate = (p: string) => {
    setHistory((h) => [...h, path]);
    setForward([]);
    clearAll();
    setPlace(paneId, { ...source, path: p });
  };
  const refresh = () => refreshListings();
  const selectedEntries = useMemo(
    () => (sel.selected.size === 0 ? EMPTY : entries.filter((e) => sel.selected.has(e.path))),
    [entries, sel.selected],
  );
  const targetsFor = (e: FileEntry) => (sel.selected.has(e.path) ? selectedEntries : [e]);
  const host = source.kind === 'remote' ? hosts.find((h) => h.id === source.hostId) : null;
  // What the place is called in the header: the host, this device or the container.
  const placeLabel =
    source.kind === 'container' ? placeName(source, hosts) : (host?.label ?? t('sftp.local'));

  // The other file explorers of the split: copies go to the folder one of them shows.
  const targets = useApp(useShallow((s) => siblingExplorers(paneId, s.tabs)));
  const transferLabel = (to: ExplorerTab) =>
    source.kind === 'local' && to.place.kind !== 'local'
      ? t('sftp.uploadTo', { name: placeName(to.place, hosts) })
      : source.kind !== 'local' && to.place.kind === 'local'
        ? t('sftp.downloadToDevice')
        : t('sftp.copyToTarget');
  const transfer = (items: FileEntry[], to: ExplorerTab) => {
    const dir = dirOn(to.place, useShownDirs.getState().dirs[to.id]);
    if (!dir) {
      toast.error(t('sftp.noTarget'));
      return;
    }
    void copyInto(
      source,
      items.map((e) => e.path),
      to.place,
      dir,
    );
  };
  /** Copy entries for `items`: one per target pane ("Upload to web-1" for a single one). */
  const copyItems = (items: FileEntry[]): MenuItemDef[] => {
    const count = items.length > 1 ? ` (${String(items.length)})` : '';
    const only = targets.length === 1 ? targets[0] : undefined;
    if (only) {
      return [
        {
          label: `${transferLabel(only)}${count}`,
          icon: <Copy />,
          onSelect: () => transfer(items, only),
        },
      ];
    }
    if (targets.length === 0) return [];
    return [
      {
        label: `${t('sftp.copyToPane')}${count}`,
        icon: <Copy />,
        items: targets.map((to) => ({
          label: to.title || placeName(to.place, hosts),
          onSelect: () => transfer(items, to),
        })),
      },
    ];
  };

  const act = async (fn: () => Promise<unknown>) => {
    try {
      await fn();
    } catch (e) {
      toast.error(errorMessage(e));
    }
    await refresh();
  };

  const openWithSystem = (e: FileEntry) =>
    void commands
      .fsEdit(toFsSource(source), e.path)
      .catch((err: unknown) => toast.error(errorMessage(err)));
  // Beside this file explorer, as a split (or in the editor pane its split has).
  const openInTermwire = (e: FileEntry) =>
    openInEditor({ source: toFsSource(source), path: e.path, near: paneId });
  const openEntry = (e: FileEntry) => {
    if (e.kind === 'dir') navigate(e.path);
    else if (editor.openWith === 'system') openWithSystem(e);
    else openInTermwire(e);
  };

  const rename = async (e: FileEntry) => {
    const n = await askText({
      title: t('sftp.rename'),
      label: t('sftp.newName'),
      initial: e.name,
      confirm: t('sftp.rename'),
    });
    if (n && n !== e.name)
      void act(() => commands.fsRename(toFsSource(source), e.path, joinPath(path, n)));
  };

  const menuFor = (targets: FileEntry[]): MenuItemDef[] => {
    const one = targets.length === 1 ? targets[0] : undefined;
    const count = targets.length;
    return [
      ...(one?.kind === 'dir'
        ? [{ label: t('sftp.open'), icon: <FolderOpen />, onSelect: () => navigate(one.path) }]
        : []),
      ...(one && one.kind !== 'dir'
        ? [
            { label: t('sftp.openInEditor'), icon: <Code2 />, onSelect: () => openInTermwire(one) },
            {
              label: t('files.openWithSystem'),
              icon: <ExternalLink />,
              onSelect: () => openWithSystem(one),
            },
          ]
        : []),
      ...copyItems(targets),
      ...(source.kind !== 'local'
        ? [
            {
              label: count > 1 ? `${t('sftp.download')} (${String(count)})` : t('sftp.download'),
              icon: <Download />,
              onSelect: () => void downloadEntries(source, targets),
            },
          ]
        : []),
      ...(one
        ? [{ label: t('sftp.rename'), icon: <Pencil />, onSelect: () => void rename(one) }]
        : []),
      {
        label: t('sftp.permissions'),
        icon: <KeyRound />,
        onSelect: () => {
          void askText({
            title: t('sftp.permissionsTitle'),
            label: t('sftp.permissionsPrompt'),
            initial: ((targets[0]?.mode ?? 0o644) & 0o7777).toString(8),
            confirm: t('common.save'),
          }).then((m) => {
            const mode = m?.trim();
            if (mode && /^[0-7]{3,4}$/.test(mode))
              void act(async () => {
                for (const x of targets)
                  await commands.fsChmod(toFsSource(source), x.path, parseInt(mode, 8));
              });
          });
        },
      },
      { separator: true },
      {
        label: count > 1 ? t('sftp.deleteCount', { count }) : t('common.delete'),
        icon: <Trash2 />,
        danger: true,
        onSelect: () => void removeEntries(source, targets),
      },
    ];
  };

  /** Mouse/pen press on a row: becomes a drag after a few pixels of movement. */
  const startPointerDrag = (ev: ReactPointerEvent, e: FileEntry) => {
    const start = { x: ev.clientX, y: ev.clientY };
    const items = (sel.selected.has(e.path) ? selectedEntries : [e]).map((x) => ({
      path: x.path,
      name: x.name,
      kind: x.kind,
    }));
    const from = { pane, fsKey: fsKey(source), paths: items.map((x) => x.path) };
    const update = (x: number, y: number) => {
      const target = dropTargetAt(x, y);
      const to = target ? paneOf(target.paneId) : null;
      const op = target && to ? validateDrop(from, target, fsKey(to), target.path) : null;
      useDnd.setState((s) => (s.drag ? { drag: { ...s.drag, x, y, target, op } } : s));
    };
    const cleanup = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onCancel);
      window.removeEventListener('keydown', onKey, true);
    };
    const onMove = (m: PointerEvent) => {
      if (!useDnd.getState().drag) {
        if (Math.hypot(m.clientX - start.x, m.clientY - start.y) < DRAG_THRESHOLD) return;
        if (!sel.selected.has(e.path)) setSel((s) => ensureSelected(s, e.path));
        window.getSelection()?.removeAllRanges();
        useDnd.setState({
          drag: { source, pane, items, x: m.clientX, y: m.clientY, target: null, op: null },
        });
      }
      update(m.clientX, m.clientY);
    };
    const onUp = () => {
      cleanup();
      const d = useDnd.getState().drag;
      if (!d) return;
      useDnd.setState({ drag: null });
      swallowNextClick();
      if (d.target && d.op) void dropInto(source, from.paths.slice(), d.target, d.op);
    };
    const onCancel = () => {
      cleanup();
      useDnd.setState({ drag: null });
    };
    const onKey = (k: globalThis.KeyboardEvent) => {
      if (k.key !== 'Escape' || !useDnd.getState().drag) return;
      k.preventDefault();
      k.stopPropagation();
      onCancel();
      swallowNextClick();
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onCancel);
    window.addEventListener('keydown', onKey, true);
  };

  /** Touch press on a row: a long press enters selection mode. */
  const startLongPress = (ev: ReactPointerEvent, e: FileEntry) => {
    // Keeps the context menu's own long-press from opening on top (Radix checks this).
    ev.preventDefault();
    const start = { x: ev.clientX, y: ev.clientY };
    longPressed.current = false;
    const timer = window.setTimeout(() => {
      longPressed.current = true;
      setSelectMode(true);
      setSel((s) => (s.selected.has(e.path) ? s : toggleSelect(s, e.path)));
      if ('vibrate' in navigator) navigator.vibrate(10);
      cleanup();
    }, LONG_PRESS_MS);
    const cleanup = () => {
      window.clearTimeout(timer);
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', cleanup);
      window.removeEventListener('pointercancel', cleanup);
    };
    const onMove = (m: PointerEvent) => {
      if (Math.hypot(m.clientX - start.x, m.clientY - start.y) > 10) cleanup();
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', cleanup);
    window.addEventListener('pointercancel', cleanup);
  };

  const onRowPointerDown = (ev: ReactPointerEvent, e: FileEntry) => {
    pointerType.current = ev.pointerType;
    if (ev.button !== 0) return;
    if (ev.pointerType === 'touch') startLongPress(ev, e);
    else startPointerDrag(ev, e);
  };

  const onRowClick = (ev: MouseEvent, e: FileEntry) => {
    if (longPressed.current) {
      longPressed.current = false;
      return;
    }
    if (selecting) {
      setSel((s) => toggleSelect(s, e.path));
      return;
    }
    // Selection mode ends once its selection is empty.
    if (selectMode) setSelectMode(false);
    if (pointerType.current === 'touch' && e.kind === 'dir') {
      navigate(e.path);
      return;
    }
    setSel((s) =>
      clickSelect(s, order, e.path, { toggle: ev.ctrlKey || ev.metaKey, range: ev.shiftKey }),
    );
  };

  // The rows call the latest handlers (they render again only when their own state changes).
  const rowEvents = useRef<RowEvents | null>(null);
  useLayoutEffect(() => {
    rowEvents.current = {
      pointerDown: onRowPointerDown,
      click: onRowClick,
      doubleClick: (e) => {
        if (!selecting) openEntry(e);
      },
      focus: (e) => setSel((s) => (s.focus === e.path ? s : { ...s, focus: e.path })),
      contextMenu: (e) => {
        setSel((s) => ensureSelected(s, e.path));
        setMenuEntry(e);
      },
    };
  });

  const focusRow = (key: string | null) => {
    if (key === null) return;
    const el = rowsHandle.current?.show(order.indexOf(key));
    el?.focus();
    el?.scrollIntoView({ block: 'nearest' });
  };

  const onListKeyDown = (ev: KeyboardEvent) => {
    const mod = ev.ctrlKey || ev.metaKey;
    const move = KEY_MOVES[ev.key];
    if (move && !ev.altKey) {
      ev.preventDefault();
      const page = Math.max(1, Math.floor((listRef.current?.clientHeight ?? 400) / rowHeight));
      const next = moveFocus(sel, order, move, ev.shiftKey, page);
      setSel(next);
      focusRow(next.focus);
      return;
    }
    if (mod && ev.key.toLowerCase() === 'a') {
      ev.preventDefault();
      setSel((s) => selectAll(s, order));
      return;
    }
    const focused = entries.find((x) => x.path === sel.focus);
    switch (ev.key) {
      case 'Escape':
        if (sel.selected.size > 0) {
          ev.preventDefault();
          ev.stopPropagation();
          clearSelected();
        }
        return;
      case 'Enter':
        if (focused) {
          ev.preventDefault();
          openEntry(focused);
        }
        return;
      case 'Delete':
        if (selectedEntries.length > 0) {
          ev.preventDefault();
          void removeEntries(source, selectedEntries);
        }
        return;
      case 'F2':
        if (focused) {
          ev.preventDefault();
          void rename(focused);
        }
        return;
      case ' ':
        if (focused) {
          ev.preventDefault();
          setSel((s) =>
            mod ? toggleSelect(s, focused.path) : clickSelect(s, order, focused.path),
          );
        }
        return;
      case 'Backspace': {
        const up = parentDir(path);
        if (up) {
          ev.preventDefault();
          navigate(up);
        }
        return;
      }
      default:
    }
    if (ev.altKey && ev.key === 'ArrowUp') {
      const up = parentDir(path);
      if (up) {
        ev.preventDefault();
        navigate(up);
      }
    }
  };

  const isDrop = (p: string) => active?.paneId === paneId && samePath(active.path, p);
  const sortLabels: Record<SortKey, string> = {
    name: t('sftp.name'),
    modified: t('sftp.modified'),
    size: t('sftp.size'),
  };
  const sortBtn = (key: SortKey, cls?: string) => (
    <button
      type="button"
      className={cn('hover:text-text truncate text-left', cls)}
      onClick={() => setSort((s) => ({ key, asc: s.key === key ? !s.asc : true }))}
    >
      {sortLabels[key]}
      {sort.key === key ? (sort.asc ? ' ↑' : ' ↓') : ''}
    </button>
  );
  const check = (on: boolean) => (on ? <Check /> : <span className="size-4 shrink-0" />);
  // Also for the columns a narrow pane leaves out.
  const sortMenu: MenuItemDef = {
    label: t('sftp.sortBy'),
    icon: <ArrowDownUp />,
    items: [
      ...(['name', 'modified', 'size'] as const).map((key) => ({
        label: sortLabels[key],
        icon: check(sort.key === key),
        onSelect: () => setSort((s) => ({ key, asc: s.key === key ? s.asc : true })),
      })),
      { separator: true },
      {
        label: t('sftp.ascending'),
        icon: check(sort.asc),
        onSelect: () => setSort((s) => ({ ...s, asc: true })),
      },
      {
        label: t('sftp.descending'),
        icon: check(!sort.asc),
        onSelect: () => setSort((s) => ({ ...s, asc: false })),
      },
    ],
  };
  const splitItems: MenuItemDef[] = [
    {
      label: t('shortcuts.splitRight'),
      icon: <Columns2 />,
      onSelect: () => splitPane(paneId, 'right'),
    },
    {
      label: t('shortcuts.splitDown'),
      icon: <Rows2 />,
      onSelect: () => splitPane(paneId, 'bottom'),
    },
    { separator: true },
    {
      label: t('panes.splitRightTerminal'),
      icon: <SquareTerminal />,
      onSelect: () => splitPane(paneId, 'right', 'terminal'),
    },
    {
      label: t('panes.splitDownTerminal'),
      icon: <SquareTerminal />,
      onSelect: () => splitPane(paneId, 'bottom', 'terminal'),
    },
  ];
  const closeFilter = () => {
    setFilter('');
    setFilterOpen(false);
  };
  const choose = (place: PaneSource) => setPlace(paneId, place);
  const tabStop = sel.focus !== null && order.includes(sel.focus) ? sel.focus : order[0];
  const menu = menuEntry ? menuFor(targetsFor(menuEntry)) : EMPTY;

  return (
    <section
      ref={sectionRef}
      aria-label={placeLabel}
      className={cn(
        // Sized by the pane, not the window: a split can make it narrow.
        '@container flex h-full min-h-0 min-w-0 flex-col transition-shadow',
        isDrop(path) && 'shadow-[inset_0_0_0_2px_var(--accent)]',
      )}
      data-explorer-pane={paneId}
      data-drop-path={path || undefined}
      onDragStart={(e) => e.preventDefault()}
    >
      {/* Narrow: the location is an icon, the filter a button that opens over the header, the
          split menu part of the actions. */}
      <header className="flex items-center gap-1.5 px-3 pt-3 @md:gap-2">
        <div className={cn('flex min-w-0 flex-1 items-center', filterOpen && '@max-md:hidden')}>
          <DropdownMenu
            align="start"
            trigger={
              <button
                type="button"
                // Starts with the place it shows (only an icon in a narrow pane).
                aria-label={t('sftp.chooseHostFrom', { place: placeLabel })}
                title={t('sftp.chooseHost')}
                className="hover:bg-text/[0.05] data-[state=open]:bg-text/[0.08] -ml-1 flex min-w-0 items-center gap-1.5 rounded-[var(--radius-control)] py-0.5 pr-1 pl-1 text-left @3xs:gap-2 @3xs:pr-1.5"
              >
                {host ? (
                  <OsIcon os={host.os} size="sm" />
                ) : source.kind === 'container' ? (
                  <span className="bg-accent-soft text-accent-text flex size-7 shrink-0 items-center justify-center rounded-[var(--radius-tab)]">
                    <Container className="size-3.5" />
                  </span>
                ) : (
                  <span className="bg-accent-soft text-accent-text flex size-7 shrink-0 items-center justify-center rounded-[var(--radius-tab)]">
                    <HardDrive className="size-3.5" />
                  </span>
                )}
                <span className="hidden min-w-0 truncate text-[13px] font-semibold @3xs:block">
                  {placeLabel}
                </span>
                <ChevronDown className="text-subtle size-3.5 shrink-0" />
              </button>
            }
            items={[
              {
                label: t('sftp.local'),
                icon: <HardDrive />,
                onSelect: () => choose({ kind: 'local', path: null }),
              },
              ...(hosts.length > 0 ? [{ separator: true as const }] : []),
              ...hosts.map((h) => ({
                label: h.label,
                icon: <OsIcon os={h.os} size="sm" />,
                onSelect: () => choose({ kind: 'remote', hostId: h.id, path: null }),
              })),
            ]}
          />
        </div>
        <div
          className={cn(
            'relative',
            filterOpen ? 'min-w-0 flex-1 @md:flex-none' : 'hidden @md:block',
          )}
        >
          <Search className="text-subtle pointer-events-none absolute top-1/2 left-2 size-3.5 -translate-y-1/2" />
          <Input
            ref={filterRef}
            aria-label={t('sftp.filter')}
            placeholder={t('sftp.filter')}
            className={cn('h-8 pl-7 text-[13px] @lg:w-32', filterOpen ? 'w-full @md:w-24' : 'w-24')}
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape' && (filter || filterOpen)) {
                e.preventDefault();
                e.stopPropagation();
                closeFilter();
              }
            }}
            // Narrow: back to the button (marked while it filters), the actions come back.
            onBlur={() => setFilterOpen(false)}
          />
        </div>
        {filterOpen ? (
          <Button
            size="icon-sm"
            variant="ghost"
            className="@md:hidden"
            aria-label={t('sftp.clearFilter')}
            title={t('sftp.clearFilter')}
            // (The field keeps the focus: it would close before the click otherwise.)
            onMouseDown={(e) => e.preventDefault()}
            onClick={closeFilter}
          >
            <X className="size-4" />
          </Button>
        ) : (
          <Button
            size="icon-sm"
            variant="ghost"
            className={cn('@md:hidden', filter && 'bg-text/[0.08] text-accent-text')}
            aria-label={filter ? t('sftp.filteredBy', { filter }) : t('sftp.filter')}
            title={filter ? t('sftp.filteredBy', { filter }) : t('sftp.filter')}
            onClick={() => setFilterOpen(true)}
          >
            <Search className="size-4" />
          </Button>
        )}
        <div className={cn('contents', filterOpen && '@max-md:hidden')}>
          <DropdownMenu
            trigger={
              <Button
                size="sm"
                variant="ghost"
                aria-label={t('sftp.actions')}
                className="@max-md:px-2"
              >
                <MoreHorizontal className="size-4 @md:hidden" />
                <span className="hidden @md:inline">{t('sftp.actions')}</span>
              </Button>
            }
            items={[
              {
                label: t('sftp.newFolder'),
                icon: <FolderPlus />,
                onSelect: () => {
                  void askText({
                    title: t('sftp.newFolder'),
                    label: t('sftp.folderName'),
                    confirm: t('sftp.create'),
                  }).then((n) => {
                    if (n) void act(() => commands.fsMkdir(toFsSource(source), joinPath(path, n)));
                  });
                },
              },
              {
                label: t('sftp.selectAll'),
                icon: <Files />,
                disabled: order.length === 0,
                onSelect: () => setSel((s) => selectAll(s, order)),
              },
              sortMenu,
              { label: t('sftp.refresh'), icon: <RefreshCw />, onSelect: () => void refresh() },
              ...(controls && narrow
                ? [
                    { separator: true as const },
                    { label: t('explorerTab.split'), icon: <Columns2 />, items: splitItems },
                  ]
                : []),
            ]}
          />
          {controls ? (
            <DropdownMenu
              trigger={
                <Button
                  size="icon-sm"
                  variant="ghost"
                  className="hidden @xs:inline-flex"
                  aria-label={t('explorerTab.split')}
                  title={t('explorerTab.splitHint')}
                >
                  <Columns2 className="size-4" />
                </Button>
              }
              items={splitItems}
            />
          ) : null}
          {controls && wsId ? (
            <Button
              size="icon-sm"
              variant="ghost"
              aria-label={t('explorerTab.closePane')}
              title={t('explorerTab.closePane')}
              onClick={() => requestClose(wsId, paneId)}
            >
              <X className="size-4" />
            </Button>
          ) : null}
        </div>
      </header>
      <div className="flex items-center gap-1 px-3 py-2">
        <Button
          size="icon-sm"
          variant="ghost"
          aria-label={t('sftp.back')}
          disabled={history.length === 0}
          onClick={() => {
            const prev = history[history.length - 1];
            if (prev === undefined) return;
            setForward((f) => [path, ...f]);
            setHistory((h) => h.slice(0, -1));
            setSel(EMPTY_SELECTION);
            setPlace(paneId, { ...source, path: prev });
          }}
        >
          <ArrowLeft className="size-4" />
        </Button>
        <Button
          size="icon-sm"
          variant="ghost"
          // A narrow pane leaves it out while there is nowhere to go.
          className={cn(forward.length === 0 && '@max-3xs:hidden')}
          aria-label={t('sftp.forward')}
          disabled={forward.length === 0}
          onClick={() => {
            const next = forward[0];
            if (next === undefined) return;
            setForward((f) => f.slice(1));
            setHistory((h) => [...h, path]);
            setSel(EMPTY_SELECTION);
            setPlace(paneId, { ...source, path: next });
          }}
        >
          <ArrowRight className="size-4" />
        </Button>
        {editingPath !== null ? (
          <Input
            autoFocus
            aria-label={t('sftp.path')}
            className="h-8 min-w-0 flex-1 font-mono text-[12px]"
            value={editingPath}
            onChange={(e) => setEditingPath(e.target.value)}
            onBlur={() => setEditingPath(null)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                navigate(editingPath);
                setEditingPath(null);
              }
              if (e.key === 'Escape') setEditingPath(null);
            }}
          />
        ) : (
          <Breadcrumbs
            path={path}
            label={t('sftp.path')}
            isDrop={isDrop}
            onNavigate={navigate}
            onRefresh={() => void refresh()}
            onEdit={() => setEditingPath(path)}
          />
        )}
      </div>
      <div
        className={cn(
          'text-subtle grid gap-3 border-y border-[var(--border)] px-4 py-1.5 text-[12px] font-medium whitespace-nowrap',
          COLUMNS,
        )}
      >
        {sortBtn('name')}
        <span className={cn('truncate', PERMISSIONS_COLUMN)}>{t('sftp.permissionsTitle')}</span>
        {sortBtn('modified', MODIFIED_COLUMN)}
        {sortBtn('size', cn('text-right', SIZE_COLUMN))}
      </div>
      <div
        ref={listRef}
        className="relative min-h-0 flex-1 overflow-x-hidden overflow-y-auto px-1.5 py-1 outline-none select-none"
        role="listbox"
        // The keyboard enters on the tab stop row; on the list while that is scrolled away.
        tabIndex={stopShown || order.length === 0 ? -1 : 0}
        aria-multiselectable
        aria-label={t('sftp.files')}
        onKeyDown={onListKeyDown}
        onClick={(ev) => {
          // A click on the empty area below the rows clears the selection.
          if (ev.target === ev.currentTarget && !selecting) clearSelected();
        }}
      >
        {listing.isError ? (
          <p className="text-danger p-4 text-[13px]">{errorMessage(listing.error)}</p>
        ) : null}
        {listing.isLoading ? (
          <p className="text-subtle p-4 text-[13px]">{t('common.loading')}</p>
        ) : null}
        <ExplorerRows
          entries={entries}
          scroller={listRef}
          ref={rowsHandle}
          events={rowEvents}
          selected={sel.selected}
          tabStop={tabStop}
          dropPath={active?.paneId === paneId ? active.path : null}
          transfers={transferMap}
          menu={menu}
          onTabStopShown={setStopShown}
        />
        {incoming.map((x) => (
          <IncomingRow key={x.id} transfer={x} />
        ))}
      </div>
      <footer
        className="text-subtle flex min-h-10 items-center gap-1 border-t border-[var(--border)] px-3 py-1 text-[12px]"
        aria-live="polite"
      >
        {selectedEntries.length > 0 ? (
          <>
            <span className="text-text min-w-0 flex-1 truncate font-medium">
              {t('sftp.selectedCount', { count: selectedEntries.length, total: entries.length })}
            </span>
            {targets.length === 1 && targets[0] ? (
              <Button
                size="icon-sm"
                variant="ghost"
                className="hidden @3xs:inline-flex"
                aria-label={transferLabel(targets[0])}
                title={transferLabel(targets[0])}
                onClick={() => targets[0] && transfer(selectedEntries, targets[0])}
              >
                <Copy className="size-3.5" />
              </Button>
            ) : targets.length > 1 ? (
              <DropdownMenu
                trigger={
                  <Button
                    size="icon-sm"
                    variant="ghost"
                    className="hidden @3xs:inline-flex"
                    aria-label={t('sftp.copyToPane')}
                    title={t('sftp.copyToPane')}
                  >
                    <Copy className="size-3.5" />
                  </Button>
                }
                items={targets.map((to) => ({
                  label: to.title || placeName(to.place, hosts),
                  onSelect: () => transfer(selectedEntries, to),
                }))}
              />
            ) : null}
            {/* (Narrow: copying and deleting are in the More menu.) */}
            <Button
              size="icon-sm"
              variant="ghost"
              className="hidden @3xs:inline-flex"
              aria-label={t('sftp.deleteCount', { count: selectedEntries.length })}
              title={t('common.delete')}
              onClick={() => void removeEntries(source, selectedEntries)}
            >
              <Trash2 className="size-3.5" />
            </Button>
            <DropdownMenu
              trigger={
                <Button size="icon-sm" variant="ghost" aria-label={t('sftp.more')}>
                  <MoreHorizontal className="size-3.5" />
                </Button>
              }
              items={menuFor(selectedEntries)}
            />
            <Button
              size="icon-sm"
              variant="ghost"
              aria-label={t('sftp.clearSelection')}
              title={t('sftp.clearSelection')}
              onClick={() => clearSelected()}
            >
              <X className="size-3.5" />
            </Button>
          </>
        ) : (
          <span className="truncate">{t('sftp.itemCount', { count: entries.length })}</span>
        )}
      </footer>
    </section>
  );
}

/** Follows the pointer during an in-app drag: item count and what the drop would do. */
function DragPreview() {
  const { t } = useTranslation();
  const drag = useDnd((s) => s.drag);
  if (!drag) return null;
  const first = drag.items[0];
  const label =
    drag.items.length === 1 && first
      ? first.name
      : t('sftp.dragCount', { count: drag.items.length });
  const folder = drag.target ? baseName(drag.target.path) || drag.target.path : '';
  const hint = drag.op
    ? t(drag.op === 'move' ? 'sftp.dropMove' : 'sftp.dropCopy', { folder })
    : drag.target
      ? t('sftp.dropInvalid')
      : null;
  return (
    <>
      <style>{`*{cursor:${drag.op ? 'copy' : drag.target ? 'no-drop' : 'grabbing'} !important}`}</style>
      <div
        role="status"
        aria-live="polite"
        className="bg-surface-3 border-border-strong pointer-events-none fixed z-[60] flex max-w-72 items-center gap-2 rounded-[10px] border px-3 py-1.5 text-[12.5px] shadow-[var(--shadow)]"
        // Beside the pointer, on its left in the right half of the window so it stays in view.
        style={
          drag.x > window.innerWidth / 2
            ? { right: window.innerWidth - drag.x + 14, top: drag.y + 12 }
            : { left: drag.x + 14, top: drag.y + 12 }
        }
      >
        {drag.items.length > 1 ? (
          <Files className="text-accent size-4 shrink-0" />
        ) : first ? (
          <EntryIcon name={first.name} kind={first.kind} path={first.path} />
        ) : null}
        <span className="min-w-0 truncate font-semibold">{label}</span>
        {hint ? <span className="text-muted shrink-0">{hint}</span> : null}
      </div>
    </>
  );
}

/**
 * Pieces shared by all file explorer tabs, mounted once by the shell: the transfer watcher,
 * the drag preview, the confirmation dialogs and drops from the system's file manager.
 */
export function ExplorerGlobals() {
  const platform = usePlatform();
  // Files dragged in from Explorer, Finder or a file manager (desktop only).
  useEffect(() => (platform.mobile ? undefined : listenOsDrops()), [platform.mobile]);
  return (
    <>
      <TransferWatcher />
      <DragPreview />
      <SftpDialogs />
    </>
  );
}

/**
 * A file explorer pane; its menus are the compact ones of the tool areas. `active`: it is in
 * view (a hidden one does not read its folder on a server again every few seconds).
 */
export const ExplorerPane = memo(function ExplorerPane(props: {
  pane: ExplorerTab;
  header?: boolean;
  active?: boolean;
}) {
  return (
    <DenseMenusProvider>
      <ExplorerPaneBody {...props} />
    </DenseMenusProvider>
  );
});

/**
 * A file explorer: a tab of its own, or a pane of a split. `header`: the split draws a pane
 * header with the split and close buttons, so the explorer leaves its own out.
 */
function ExplorerPaneBody({
  pane,
  header = false,
  active = true,
}: {
  pane: ExplorerTab;
  header?: boolean;
  active?: boolean;
}) {
  const hosts = useHosts();
  const dir = dirOn(
    pane.place,
    useShownDirs((s) => s.dirs[pane.id]),
  );

  // The title follows the place and folder shown until the explorer is renamed.
  const known = pane.place.kind === 'local' || hosts.data !== undefined;
  const title = known ? explorerTitle(placeName(pane.place, hosts.data), dir) : null;
  useEffect(() => {
    if (title && !pane.customTitle && title !== pane.title) {
      useApp.getState().updateTab(pane.id, { title });
    }
  }, [title, pane.id, pane.title, pane.customTitle]);

  return (
    <div className="flex h-full min-h-0 min-w-0 flex-1 flex-col">
      <Pane
        key={placeKey(pane.place)}
        paneId={pane.id}
        source={pane.place}
        wsId={pane.workspace ?? null}
        controls={!header}
        active={active}
      />
    </div>
  );
}
