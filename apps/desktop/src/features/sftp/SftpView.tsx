// SPDX-License-Identifier: GPL-3.0-or-later
/** Dual-pane SFTP file manager (local ↔ remote and remote ↔ remote). */
import { useQuery } from '@tanstack/react-query';
import {
  ArrowLeft,
  ArrowRight,
  ChevronRight,
  Code2,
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
import { Select } from '@/components/ui/controls';
import { Input } from '@/components/ui/input';
import { EmptyState } from '@/components/ui/misc';
import { ContextMenu, DropdownMenu, type MenuItemDef } from '@/components/ui/overlay';
import { cn } from '@/lib/cn';
import { EMPTY } from '@/lib/empty';
import { commands, errorMessage, type FileEntry } from '@/lib/ipc';
import { useBreakpoint, usePlatform } from '@/lib/platform';
import { useHosts } from '@/lib/queries';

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
  type Side,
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
import { useSftpStore, type PaneSource } from './store';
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

function sourceKey(s: PaneSource): string {
  return s.kind === 'local' ? 'local' : s.hostId;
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
function useActiveDrop(): { side: Side; path: string; op: DropOp } | null {
  const key = useDnd((s) => {
    const a = activeDrop(s);
    return a ? `${a.side}\n${a.op}\n${a.path}` : null;
  });
  return useMemo(() => {
    if (!key) return null;
    const [side, op, ...rest] = key.split('\n');
    return { side: side as Side, op: op as DropOp, path: rest.join('\n') };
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

function Pane({ side, other }: { side: Side; other: PaneSource | null }) {
  const { t } = useTranslation();
  const hosts = useHosts().data ?? EMPTY;
  const platform = usePlatform();
  const source = useSftpStore((s) => (side === 'left' ? s.left : s.right));
  const otherShown = useSftpStore((s) => s.shown[side === 'left' ? 'right' : 'left']);
  const setPane = useSftpStore((s) => s.setPane);
  const setShown = useSftpStore((s) => s.setShown);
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

  const listing = useQuery({
    queryKey: ['sftp', side, source ? sourceKey(source) : 'none', source?.path ?? null],
    queryFn: () =>
      source ? commands.fsList(toFsSource(source), source.path) : Promise.resolve(null),
    enabled: Boolean(source),
    retry: false,
  });
  const path = listing.data?.path ?? source?.path ?? '';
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
    source && transfers.length > 0 ? transferAt(transfers, source, e.path) : undefined;
  const incoming = useMemo(
    () =>
      source && path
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
  const shownPath = listing.data?.path ?? null;
  useEffect(() => setShown(side, shownPath), [side, shownPath, setShown]);

  if (!source) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3 p-6">
        <EmptyState
          icon={<HardDrive />}
          title={t('sftp.chooseHost')}
          description={t(platform.mobile ? 'sftp.chooseHostHintTouch' : 'sftp.chooseHostHint')}
        />
        <Select
          aria-label={t('sftp.chooseHost')}
          className="w-64"
          value=""
          onChange={(e) =>
            setPane(
              side,
              e.target.value === 'local'
                ? { kind: 'local', path: null }
                : { kind: 'remote', hostId: e.target.value, path: null },
            )
          }
        >
          <option value="">{t('sftp.select')}</option>
          <option value="local">{t('sftp.local')}</option>
          {hosts.map((h) => (
            <option key={h.id} value={h.id}>
              {h.label}
            </option>
          ))}
        </Select>
      </div>
    );
  }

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
    setPane(side, { ...source, path: p });
  };
  const refresh = () => refreshListings();
  const selectedEntries = entries.filter((e) => sel.selected.has(e.path));
  const targetsFor = (e: FileEntry) => (sel.selected.has(e.path) ? selectedEntries : [e]);
  const host = source.kind === 'remote' ? hosts.find((h) => h.id === source.hostId) : null;
  const otherHost = other?.kind === 'remote' ? hosts.find((h) => h.id === other.hostId) : null;
  const otherDir = otherShown ?? other?.path ?? null;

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
      {
        label: count > 1 ? `${transferLabel} (${String(count)})` : transferLabel,
        icon: <Copy />,
        disabled: !other,
        onSelect: () => transfer(targets),
      },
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
    const from = { side, fsKey: fsKey(source), paths: items.map((x) => x.path) };
    const update = (x: number, y: number) => {
      const target = dropTargetAt(x, y);
      const pane = target ? useSftpStore.getState()[target.side] : null;
      const op = target && pane ? validateDrop(from, target.side, fsKey(pane), target.path) : null;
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
          drag: { source, side, items, x: m.clientX, y: m.clientY, target: null, op: null },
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

  const isDrop = (p: string) => active?.side === side && samePath(active.path, p);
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
  // Closing goes back to this device on the left and to the host picker on the right; the
  // left pane showing this device has nothing to close.
  const closable = side === 'right' || source.kind === 'remote';
  const close = () => setPane(side, side === 'left' ? { kind: 'local', path: null } : null);
  const tabStop = sel.focus !== null && order.includes(sel.focus) ? sel.focus : order[0];

  return (
    <section
      aria-label={host?.label ?? t('sftp.local')}
      className={cn(
        'flex h-full min-h-0 flex-col transition-shadow',
        isDrop(path) && 'shadow-[inset_0_0_0_2px_var(--accent)]',
      )}
      data-drop-side={side}
      data-drop-path={path || undefined}
      onDragStart={(e) => e.preventDefault()}
    >
      <header className="flex items-center gap-2 px-3 pt-3">
        {host ? (
          <OsIcon os={host.os} size="sm" />
        ) : (
          <div className="bg-accent-soft text-accent-text flex size-7 items-center justify-center rounded-lg">
            <HardDrive className="size-3.5" />
          </div>
        )}
        <span className="min-w-0 flex-1 truncate text-[13px] font-semibold">
          {host?.label ?? t('sftp.local')}
        </span>
        <div className="relative">
          <Search className="text-subtle absolute top-1/2 left-2 size-3.5 -translate-y-1/2" />
          <Input
            aria-label={t('sftp.filter')}
            placeholder={t('sftp.filter')}
            className="h-8 w-32 pl-7 text-[13px]"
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
        {closable ? (
          <Button
            size="icon-sm"
            variant="ghost"
            aria-label={t('sftp.changeSource')}
            title={t('sftp.changeSource')}
            onClick={close}
          >
            <X className="size-4" />
          </Button>
        ) : null}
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
            setPane(side, { ...source, path: prev });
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
            setPane(side, { ...source, path: next });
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
            <Button
              size="icon-sm"
              variant="ghost"
              aria-label={transferLabel}
              title={transferLabel}
              disabled={!other}
              onClick={() => transfer(selectedEntries)}
            >
              <Copy className="size-3.5" />
            </Button>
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

export function SftpView() {
  const bp = useBreakpoint();
  const platform = usePlatform();
  const left = useSftpStore((s) => s.left);
  const right = useSftpStore((s) => s.right);
  const [mobilePane, setMobilePane] = useState<Side>('right');
  const { t } = useTranslation();
  // Files dragged in from Explorer, Finder or a file manager (desktop only).
  useEffect(() => (platform.mobile ? undefined : listenOsDrops()), [platform.mobile]);
  if (bp === 'phone') {
    return (
      <div className="flex h-full min-h-0 flex-col">
        <div className="flex gap-1 px-3 pt-3">
          {(['left', 'right'] as const).map((s) => (
            <Button
              key={s}
              size="sm"
              variant={mobilePane === s ? 'primary' : 'ghost'}
              onClick={() => setMobilePane(s)}
            >
              {s === 'left' ? t('sftp.local') : t('sftp.remote')}
            </Button>
          ))}
        </div>
        <div className="min-h-0 flex-1">
          <Pane key={mobilePane} side={mobilePane} other={mobilePane === 'left' ? right : left} />
        </div>
        <TransferWatcher />
        <SftpDialogs />
      </div>
    );
  }
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="divide-border grid min-h-0 flex-1 grid-cols-2 divide-x">
        <Pane side="left" other={right} />
        <Pane side="right" other={left} />
      </div>
      <TransferWatcher />
      <DragPreview />
      <SftpDialogs />
    </div>
  );
}
