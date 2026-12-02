// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * File explorer tabs: browse this device or a saved host (over SFTP) in one pane, or split the
 * tab into two panes side by side to copy files between places (local ↔ remote and remote ↔
 * remote) by dragging or with the copy buttons.
 */
import { useQuery } from '@tanstack/react-query';
import {
  ArrowLeft,
  ArrowRight,
  ChevronDown,
  ChevronRight,
  Code2,
  Columns2,
  Copy,
  Download,
  Eye,
  EyeOff,
  ExternalLink,
  File,
  Files,
  FileSymlink,
  Folder,
  FolderPlus,
  HardDrive,
  MoreHorizontal,
  Pencil,
  RefreshCw,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';

import { askText } from '@/components/ask';
import { OsIcon } from '@/components/OsIcon';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { ContextMenu, DropdownMenu, type MenuItemDef } from '@/components/ui/overlay';
import { cn } from '@/lib/cn';
import { EMPTY } from '@/lib/empty';
import { commands, errorMessage, type FileEntry } from '@/lib/ipc';
import { useBreakpoint, usePlatform } from '@/lib/platform';
import { useHosts } from '@/lib/queries';
import { useApp, type ExplorerTab } from '@/stores/app';

import { openFolder, openInEditor } from '../editor/open';
import { useEditorSettings } from '../editor/settings';

import {
  copyInto,
  downloadEntries,
  dropInto,
  refreshListings,
  removeEntries,
  toFsSource,
} from './actions';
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
  closeSplit,
  explorerTitle,
  paneOf,
  placeKey,
  placeName,
  setPane,
  splitTab,
  type PaneSource,
  type Side,
} from './store';
import {
  IncomingRow,
  TransferIcon,
  TransferWatcher,
  incomingTo,
  transferAt,
  useTransfers,
} from './transfers';

const LONG_PRESS_MS = 450;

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

/** The listing of the folder pane `side` of tab `tabId` shows (shared by the pane and its tab). */
function useListing(tabId: string, side: Side, source: PaneSource | null) {
  return useQuery({
    queryKey: ['sftp', tabId, side, source ? placeKey(source) : 'none', source?.path ?? null],
    queryFn: () =>
      source ? commands.fsList(toFsSource(source), source.path) : Promise.resolve(null),
    enabled: Boolean(source),
    retry: false,
  });
}

/** Splits a POSIX or Windows path into breadcrumb segments with their full paths. */
export function breadcrumbs(path: string): { name: string; path: string }[] {
  const win = /^[A-Za-z]:[\\/]/.test(path);
  const sep = win ? '\\' : '/';
  const parts = path.split(/[\\/]/).filter(Boolean);
  const out: { name: string; path: string }[] = [];
  let acc = win ? '' : '/';
  if (!win) out.push({ name: '/', path: '/' });
  for (const p of parts) {
    acc = win && acc === '' ? `${p}${sep}` : `${acc}${acc.endsWith(sep) ? '' : sep}${p}`;
    out.push({ name: p, path: acc });
  }
  return out;
}

/** The highlighted drop target, as a stable string-backed object. */
function useActiveDrop(): { tabId: string; side: Side; path: string; op: DropOp } | null {
  const key = useDnd((s) => {
    const a = activeDrop(s);
    return a ? `${a.tabId}\n${a.side}\n${a.op}\n${a.path}` : null;
  });
  return useMemo(() => {
    if (!key) return null;
    const [tabId = '', side, op, ...rest] = key.split('\n');
    return { tabId, side: side as Side, op: op as DropOp, path: rest.join('\n') };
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
  return e.kind === 'dir' ? (
    <Folder className="text-info size-4 shrink-0 fill-current/20" />
  ) : e.kind === 'symlink' ? (
    <FileSymlink className="text-muted size-4 shrink-0" />
  ) : (
    <File className="text-muted size-4 shrink-0" />
  );
}

interface PaneProps {
  tabId: string;
  side: Side;
  source: PaneSource;
  /** The other pane of a split tab (`null`: the tab has one pane). */
  other: PaneSource | null;
  /** The folder the other pane shows. */
  otherDir: string | null;
  /** Hidden (phones show one pane of a split at a time). */
  hidden?: boolean;
}

function Pane({ tabId, side, source, other, otherDir, hidden = false }: PaneProps) {
  const { t } = useTranslation();
  const hosts = useHosts().data ?? EMPTY;
  const pane: PaneRef = useMemo(() => ({ tabId, side }), [tabId, side]);
  const { settings: editor } = useEditorSettings();
  const [history, setHistory] = useState<string[]>([]);
  const [forward, setForward] = useState<string[]>([]);
  const [filter, setFilter] = useState('');
  const [showHidden, setShowHidden] = useState(false);
  const [rawSel, setSel] = useState<Selection>(EMPTY_SELECTION);
  // Touch selection mode (entered by long-press): taps toggle instead of opening.
  const [selectMode, setSelectMode] = useState(false);
  const [editingPath, setEditingPath] = useState<string | null>(null);
  const [sort, setSort] = useState<{ key: 'name' | 'modified' | 'size'; asc: boolean }>({
    key: 'name',
    asc: true,
  });
  const listRef = useRef<HTMLDivElement>(null);
  const pointerType = useRef<string>('mouse');
  const longPressed = useRef(false);
  const active = useActiveDrop();

  const listing = useListing(tabId, side, source);
  const path = listing.data?.path ?? source.path ?? '';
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
          ? a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' })
          : sort.key === 'size'
            ? (a.size ?? 0) - (b.size ?? 0)
            : (a.modified ?? 0) - (b.modified ?? 0);
      return sort.asc ? v : -v;
    });
  }, [listing.data, showHidden, filter, sort]);
  const order = useMemo(() => entries.map((e) => e.path), [entries]);
  // Copies from or to this pane show their progress on the entry's icon.
  const transfers = useTransfers();
  const transferOf = (e: FileEntry) =>
    transfers.length > 0 ? transferAt(transfers, source, e.path) : undefined;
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
    setPane(tabId, side, { ...source, path: p });
  };
  const refresh = () => refreshListings();
  const selectedEntries = entries.filter((e) => sel.selected.has(e.path));
  const targetsFor = (e: FileEntry) => (sel.selected.has(e.path) ? selectedEntries : [e]);
  const host = source.kind === 'remote' ? hosts.find((h) => h.id === source.hostId) : null;
  const otherHost = other?.kind === 'remote' ? hosts.find((h) => h.id === other.hostId) : null;

  const transferLabel =
    source.kind === 'local' && other?.kind === 'remote'
      ? t('sftp.uploadTo', { name: otherHost?.label ?? t('sftp.remote') })
      : source.kind === 'remote' && other?.kind === 'local'
        ? t('sftp.downloadToDevice')
        : t('sftp.copyToTarget');

  const transfer = (items: FileEntry[]) => {
    if (!other || !otherDir) {
      toast.error(t('sftp.noTarget'));
      return;
    }
    void copyInto(
      source,
      items.map((e) => e.path),
      other,
      otherDir,
    );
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
  const openInTermwire = (e: FileEntry) =>
    openInEditor({ source: toFsSource(source), path: e.path });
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
        ? [{ label: t('sftp.open'), onSelect: () => navigate(one.path) }]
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
      ...(one?.kind === 'dir'
        ? [
            {
              label: t('files.openFolderInEditor'),
              icon: <Code2 />,
              onSelect: () => void openFolder(toFsSource(source), one.path),
            },
          ]
        : []),
      ...(other
        ? [
            {
              label: count > 1 ? `${transferLabel} (${String(count)})` : transferLabel,
              icon: <Copy />,
              onSelect: () => transfer(targets),
            },
          ]
        : []),
      ...(source.kind === 'remote'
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
      const to = target ? paneOf(target.tabId, target.side) : null;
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

  const focusRow = (key: string | null) => {
    if (key === null) return;
    const i = order.indexOf(key);
    const el = listRef.current?.querySelector<HTMLElement>(`[data-index="${String(i)}"]`);
    el?.focus();
    el?.scrollIntoView({ block: 'nearest' });
  };

  const onListKeyDown = (ev: KeyboardEvent) => {
    const mod = ev.ctrlKey || ev.metaKey;
    const move = KEY_MOVES[ev.key];
    if (move && !ev.altKey) {
      ev.preventDefault();
      const page = Math.max(1, Math.floor((listRef.current?.clientHeight ?? 400) / 44));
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

  const isDrop = (p: string) =>
    active?.tabId === tabId && active.side === side && samePath(active.path, p);
  const sortBtn = (key: typeof sort.key, label: string, cls: string) => (
    <button
      type="button"
      className={cn('hover:text-text text-left', cls)}
      onClick={() => setSort((s) => ({ key, asc: s.key === key ? !s.asc : true }))}
    >
      {label}
      {sort.key === key ? (sort.asc ? ' ↑' : ' ↓') : ''}
    </button>
  );
  const choose = (place: PaneSource) => setPane(tabId, side, place);
  const tabStop = sel.focus !== null && order.includes(sel.focus) ? sel.focus : order[0];

  return (
    <section
      aria-label={host?.label ?? t('sftp.local')}
      className={cn(
        'flex h-full min-h-0 min-w-0 flex-col transition-shadow',
        isDrop(path) && 'shadow-[inset_0_0_0_2px_var(--accent)]',
        hidden && 'hidden',
      )}
      data-drop-side={side}
      data-drop-path={path || undefined}
      onDragStart={(e) => e.preventDefault()}
    >
      <header className="flex items-center gap-2 px-3 pt-3">
        <DropdownMenu
          align="start"
          trigger={
            <button
              type="button"
              aria-label={t('sftp.chooseHost')}
              title={t('sftp.chooseHost')}
              className="hover:bg-text/[0.06] data-[state=open]:bg-text/[0.08] -ml-1 flex min-w-0 items-center gap-2 rounded-lg py-0.5 pr-1.5 pl-1 text-left"
            >
              {host ? (
                <OsIcon os={host.os} size="sm" />
              ) : (
                <span className="bg-accent-soft text-accent-text flex size-7 shrink-0 items-center justify-center rounded-lg">
                  <HardDrive className="size-3.5" />
                </span>
              )}
              <span className="min-w-0 truncate text-[13px] font-semibold">
                {host?.label ?? t('sftp.local')}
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
        <div className="min-w-0 flex-1" />
        <div className="relative">
          <Search className="text-subtle absolute top-1/2 left-2 size-3.5 -translate-y-1/2" />
          <Input
            aria-label={t('sftp.filter')}
            placeholder={t('sftp.filter')}
            className="h-8 w-24 pl-7 text-[13px] sm:w-32"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
          />
        </div>
        <DropdownMenu
          trigger={
            <Button size="sm" variant="ghost">
              {t('sftp.actions')}
            </Button>
          }
          items={[
            {
              label: showHidden ? t('sftp.hideHidden') : t('sftp.showHidden'),
              icon: showHidden ? <EyeOff /> : <Eye />,
              onSelect: () => setShowHidden(!showHidden),
            },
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
            { label: t('sftp.refresh'), icon: <RefreshCw />, onSelect: () => void refresh() },
          ]}
        />
        {other ? (
          <Button
            size="icon-sm"
            variant="ghost"
            aria-label={t('explorerTab.closePane')}
            title={t('explorerTab.closePane')}
            onClick={() => closeSplit(tabId, side)}
          >
            <X className="size-4" />
          </Button>
        ) : (
          <Button
            size="icon-sm"
            variant="ghost"
            aria-label={t('explorerTab.split')}
            title={t('explorerTab.splitHint')}
            onClick={() => splitTab(tabId)}
          >
            <Columns2 className="size-4" />
          </Button>
        )}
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
            setPane(tabId, side, { ...source, path: prev });
          }}
        >
          <ArrowLeft className="size-4" />
        </Button>
        <Button
          size="icon-sm"
          variant="ghost"
          aria-label={t('sftp.forward')}
          disabled={forward.length === 0}
          onClick={() => {
            const next = forward[0];
            if (next === undefined) return;
            setForward((f) => f.slice(1));
            setHistory((h) => [...h, path]);
            setSel(EMPTY_SELECTION);
            setPane(tabId, side, { ...source, path: next });
          }}
        >
          <ArrowRight className="size-4" />
        </Button>
        {editingPath !== null ? (
          <Input
            autoFocus
            aria-label={t('sftp.path')}
            className="h-8 flex-1 font-mono text-[12px]"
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
          <nav
            aria-label={t('sftp.path')}
            className="flex min-w-0 flex-1 cursor-text [scrollbar-width:none] items-center overflow-x-auto text-[13px]"
            onDoubleClick={() => setEditingPath(path)}
          >
            {breadcrumbs(path).map((c, i, arr) => (
              <span key={c.path} className="flex shrink-0 items-center">
                {i > 0 && c.name !== '/' ? <ChevronRight className="text-subtle size-3.5" /> : null}
                <button
                  type="button"
                  data-drop-path={c.path}
                  className={cn(
                    'hover:bg-surface-3 rounded px-1.5 py-0.5',
                    i === arr.length - 1 ? 'text-text font-medium' : 'text-muted',
                    isDrop(c.path) && 'bg-accent-soft text-accent-text ring-accent ring-1',
                  )}
                  onClick={() => (i === arr.length - 1 ? void refresh() : navigate(c.path))}
                >
                  {c.name}
                </button>
              </span>
            ))}
          </nav>
        )}
      </div>
      <div className="text-subtle grid grid-cols-[1fr_110px_70px] gap-2 border-y border-[var(--border)] px-4 py-1.5 text-[11px] font-medium tracking-wide uppercase sm:grid-cols-[1fr_150px_80px]">
        {sortBtn('name', t('sftp.name'), '')}
        {sortBtn('modified', t('sftp.modified'), '')}
        {sortBtn('size', t('sftp.size'), 'text-right')}
      </div>
      <div
        ref={listRef}
        className="min-h-0 flex-1 overflow-y-auto px-1.5 py-1 select-none"
        role="listbox"
        tabIndex={-1}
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
        {entries.map((e, i) => {
          const isSel = sel.selected.has(e.path);
          const moving = transferOf(e);
          return (
            <ContextMenu key={e.path} items={menuFor(targetsFor(e))}>
              {/* Keyboard input is handled by the listbox (roving focus). */}
              {/* eslint-disable-next-line jsx-a11y/click-events-have-key-events */}
              <div
                role="option"
                aria-selected={isSel}
                data-index={i}
                data-drop-path={e.kind === 'dir' ? e.path : undefined}
                tabIndex={e.path === tabStop ? 0 : -1}
                draggable={false}
                onPointerDown={(ev) => onRowPointerDown(ev, e)}
                onContextMenu={() => setSel((s) => ensureSelected(s, e.path))}
                onClick={(ev) => onRowClick(ev, e)}
                onDoubleClick={() => {
                  if (!selecting) openEntry(e);
                }}
                onFocus={() => setSel((s) => (s.focus === e.path ? s : { ...s, focus: e.path }))}
                className={cn(
                  'grid cursor-default grid-cols-[1fr_110px_70px] items-center gap-2 rounded-lg px-2.5 py-1.5 outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] sm:grid-cols-[1fr_150px_80px]',
                  isSel ? 'bg-accent-soft' : 'hover:bg-surface-2',
                  e.hidden && 'opacity-60',
                  isDrop(e.path) && 'ring-accent bg-accent-soft ring-2',
                )}
              >
                <div className="flex min-w-0 items-center gap-2.5">
                  {moving ? (
                    <TransferIcon transfer={moving}>{entryIcon(e)}</TransferIcon>
                  ) : (
                    entryIcon(e)
                  )}
                  <div className="min-w-0">
                    <div className="truncate text-[13px]">{e.name}</div>
                    <div className="text-subtle font-mono text-[10.5px]">{e.permissions}</div>
                  </div>
                </div>
                <div className="text-subtle truncate text-xs">
                  {e.modified
                    ? new Date(e.modified).toLocaleString(undefined, {
                        dateStyle: 'short',
                        timeStyle: 'short',
                      })
                    : '—'}
                </div>
                <div className="text-subtle text-right text-xs">
                  {e.kind === 'dir' ? '—' : formatSize(e.size)}
                </div>
              </div>
            </ContextMenu>
          );
        })}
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
            {other ? (
              <Button
                size="icon-sm"
                variant="ghost"
                aria-label={transferLabel}
                title={transferLabel}
                onClick={() => transfer(selectedEntries)}
              >
                <Copy className="size-3.5" />
              </Button>
            ) : null}
            <Button
              size="icon-sm"
              variant="ghost"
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
          <span>{t('sftp.itemCount', { count: entries.length })}</span>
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
        className="bg-surface-3 border-border-strong pointer-events-none fixed z-[60] flex max-w-72 items-center gap-2 rounded-xl border px-3 py-1.5 text-[12.5px] shadow-[var(--shadow)]"
        style={{ left: drag.x + 14, top: drag.y + 12 }}
      >
        {drag.items.length > 1 ? (
          <Files className="text-accent size-4 shrink-0" />
        ) : first?.kind === 'dir' ? (
          <Folder className="text-info size-4 shrink-0" />
        ) : (
          <File className="text-muted size-4 shrink-0" />
        )}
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

/** A file explorer tab: one pane, or two side by side once split. */
export function ExplorerView({ tab }: { tab: ExplorerTab }) {
  const { t } = useTranslation();
  const bp = useBreakpoint();
  const hosts = useHosts();
  const phone = bp === 'phone';
  const [phonePane, setPhonePane] = useState<Side>('left');
  const left = useListing(tab.id, 'left', tab.left);
  const right = useListing(tab.id, 'right', tab.right);
  const leftDir = left.data?.path ?? tab.left.path;
  const rightDir = tab.right ? (right.data?.path ?? tab.right.path) : null;

  // The title follows the place and folder of the (left) pane until the tab is renamed.
  const known = tab.left.kind === 'local' || hosts.data !== undefined;
  const title = known ? explorerTitle(placeName(tab.left, hosts.data), leftDir) : null;
  useEffect(() => {
    if (title && !tab.customTitle && title !== tab.title) {
      useApp.getState().updateTab(tab.id, { title });
    }
  }, [title, tab.id, tab.title, tab.customTitle]);

  const shown: Side = tab.right ? phonePane : 'left';
  return (
    <div data-explorer-tab={tab.id} className="flex h-full min-h-0 flex-col">
      {phone && tab.right ? (
        <div role="tablist" aria-label={t('explorerTab.panes')} className="flex gap-1 px-3 pt-3">
          {(['left', 'right'] as const).map((s) => {
            const source = s === 'left' ? tab.left : tab.right;
            return source ? (
              <Button
                key={s}
                role="tab"
                aria-selected={shown === s}
                size="sm"
                variant={shown === s ? 'primary' : 'ghost'}
                className="max-w-[50%] min-w-0"
                onClick={() => setPhonePane(s)}
              >
                <span className="truncate">{placeName(source, hosts.data)}</span>
              </Button>
            ) : null;
          })}
        </div>
      ) : null}
      <div
        className={cn(
          'grid min-h-0 flex-1',
          tab.right && !phone ? 'divide-border grid-cols-2 divide-x' : 'grid-cols-1',
        )}
      >
        <Pane
          key={`left:${placeKey(tab.left)}`}
          tabId={tab.id}
          side="left"
          source={tab.left}
          other={tab.right}
          otherDir={rightDir}
          hidden={phone && shown !== 'left'}
        />
        {tab.right ? (
          <Pane
            key={`right:${placeKey(tab.right)}`}
            tabId={tab.id}
            side="right"
            source={tab.right}
            other={tab.left}
            otherDir={leftDir}
            hidden={phone && shown !== 'right'}
          />
        ) : null}
      </div>
    </div>
  );
}
