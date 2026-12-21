// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * A split tab: terminals, file explorers and editors in a pane tree, edge to edge with hairline
 * dividers. Each pane has a header (drag it to move the pane; buttons and a menu to
 * split, maximize, move to a new tab or close), the focused pane has a small accent triangle in
 * its corner, and broadcast sends keystrokes to all terminal panes. Phones show one pane at a
 * time with a switcher.
 */
import {
  Columns2,
  Equal,
  FileCode,
  FolderOpen,
  Radio,
  Rows2,
  SquareTerminal,
  X,
} from 'lucide-react';
import {
  Fragment,
  memo,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type PointerEvent,
} from 'react';
import { useTranslation } from 'react-i18next';
import { useShallow } from 'zustand/react/shallow';

import { Tooltip } from '@/components/ui/controls';
import { ContextMenu, type MenuItemDef } from '@/components/ui/overlay';
import { ScrollStrip } from '@/components/ui/ScrollStrip';
import { useAppearance } from '@/features/appearance/store';
import { cn } from '@/lib/cn';
import { beginLayoutDrag } from '@/lib/layoutDrag';
import { useBreakpoint } from '@/lib/platform';
import {
  isPaneTab,
  useApp,
  type ExplorerTab,
  type PaneTab,
  type TerminalTab,
  type WorkspaceTab,
} from '@/stores/app';

import { EditorPane, useEditorPaneLook } from '../editor/EditorPane';
import type { ShortcutId } from '../palette/shortcuts';
import { ExplorerPane } from '../sftp/ExplorerView';
import { shortenHome } from '../terminal/ContextBar';
import { terminalCwd, useTerminalCwd } from '../terminal/cwdStore';
import { useStatusShown } from '../terminal/NeedsYou';
import { mostUrgent, recordsOf, useProgramStatus } from '../terminal/programStatus';
import { PaneJobsMark } from '../terminal/JobsMark';
import { StatusIndicator } from '../terminal/StatusIndicator';
import { useTabTooltip } from '../terminal/tabTitle';
import { MIN_PANE, requestClose, splitPane } from '../terminal/tabActions';
import { OverTerminals, TerminalSlot } from '../terminal/TerminalLayer';
import { terminalPane, usePaneLook, type PaneLook } from '../terminal/terminalTheme';
import { canBroadcast, setBroadcast, terminalPanes } from './broadcast';
import { PaneActions, refocus, splitItems, useHint, useShortcutLabel } from './PaneActions';
import { startDrag } from './paneDrag';
import { focusPaneElement } from './paneFocus';
import { equalize, moveDivider, setSizes, type PaneNode } from './paneTree';

const dot: Record<TerminalTab['status'], string> = {
  connecting: 'bg-warning',
  connected: 'bg-success',
  disconnected: 'bg-subtle',
  error: 'bg-danger',
};

/** The actions on a terminal or file explorer pane, for its menu and its context menu. */
function paneMenu(
  t: (k: string) => string,
  ws: WorkspaceTab,
  pane: TerminalTab | ExplorerTab,
  shortcut: (id: ShortcutId) => string | undefined,
): MenuItemDef[] {
  const s = useApp.getState;
  const then = (fn: () => void) => () => {
    fn();
    refocus(ws.id);
  };
  return [
    {
      label: t('shortcuts.splitRight'),
      icon: <Columns2 />,
      shortcut: shortcut('splitRight'),
      onSelect: then(() => splitPane(pane.id, 'right')),
    },
    {
      label: t('shortcuts.splitDown'),
      icon: <Rows2 />,
      shortcut: shortcut('splitDown'),
      onSelect: then(() => splitPane(pane.id, 'bottom')),
    },
    // The other kind of pane: a file explorer beside a terminal, a terminal beside one.
    ...(pane.kind === 'terminal'
      ? [
          {
            label: t('panes.splitRightExplorer'),
            icon: <FolderOpen />,
            onSelect: then(() => splitPane(pane.id, 'right', 'explorer')),
          },
          {
            label: t('panes.splitDownExplorer'),
            icon: <FolderOpen />,
            onSelect: then(() => splitPane(pane.id, 'bottom', 'explorer')),
          },
        ]
      : [
          {
            label: t('panes.splitRightTerminal'),
            icon: <SquareTerminal />,
            onSelect: then(() => splitPane(pane.id, 'right', 'terminal')),
          },
          {
            label: t('panes.splitDownTerminal'),
            icon: <SquareTerminal />,
            onSelect: then(() => splitPane(pane.id, 'bottom', 'terminal')),
          },
        ]),
    { separator: true },
    ...splitItems(t, ws, pane.id, shortcut),
    {
      label: t('panes.equalize'),
      icon: <Equal />,
      onSelect: then(() => s().setLayout(ws.id, equalize(ws.layout))),
    },
    ...(pane.kind === 'terminal' && canBroadcast(ws, s().tabs)
      ? [
          { separator: true as const },
          {
            label: ws.broadcast ? t('broadcast.stop') : t('broadcast.start'),
            icon: <Radio />,
            shortcut: shortcut('broadcast'),
            danger: ws.broadcast,
            onSelect: then(() => setBroadcast(ws.id)),
          },
        ]
      : []),
    { separator: true },
    {
      label: t('panes.close'),
      icon: <X />,
      shortcut: shortcut('closeTab'),
      onSelect: () => requestClose(ws.id, pane.id),
    },
  ];
}

/**
 * A pane header: the pane's kind, title and working directory on the left, its actions at the
 * right; the header moves the pane when dragged and maximizes it when double-clicked.
 */
function PaneHeader({
  ws,
  pane,
  look,
}: {
  ws: WorkspaceTab;
  pane: TerminalTab | ExplorerTab;
  /** The colours of the terminal's own scheme where it paints the pane, or a clear pane. */
  look: PaneLook | null;
}) {
  const { t } = useTranslation();
  const shortcut = useShortcutLabel();
  const toggleZoom = useApp((s) => s.toggleZoom);
  const items = paneMenu(t, ws, pane, shortcut);
  const tooltip = useTabTooltip(pane);
  const reported = useTerminalCwd((s) => s.byTab[pane.id]);
  const cwd = pane.kind === 'terminal' ? terminalCwd(pane, reported) : null;
  const where = cwd ? shortenHome(cwd) : null;
  const Icon = pane.kind === 'terminal' ? SquareTerminal : FolderOpen;
  return (
    <ContextMenu items={items}>
      <div
        data-pane-header={pane.id}
        style={look?.kind === 'own' ? (look.vars as CSSProperties) : undefined}
        className={cn(
          'group/header text-muted pane-bar @container flex cursor-grab gap-2 pr-(--pane-inset) pl-2.5 text-[12px] select-none active:cursor-grabbing',
          // Straight on the window's background, like the page titles.
          look?.kind === 'clear' && 'on-backdrop',
        )}
        onPointerDown={(e) =>
          startDrag(e, { kind: 'pane', id: pane.id, wsId: ws.id, title: pane.title })
        }
        onDoubleClick={(e) => {
          if (!(e.target as HTMLElement).closest('button')) toggleZoom(ws.id, pane.id);
        }}
        title={t('panes.dragHint')}
      >
        <span className="flex min-w-0 flex-1 items-center gap-1.5">
          <Icon className="size-3.5 shrink-0" />
          <span className="text-text min-w-0 truncate font-medium" title={tooltip}>
            {pane.title}
          </span>
          {where && where !== pane.title ? (
            <span
              className="text-subtle min-w-0 shrink-[4] truncate @max-[16rem]:hidden"
              title={cwd ?? ''}
            >
              {where}
            </span>
          ) : null}
          {pane.kind === 'terminal' ? (
            <>
              <PaneJobsMark id={pane.id} />
              <PaneStatus id={pane.id} title={pane.title} focused={ws.focused === pane.id} />
            </>
          ) : null}
          {pane.kind === 'terminal' && (pane.unread || pane.status !== 'connected') ? (
            <span
              className={cn(
                'size-1.5 shrink-0 rounded-full',
                pane.unread ? 'bg-info' : dot[pane.status],
              )}
              aria-label={pane.unread ? t('panes.unread') : t(`status.${pane.status}`)}
            />
          ) : null}
          {/* The broadcast badge keeps its room (as an icon alone in a narrow pane). */}
          {ws.broadcast && pane.kind === 'terminal' ? <BroadcastBadge ws={ws} /> : null}
        </span>
        <PaneActions
          ws={ws}
          pane={pane}
          items={items}
          closeLabel={t('tabs.closePane', { title: pane.title })}
        />
      </div>
    </ContextMenu>
  );
}

/** Says a terminal pane is broadcasting; a click stops it. */
function BroadcastBadge({ ws }: { ws: WorkspaceTab }) {
  const { t } = useTranslation();
  const hint = useHint();
  const count = useApp((s) => terminalPanes(ws, s.tabs).length);
  return (
    <Tooltip content={hint(t('broadcast.stopHint', { count }), 'broadcast')}>
      <button
        type="button"
        aria-label={t('broadcast.stop')}
        data-broadcast-badge
        onClick={() => {
          setBroadcast(ws.id, false);
          refocus(ws.id);
        }}
        className="bg-danger/15 text-danger hover:bg-danger/25 flex h-5 min-w-0 shrink-0 items-center gap-1 rounded-[5px] px-1.5 text-[11px] font-semibold transition-colors"
      >
        <Radio className="size-3 shrink-0" />
        <span className="hidden truncate @[20rem]:inline">{t('broadcast.badge')}</span>
      </button>
    </Tooltip>
  );
}

/**
 * One pane of a split. It renders again only when its own tab or the split changes, not when
 * another pane's title, status or activity does.
 */
const Pane = memo(function Pane({
  ws,
  pane,
  active,
  header,
}: {
  ws: WorkspaceTab;
  pane: PaneTab;
  active: boolean;
  header: boolean;
}) {
  const focusPane = useApp((s) => s.focusPane);
  const phone = useBreakpoint() === 'phone';
  const dim = useAppearance((s) => s.prefs.dimInactivePanes);
  const focused = ws.focused === pane.id;
  const zoomed = ws.zoomed === pane.id;
  const shown = !ws.zoomed || zoomed;
  const many = ws.panes.length > 1 && !ws.zoomed;
  // A terminal in a colour scheme of its own (a host's or its group's) paints the whole pane;
  // one whose text is drawn on a transparent backdrop leaves it clear.
  const look = usePaneLook(pane.kind === 'terminal' ? pane : null);
  // An editor whose code is drawn on a transparent backdrop leaves it clear too.
  const editorLook = useEditorPaneLook(pane.kind === 'editor');
  const surface = terminalPane(look ?? editorLook);
  // The pane's element, which its marks are drawn over (see OverTerminals).
  const [el, setEl] = useState<HTMLDivElement | null>(null);
  const dimmed = dim && many && !focused;
  const broadcasting = ws.broadcast && pane.kind === 'terminal';
  const marked = focused && many;
  return (
    <div
      ref={setEl}
      data-drop-tab={ws.id}
      style={surface.style}
      data-drop-pane={pane.id}
      data-focused={focused || undefined}
      className={cn(
        'flex min-h-0 min-w-0 flex-col',
        // Each pane is a pane of the window's frame (phones show one, edge to edge).
        surface.className,
        phone && 'rounded-none',
        // A maximized pane shows over its hidden split, but only while its tab is shown: a
        // `visible` pane would show through any other tab (Home, Settings) too.
        zoomed ? cn('absolute inset-0 z-[1]', active && 'visible') : 'relative h-full w-full',
      )}
      onPointerDown={(e) => {
        // A click on the header focuses the pane; its buttons and menu keep their own focus
        // (a file explorer's and an editor's own buttons focus their pane, see
        // focusPaneElement).
        const hit = e.target as HTMLElement;
        if (hit.closest('button') && !hit.closest('[data-explorer-pane], [data-editor-pane]')) {
          return;
        }
        focusPane(ws.id, pane.id);
        if (e.button === 0) requestAnimationFrame(() => focusPaneElement(pane.id));
      }}
    >
      {pane.kind === 'editor' ? (
        <EditorPane tab={pane} ws={ws} active={active && shown} />
      ) : (
        <>
          {header ? <PaneHeader ws={ws} pane={pane} look={look} /> : null}
          {pane.kind === 'terminal' ? (
            <TerminalSlot id={pane.id} visible={active && shown} className="min-h-0 flex-1" />
          ) : (
            <div className="flex min-h-0 flex-1">
              <ExplorerPane pane={pane} header={header} active={active && shown} />
            </div>
          )}
        </>
      )}
      {/*
       * Drawn over the pane's terminal too: unfocused panes dimmed (a setting), the broadcast
       * ring, and an accent edge around the pane that has the keyboard.
       */}
      {dimmed || broadcasting || marked ? (
        <OverTerminals target={el} visible={active && shown}>
          {dimmed ? (
            <div
              aria-hidden
              className="absolute inset-0 rounded-[inherit] bg-[var(--bg)] opacity-40"
            />
          ) : null}
          {broadcasting ? (
            <div
              aria-hidden
              data-broadcast-ring
              className={cn(
                'ring-danger absolute inset-0 rounded-[inherit] ring-inset',
                focused ? 'ring-2' : 'ring-1',
              )}
            />
          ) : null}
          {marked ? (
            <div
              aria-hidden
              data-focus-mark
              className="ring-accent/45 absolute inset-0 rounded-[inherit] ring-1 ring-inset"
            />
          ) : null}
        </OverTerminals>
      ) : null}
    </div>
  );
});

/** Where divider `index` of a split is, in percent of the split (its `aria-valuenow`). */
function dividerValue(sizes: readonly number[], index: number): number {
  return Math.round(sizes.slice(0, index + 1).reduce((a, b) => a + b, 0) * 100);
}

function Divider({
  ws,
  path,
  index,
  direction,
  sizes,
}: {
  ws: WorkspaceTab;
  path: number[];
  index: number;
  direction: 'row' | 'column';
  sizes: number[];
}) {
  const { t } = useTranslation();
  const ref = useRef<HTMLDivElement>(null);
  const row = direction === 'row';
  const apply = (next: number[]) => {
    const s = useApp.getState();
    const cur = s.tabs.find((x) => x.id === ws.id);
    if (cur?.kind === 'workspace') s.setLayout(ws.id, setSizes(cur.layout, path, next));
  };
  /** The split's size along its direction, and the smallest share a pane may have. */
  const measure = () => {
    const box = ref.current?.parentElement?.getBoundingClientRect();
    const total = (row ? box?.width : box?.height) ?? 0;
    const min = total > 0 ? (row ? MIN_PANE.width : MIN_PANE.height) / total : 0.05;
    return { total, min: Math.min(min, 0.45) };
  };
  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    const el = e.currentTarget;
    el.setPointerCapture(e.pointerId);
    const start = row ? e.clientX : e.clientY;
    const startSizes = [...sizes];
    const { total, min } = measure();
    // While dragging, only the split's own boxes change (their flex-grow, on the DOM): a new
    // layout in the store re-renders the whole window, so it is stored once, on release.
    const boxes = [...(el.parentElement?.children ?? [])].filter(
      (c): c is HTMLElement => c instanceof HTMLElement && c.dataset.splitChild !== undefined,
    );
    let next: number[] | null = null;
    const show = (s: readonly number[]) => {
      boxes.forEach((b, i) => {
        b.style.flexGrow = String(s[i] ?? 1);
      });
      el.setAttribute('aria-valuenow', String(dividerValue(s, index)));
    };
    // Terminals fit their new size (and editors lay out) once, when the drag ends.
    const endDrag = beginLayoutDrag(row ? 'x' : 'y');
    el.dataset.active = 'true';
    const move = (ev: globalThis.PointerEvent) => {
      if (total <= 0 || boxes.length !== startSizes.length) return;
      const delta = ((row ? ev.clientX : ev.clientY) - start) / total;
      next = moveDivider(startSizes, index, delta, min);
      show(next);
    };
    // On the window: the drag also ends if the split closes under the pointer.
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
      delete el.dataset.active;
      // (Nothing to store if the split is gone.)
      if (el.isConnected) {
        if (next?.some((s, i) => s !== startSizes[i])) apply(next);
        else show(startSizes);
      }
      endDrag();
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
  };
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const back = row ? 'ArrowLeft' : 'ArrowUp';
    const fwd = row ? 'ArrowRight' : 'ArrowDown';
    if (e.key !== back && e.key !== fwd) return;
    e.preventDefault();
    e.stopPropagation();
    apply(moveDivider(sizes, index, e.key === fwd ? 0.05 : -0.05, measure().min));
  };
  const equal = () => {
    const n = sizes.length;
    apply(sizes.map(() => 1 / n));
  };
  const value = dividerValue(sizes, index);
  // A focusable separator with a value is the WAI-ARIA "window splitter" pattern, which the
  // jsx-a11y rules do not know as interactive.
  /* eslint-disable jsx-a11y/no-noninteractive-element-interactions, jsx-a11y/no-noninteractive-tabindex */
  return (
    <div
      ref={ref}
      role="separator"
      tabIndex={0}
      aria-orientation={row ? 'vertical' : 'horizontal'}
      aria-label={t('panes.divider')}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={value}
      title={t('panes.dividerHint')}
      onPointerDown={onPointerDown}
      onDoubleClick={equal}
      onKeyDown={onKeyDown}
      // Above the terminals; where dividers meet, the outer one wins.
      style={{ zIndex: 20 - path.length }}
      className={cn(
        // The gap between two panes of the frame.
        'group relative shrink-0 outline-none',
        row ? 'w-[var(--frame-gap)] cursor-col-resize' : 'h-[var(--frame-gap)] cursor-row-resize',
      )}
    >
      {/* A wider grab area than the hairline; the line turns accent while hovered or dragged. */}
      <div className={cn('absolute', row ? '-inset-x-1 inset-y-0' : 'inset-x-0 -inset-y-1')} />
      <div
        className={cn(
          'bg-accent pointer-events-none absolute opacity-0 transition-opacity duration-100 group-hover:opacity-100 group-hover:delay-150 group-focus-visible:opacity-100 group-data-[active]:opacity-100 group-data-[active]:delay-0',
          row
            ? 'inset-y-0 left-1/2 w-0.5 -translate-x-1/2'
            : 'inset-x-0 top-1/2 h-0.5 -translate-y-1/2',
        )}
      />
    </div>
  );
  /* eslint-enable jsx-a11y/no-noninteractive-element-interactions, jsx-a11y/no-noninteractive-tabindex */
}

function PaneTree({
  ws,
  node,
  path,
  panes,
  active,
  header,
}: {
  ws: WorkspaceTab;
  node: PaneNode;
  path: number[];
  panes: Map<string, PaneTab>;
  active: boolean;
  header: boolean;
}) {
  if (node.type === 'leaf') {
    const pane = panes.get(node.id);
    return pane ? <Pane ws={ws} pane={pane} active={active} header={header} /> : null;
  }
  return (
    <div
      className={cn(
        'flex h-full min-h-0 w-full min-w-0',
        node.direction === 'column' && 'flex-col',
      )}
    >
      {node.children.map((child, i) => (
        <Fragment key={child.type === 'leaf' ? child.id : `split-${String(i)}`}>
          {i > 0 ? (
            <Divider
              ws={ws}
              path={path}
              index={i - 1}
              direction={node.direction}
              sizes={node.sizes}
            />
          ) : null}
          <div
            data-split-child
            className="flex min-h-0 min-w-0"
            style={{ flexGrow: node.sizes[i] ?? 1, flexShrink: 1, flexBasis: 0 }}
          >
            <PaneTree
              ws={ws}
              node={child}
              path={[...path, i]}
              panes={panes}
              active={active}
              header={header}
            />
          </div>
        </Fragment>
      ))}
    </div>
  );
}

/**
 * The most urgent status a program in terminal pane `id` reported, if shown there: in a pane you
 * are not in always, in the one you are in only while it works or needs you.
 */
function usePaneStatus(id: string, focused: boolean) {
  const shown = useStatusShown();
  const status = useProgramStatus((s) => (shown ? mostUrgent(recordsOf(s.byTab[id])) : null));
  if (!status) return null;
  return !focused || status.state === 'working' || status.state === 'blocked' ? status : null;
}

/** A pane's program status mark (see `usePaneStatus`). */
function PaneStatus({ id, title, focused }: { id: string; title: string; focused: boolean }) {
  const status = usePaneStatus(id, focused);
  return status ? <StatusIndicator record={status} where={title} /> : null;
}

/**
 * Phones: one pane at a time, chosen from a row of tabs; the tab of the pane shown closes it
 * (terminal panes have no header there).
 */
function PaneSwitcher({ ws, panes }: { ws: WorkspaceTab; panes: PaneTab[] }) {
  const { t } = useTranslation();
  const focusPane = useApp((s) => s.focusPane);
  return (
    <ScrollStrip
      role="tablist"
      aria-label={t('panes.label')}
      className="border-border flex shrink-0 gap-1.5 border-b px-2 py-1.5"
    >
      {panes.map((p) => {
        const selected = p.id === ws.focused;
        // Touch: a 44px tall hit area, into the strip's padding.
        const touch =
          "relative pointer-coarse:before:absolute pointer-coarse:before:inset-x-0 pointer-coarse:before:-inset-y-1 pointer-coarse:before:content-['']";
        return (
          <div
            key={p.id}
            className={cn(
              'flex h-7 shrink-0 items-center rounded-[var(--radius-tab)] text-[12px] font-medium pointer-coarse:h-9',
              selected ? 'bg-text/[0.08] text-text' : 'text-muted hover:bg-text/[0.05]',
            )}
          >
            <button
              type="button"
              role="tab"
              aria-selected={selected}
              onClick={() => focusPane(ws.id, p.id)}
              className={cn(
                'flex h-full items-center gap-1.5 pl-2.5',
                touch,
                selected ? 'pr-1' : 'pr-2.5',
              )}
            >
              {p.kind === 'terminal' ? (
                <span
                  className={cn('size-1.5 rounded-full', p.unread ? 'bg-info' : dot[p.status])}
                />
              ) : p.kind === 'editor' ? (
                <FileCode className="size-3.5" />
              ) : (
                <FolderOpen className="size-3.5" />
              )}
              <span className="max-w-40 truncate">{p.title}</span>
              {p.kind === 'terminal' ? (
                <>
                  <PaneJobsMark id={p.id} />
                  <PaneStatus id={p.id} title={p.title} focused={selected} />
                </>
              ) : null}
            </button>
            {selected ? (
              <button
                type="button"
                aria-label={t('tabs.closePane', { title: p.title })}
                onClick={() => requestClose(ws.id, p.id)}
                className={cn(
                  'text-subtle active:bg-text/[0.1] flex h-full w-7 items-center justify-center rounded-[var(--radius-tab)] pointer-coarse:w-9',
                  touch,
                )}
              >
                <X className="size-3.5" />
              </button>
            ) : null}
          </div>
        );
      })}
    </ScrollStrip>
  );
}

export function WorkspaceView({ ws, active }: { ws: WorkspaceTab; active: boolean }) {
  const bp = useBreakpoint();
  // This split's panes alone: other tabs changing (titles, activity) do not render it again.
  const list = useApp(
    useShallow((s) =>
      ws.panes.flatMap((id) => {
        const p = s.tabs.find((x) => x.id === id);
        return isPaneTab(p) ? [p] : [];
      }),
    ),
  );
  const phone = bp === 'phone';
  const panes = useMemo(() => new Map(list.map((p) => [p.id, p])), [list]);
  // Phones show the focused pane on its own.
  const view: WorkspaceTab = phone ? { ...ws, zoomed: ws.focused ?? ws.panes[0] ?? null } : ws;

  // Keyboard focus follows the focused pane (after splitting, moving focus, closing a pane…).
  useEffect(() => {
    if (!active || !ws.focused) return;
    const id = ws.focused;
    requestAnimationFrame(() => {
      // Not away from a menu that just opened (e.g. right-clicking a pane's header).
      if (document.querySelector('[role="menu"]')) return;
      focusPaneElement(id);
    });
  }, [active, ws.focused, ws.zoomed, ws.panes.length]);

  // Broadcast needs two terminals: it ends when fewer are left.
  const broadcastable = useApp((s) => canBroadcast(ws, s.tabs));
  useEffect(() => {
    if (ws.broadcast && !broadcastable) setBroadcast(ws.id, false);
  }, [ws.broadcast, broadcastable, ws.id]);

  return (
    <div className="flex h-full min-h-0 flex-col">
      {phone ? <PaneSwitcher ws={ws} panes={list} /> : null}
      <div className={cn('relative min-h-0 flex-1', view.zoomed && 'invisible')}>
        <PaneTree
          ws={view}
          node={ws.layout}
          path={[]}
          panes={panes}
          active={active}
          header={!phone}
        />
      </div>
    </div>
  );
}
