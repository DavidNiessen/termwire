// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * A split tab: terminals and file explorers in a pane tree with draggable dividers. Each pane
 * has a header (drag it to move the pane, buttons and a menu to split, maximize, move to a new
 * tab or close), the focused pane is outlined, and broadcast sends keystrokes to all terminal
 * panes. Phones show one pane at a time with a switcher.
 */
import {
  Columns2,
  Equal,
  FolderOpen,
  Maximize2,
  Minimize2,
  MoreHorizontal,
  Radio,
  Rows2,
  Save,
  SquareArrowOutUpRight,
  SquareTerminal,
  X,
} from 'lucide-react';
import {
  Fragment,
  useEffect,
  useRef,
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
} from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';

import { Button } from '@/components/ui/button';
import { Tooltip } from '@/components/ui/controls';
import { ContextMenu, DropdownMenu, type MenuItemDef } from '@/components/ui/overlay';
import { cn } from '@/lib/cn';
import { formatShortcut, useBreakpoint, usePlatform } from '@/lib/platform';
import { useSaveWorkspace } from '@/lib/queries';
import { isPaneTab, useApp, type PaneTab, type TerminalTab, type WorkspaceTab } from '@/stores/app';

import { primaryBinding, useKeymap, type ShortcutId } from '../palette/shortcuts';
import { ExplorerPane } from '../sftp/ExplorerView';
import { shownDir } from '../sftp/store';
import { terminalRegistry } from '../terminal/registry';
import { MIN_PANE, moveToNewTab, requestClose, splitPane } from '../terminal/tabActions';
import { TerminalSlot } from '../terminal/TerminalLayer';
import { startDrag } from './paneDrag';
import { focusPaneElement } from './paneFocus';
import { equalize, moveDivider, setSizes, type PaneNode } from './paneTree';
import { templateFor } from './templates';

const dot: Record<TerminalTab['status'], string> = {
  connecting: 'bg-warning',
  connected: 'bg-success',
  disconnected: 'bg-subtle',
  error: 'bg-danger',
};

/** "Split right (Ctrl+Shift+D)" style labels. */
function useHint() {
  const platform = usePlatform();
  const keymap = useKeymap((s) => s.keymap);
  return (label: string, id: ShortcutId) => {
    const k = primaryBinding(keymap, id);
    return k ? `${label} (${formatShortcut(platform, k)})` : label;
  };
}

/**
 * Gives the keyboard back to the focused pane of split `wsId` after a button or menu took it
 * (once a menu has closed and returned focus to its trigger).
 */
function refocus(wsId: string): void {
  setTimeout(() => {
    const ws = useApp.getState().tabs.find((x) => x.id === wsId);
    const id = ws?.kind === 'workspace' ? ws.focused : null;
    if (id) focusPaneElement(id);
  }, 50);
}

/** The actions on a pane, for its menu and its context menu. */
function paneMenu(
  t: (k: string) => string,
  ws: WorkspaceTab,
  pane: PaneTab,
  shortcut: (id: ShortcutId) => string | undefined,
): MenuItemDef[] {
  const s = useApp.getState;
  const zoomed = ws.zoomed === pane.id;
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
    {
      label: zoomed ? t('panes.restore') : t('panes.maximize'),
      icon: zoomed ? <Minimize2 /> : <Maximize2 />,
      shortcut: shortcut('zoomPane'),
      onSelect: then(() => s().toggleZoom(ws.id, pane.id)),
    },
    {
      label: t('panes.equalize'),
      icon: <Equal />,
      onSelect: then(() => s().setLayout(ws.id, equalize(ws.layout))),
    },
    {
      label: t('panes.toNewTab'),
      icon: <SquareArrowOutUpRight />,
      onSelect: () => moveToNewTab(ws.id, pane.id),
    },
    { separator: true },
    {
      label: t('panes.close'),
      icon: <X />,
      shortcut: shortcut('closeTab'),
      onSelect: () => requestClose(ws.id, pane.id),
    },
  ];
}

function PaneHeader({ ws, pane, focused }: { ws: WorkspaceTab; pane: PaneTab; focused: boolean }) {
  const { t } = useTranslation();
  const hint = useHint();
  const platform = usePlatform();
  const keymap = useKeymap((s) => s.keymap);
  const shortcut = (id: ShortcutId) => {
    const k = primaryBinding(keymap, id);
    return k ? formatShortcut(platform, k) : undefined;
  };
  const toggleZoom = useApp((s) => s.toggleZoom);
  const zoomed = ws.zoomed === pane.id;
  const items = paneMenu(t, ws, pane, shortcut);
  const icon = (label: string, id: ShortcutId | null, onClick: () => void, child: ReactNode) => (
    <Tooltip content={id ? hint(label, id) : label}>
      <button
        type="button"
        aria-label={label}
        onClick={() => {
          onClick();
          refocus(ws.id);
        }}
        className="text-subtle hover:text-text hover:bg-text/[0.1] flex size-5 shrink-0 items-center justify-center rounded [&>svg]:size-3.5"
      >
        {child}
      </button>
    </Tooltip>
  );
  return (
    <ContextMenu items={items}>
      <div
        className={cn(
          '@container flex h-7 shrink-0 cursor-grab items-center gap-1 pr-1 pl-2.5 text-[12px] select-none active:cursor-grabbing',
          focused ? 'bg-surface-2 text-text' : 'bg-surface-1 text-muted',
        )}
        onPointerDown={(e) =>
          startDrag(e, { kind: 'pane', id: pane.id, wsId: ws.id, title: pane.title })
        }
        onDoubleClick={(e) => {
          if (!(e.target as HTMLElement).closest('button')) toggleZoom(ws.id, pane.id);
        }}
        title={t('panes.dragHint')}
      >
        {pane.kind === 'terminal' ? (
          <SquareTerminal className={cn('size-3.5 shrink-0', focused && 'text-accent-text')} />
        ) : (
          <FolderOpen className={cn('size-3.5 shrink-0', focused && 'text-accent-text')} />
        )}
        <span className={cn('min-w-0 flex-1 truncate font-medium', focused && 'font-bold')}>
          {pane.title}
        </span>
        {pane.kind === 'terminal' ? (
          <span
            className={cn(
              'mr-1 size-1.5 shrink-0 rounded-full',
              pane.unread ? 'bg-info' : dot[pane.status],
            )}
            aria-label={t(`status.${pane.status}`)}
          />
        ) : null}
        <div className="hidden items-center gap-0.5 @[15rem]:flex">
          {icon(
            t('shortcuts.splitRight'),
            'splitRight',
            () => splitPane(pane.id, 'right'),
            <Columns2 />,
          )}
          {icon(
            t('shortcuts.splitDown'),
            'splitDown',
            () => splitPane(pane.id, 'bottom'),
            <Rows2 />,
          )}
        </div>
        {icon(
          zoomed ? t('panes.restore') : t('panes.maximize'),
          'zoomPane',
          () => toggleZoom(ws.id, pane.id),
          zoomed ? <Minimize2 /> : <Maximize2 />,
        )}
        <DropdownMenu
          items={items}
          trigger={
            <button
              type="button"
              aria-label={t('panes.menu', { title: pane.title })}
              className="text-subtle hover:text-text hover:bg-text/[0.1] flex size-5 shrink-0 items-center justify-center rounded"
            >
              <MoreHorizontal className="size-3.5" />
            </button>
          }
        />
        {icon(
          t('tabs.closePane', { title: pane.title }),
          null,
          () => requestClose(ws.id, pane.id),
          <X />,
        )}
      </div>
    </ContextMenu>
  );
}

function Pane({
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
  const focused = ws.focused === pane.id;
  const zoomed = ws.zoomed === pane.id;
  const shown = !ws.zoomed || zoomed;
  const many = ws.panes.length > 1 && !ws.zoomed;
  return (
    <div
      data-drop-tab={ws.id}
      data-drop-pane={pane.id}
      data-focused={focused || undefined}
      className={cn(
        'flex min-h-0 min-w-0 flex-col',
        zoomed ? 'visible absolute inset-0 z-[1]' : 'relative h-full w-full',
      )}
      onPointerDown={(e) => {
        // A click on the header focuses the pane; its buttons and menu keep their own focus
        // (a file explorer's own buttons focus its pane, see focusPaneElement).
        const hit = e.target as HTMLElement;
        if (hit.closest('button') && !hit.closest('[data-explorer-pane]')) return;
        focusPane(ws.id, pane.id);
        if (e.button === 0) requestAnimationFrame(() => focusPaneElement(pane.id));
      }}
    >
      {header ? <PaneHeader ws={ws} pane={pane} focused={focused} /> : null}
      {pane.kind === 'terminal' ? (
        <TerminalSlot id={pane.id} visible={active && shown} className="min-h-0 flex-1" />
      ) : (
        <div className="flex min-h-0 flex-1">
          <ExplorerPane pane={pane} header={header} />
        </div>
      )}
      {/* Drawn above the terminal layer: which pane gets the keyboard, and broadcast. */}
      {ws.broadcast || (focused && many) ? (
        <div
          aria-hidden
          className={cn(
            'pointer-events-none absolute inset-0 z-[2] rounded-[3px] ring-inset',
            ws.broadcast ? 'ring-danger' : 'ring-accent',
            focused ? 'ring-2' : 'ring-1',
          )}
        />
      ) : null}
    </div>
  );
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
    document.body.style.cursor = row ? 'col-resize' : 'row-resize';
    document.body.style.userSelect = 'none';
    el.dataset.active = 'true';
    const move = (ev: globalThis.PointerEvent) => {
      if (total <= 0) return;
      const delta = ((row ? ev.clientX : ev.clientY) - start) / total;
      apply(moveDivider(startSizes, index, delta, min));
    };
    const up = () => {
      el.removeEventListener('pointermove', move);
      el.removeEventListener('pointerup', up);
      el.removeEventListener('pointercancel', up);
      delete el.dataset.active;
      document.body.style.removeProperty('cursor');
      document.body.style.removeProperty('user-select');
    };
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', up);
    el.addEventListener('pointercancel', up);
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
  const value = Math.round(sizes.slice(0, index + 1).reduce((a, b) => a + b, 0) * 100);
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
        'group bg-border relative shrink-0 outline-none',
        row ? 'w-px cursor-col-resize' : 'h-px cursor-row-resize',
      )}
    >
      {/* A wider grab area than the 1px line, and a highlight while hovered or dragged. */}
      <div className={cn('absolute', row ? '-inset-x-1 inset-y-0' : 'inset-x-0 -inset-y-1')} />
      <div
        className={cn(
          'bg-accent pointer-events-none absolute opacity-0 transition-opacity delay-75 group-hover:opacity-100 group-focus-visible:opacity-100 group-data-[active]:opacity-100',
          row
            ? 'inset-y-0 left-1/2 w-[3px] -translate-x-1/2'
            : 'inset-x-0 top-1/2 h-[3px] -translate-y-1/2',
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

/** Phones: one pane at a time, chosen from a row of chips. */
function PaneSwitcher({ ws, panes }: { ws: WorkspaceTab; panes: PaneTab[] }) {
  const { t } = useTranslation();
  const focusPane = useApp((s) => s.focusPane);
  return (
    <div
      role="tablist"
      aria-label={t('panes.label')}
      className="border-border flex shrink-0 [scrollbar-width:none] gap-1.5 overflow-x-auto border-b px-2 py-1.5"
    >
      {panes.map((p) => (
        <button
          key={p.id}
          type="button"
          role="tab"
          aria-selected={p.id === ws.focused}
          onClick={() => focusPane(ws.id, p.id)}
          className={cn(
            'flex h-7 shrink-0 items-center gap-1.5 rounded-full px-3 text-[12px] font-medium',
            p.id === ws.focused ? 'bg-surface-3 text-text' : 'text-muted',
          )}
        >
          {p.kind === 'terminal' ? (
            <span className={cn('size-1.5 rounded-full', p.unread ? 'bg-info' : dot[p.status])} />
          ) : (
            <FolderOpen className="size-3.5" />
          )}
          {p.title}
        </button>
      ))}
    </div>
  );
}

export function WorkspaceView({ ws, active }: { ws: WorkspaceTab; active: boolean }) {
  const { t } = useTranslation();
  const hint = useHint();
  const bp = useBreakpoint();
  const tabs = useApp((s) => s.tabs);
  const updateTab = useApp((s) => s.updateTab);
  const toggleZoom = useApp((s) => s.toggleZoom);
  const saveWs = useSaveWorkspace();
  const phone = bp === 'phone';
  const panes = new Map<string, PaneTab>();
  for (const id of ws.panes) {
    const p = tabs.find((x) => x.id === id);
    if (isPaneTab(p)) panes.set(id, p);
  }
  // Broadcast types into the terminals; a split of file explorers has none.
  const terminals = [...panes.values()].some((p) => p.kind === 'terminal');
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

  const saveTemplate = () => {
    const template = templateFor(
      ws,
      tabs,
      (p) => terminalRegistry.get(p.id)?.cwd() ?? p.cwd,
      (p) => shownDir(p.id),
    );
    if (template.panes.length === 0) {
      toast.error(t('workspaces.nothingToSave'));
      return;
    }
    saveWs.mutate(template, {
      onSuccess: (saved) => {
        updateTab(ws.id, { templateId: saved.id });
        toast.success(t('workspaces.saved'));
      },
    });
  };

  const zoomedPane = ws.zoomed ? panes.get(ws.zoomed) : undefined;

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="border-border flex h-10 shrink-0 items-center gap-1 border-b px-2">
        <span className="text-muted min-w-0 truncate px-2 text-[13px] font-medium">{ws.title}</span>
        {zoomedPane && !phone ? (
          <button
            type="button"
            onClick={() => toggleZoom(ws.id)}
            className="bg-accent-soft text-accent-text flex h-6 shrink-0 items-center gap-1.5 rounded-full px-2.5 text-[12px] font-bold"
          >
            <Minimize2 className="size-3.5" />
            {t('panes.maximized', { count: ws.panes.length })}
          </button>
        ) : null}
        <div className="flex-1" />
        {terminals ? (
          <Tooltip content={hint(t('workspaces.broadcastHint'), 'broadcast')}>
            <Button
              size="sm"
              variant={ws.broadcast ? 'danger' : 'ghost'}
              aria-pressed={ws.broadcast}
              onClick={() => updateTab(ws.id, { broadcast: !ws.broadcast })}
            >
              <Radio className="size-4" />
              <span className="hidden md:inline">{t('workspaces.broadcast')}</span>
            </Button>
          </Tooltip>
        ) : null}
        {!phone ? (
          <>
            <Tooltip content={hint(t('shortcuts.splitRight'), 'splitRight')}>
              <Button
                size="sm"
                variant="ghost"
                aria-label={t('shortcuts.splitRight')}
                onClick={() => splitPane(ws.id, 'right')}
              >
                <Columns2 className="size-4" />
              </Button>
            </Tooltip>
            <Tooltip content={hint(t('shortcuts.splitDown'), 'splitDown')}>
              <Button
                size="sm"
                variant="ghost"
                aria-label={t('shortcuts.splitDown')}
                onClick={() => splitPane(ws.id, 'bottom')}
              >
                <Rows2 className="size-4" />
              </Button>
            </Tooltip>
            <Tooltip content={t('panes.equalize')}>
              <Button
                size="sm"
                variant="ghost"
                aria-label={t('panes.equalize')}
                onClick={() => {
                  useApp.getState().setLayout(ws.id, equalize(ws.layout));
                  refocus(ws.id);
                }}
              >
                <Equal className="size-4" />
              </Button>
            </Tooltip>
          </>
        ) : null}
        <Tooltip content={t('workspaces.saveHint')}>
          <Button size="sm" variant="ghost" onClick={saveTemplate}>
            <Save className="size-4" />
            <span className="hidden md:inline">{t('workspaces.saveTemplate')}</span>
          </Button>
        </Tooltip>
      </div>
      {phone ? <PaneSwitcher ws={ws} panes={[...panes.values()]} /> : null}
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
