// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * A split tab: terminals, file explorers and editors in a pane tree, edge to edge with hairline
 * dividers, as in Warp. Each pane has a header (drag it to move the pane; buttons and a menu to
 * split, maximize, move to a new tab or close), the focused pane has a small accent triangle in
 * its corner, and broadcast sends keystrokes to all terminal panes. Phones show one pane at a
 * time with a switcher.
 */
import {
  Columns2,
  Equal,
  FileCode,
  FolderOpen,
  Minimize2,
  Radio,
  Rows2,
  Save,
  SquareTerminal,
  X,
} from 'lucide-react';
import { Fragment, useEffect, useRef, type KeyboardEvent, type PointerEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';

import { Button } from '@/components/ui/button';
import { Tooltip } from '@/components/ui/controls';
import { ContextMenu, type MenuItemDef } from '@/components/ui/overlay';
import { cn } from '@/lib/cn';
import { useBreakpoint } from '@/lib/platform';
import { useSaveWorkspace } from '@/lib/queries';
import {
  isPaneTab,
  useApp,
  type ExplorerTab,
  type PaneTab,
  type TerminalTab,
  type WorkspaceTab,
} from '@/stores/app';

import { EditorPane } from '../editor/EditorPane';
import type { ShortcutId } from '../palette/shortcuts';
import { ExplorerPane } from '../sftp/ExplorerView';
import { shownDir } from '../sftp/store';
import { terminalRegistry } from '../terminal/registry';
import { MIN_PANE, requestClose, splitPane } from '../terminal/tabActions';
import { TerminalSlot } from '../terminal/TerminalLayer';
import { PaneActions, refocus, splitItems, useHint, useShortcutLabel } from './PaneActions';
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
 * A pane header as in Warp: the pane's kind and title in the middle, its actions at the right;
 * the header moves the pane when dragged and maximizes it when double-clicked.
 */
function PaneHeader({ ws, pane }: { ws: WorkspaceTab; pane: TerminalTab | ExplorerTab }) {
  const { t } = useTranslation();
  const shortcut = useShortcutLabel();
  const toggleZoom = useApp((s) => s.toggleZoom);
  const items = paneMenu(t, ws, pane, shortcut);
  const Icon = pane.kind === 'terminal' ? SquareTerminal : FolderOpen;
  return (
    <ContextMenu items={items}>
      <div
        data-pane-header={pane.id}
        className="group/header text-muted grid h-8 shrink-0 cursor-grab grid-cols-[minmax(0,1fr)_minmax(0,max-content)_minmax(max-content,1fr)] items-center gap-2 border-b border-[var(--border)] pr-1 pl-2.5 text-[12px] select-none active:cursor-grabbing"
        onPointerDown={(e) =>
          startDrag(e, { kind: 'pane', id: pane.id, wsId: ws.id, title: pane.title })
        }
        onDoubleClick={(e) => {
          if (!(e.target as HTMLElement).closest('button')) toggleZoom(ws.id, pane.id);
        }}
        title={t('panes.dragHint')}
      >
        <span />
        <span className="flex min-w-0 items-center justify-center gap-1.5">
          <Icon className="size-3.5 shrink-0" />
          <span className="text-text min-w-0 truncate font-medium">{pane.title}</span>
          {pane.kind === 'terminal' && (pane.unread || pane.status !== 'connected') ? (
            <span
              className={cn(
                'size-1.5 shrink-0 rounded-full',
                pane.unread ? 'bg-info' : dot[pane.status],
              )}
              aria-label={pane.unread ? t('panes.unread') : t(`status.${pane.status}`)}
            />
          ) : null}
        </span>
        <span className="flex justify-end">
          <PaneActions
            ws={ws}
            pane={pane}
            items={items}
            closeLabel={t('tabs.closePane', { title: pane.title })}
          />
        </span>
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
  const dim = useApp((s) => s.dimInactivePanes);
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
          {header ? <PaneHeader ws={ws} pane={pane} /> : null}
          {pane.kind === 'terminal' ? (
            <TerminalSlot id={pane.id} visible={active && shown} className="min-h-0 flex-1" />
          ) : (
            <div className="flex min-h-0 flex-1">
              <ExplorerPane pane={pane} header={header} />
            </div>
          )}
        </>
      )}
      {/* Drawn above the terminal layer: unfocused panes dimmed (a setting), broadcast. */}
      {dim && many && !focused ? (
        <div
          aria-hidden
          className="pointer-events-none absolute inset-0 z-[2] bg-[var(--bg)] opacity-40"
        />
      ) : null}
      {ws.broadcast ? (
        <div
          aria-hidden
          className={cn(
            'ring-danger pointer-events-none absolute inset-0 z-[2] ring-inset',
            focused ? 'ring-2' : 'ring-1',
          )}
        />
      ) : null}
      {/* Which pane has the keyboard: a small triangle in its corner, as in Warp. */}
      {focused && many ? (
        <div
          aria-hidden
          data-focus-mark
          className="border-t-accent pointer-events-none absolute top-0 left-0 z-[3] size-0 border-t-[9px] border-r-[9px] border-r-transparent"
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
          ) : p.kind === 'editor' ? (
            <FileCode className="size-3.5" />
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
