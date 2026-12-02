// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * The terminal panel under the editors (Ctrl+`): a terminal in the editor tab's folder — a
 * local shell, or a new connection to the host for a folder on a server. Its terminal is a
 * hidden terminal tab that belongs to the editor tab (as the panes of a split belong to their
 * tab): it closes with the tab, and the terminal layer draws it over the panel's slot.
 */
import { ChevronDown, Maximize2, Minimize2, SquareTerminal, Trash2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';

import i18n from '@/lib/i18n';
import { useApp, type EditorTab, type FileRef } from '@/stores/app';

import { terminalTabAt } from '../files/actions';
import { terminalRegistry } from '../terminal/registry';
import { TerminalSlot } from '../terminal/TerminalLayer';
import { localTerminalTab, requestClose } from '../terminal/tabActions';
import { parentPath } from './open';
import { activeGroup, useEditor } from './store';

/** Default share of the height the panel takes. */
export const PANEL_SIZE = 0.35;
/** The share when maximized. */
const MAX_SIZE = 0.8;

/** Where the panel's terminal starts: the tab's folder, else the shown file's folder. */
function panelFolder(tab: EditorTab): FileRef | null {
  if (tab.root) return tab.root;
  const w = useEditor.getState().workspaces[tab.id];
  const docId = w ? activeGroup(w).active : null;
  const ref = docId ? useEditor.getState().docs[docId]?.ref : null;
  return ref ? { source: ref.source, path: parentPath(ref.path) } : null;
}

/**
 * Shows the terminal panel of editor tab `tabId`, starting its terminal if needed (with
 * `initialInput` typed once it connects). Returns the terminal and whether it ran already, or
 * `null` when no terminal can be opened for the tab's folder.
 */
export function openTerminalPanel(
  tabId: string,
  initialInput?: string,
): { id: string; existing: boolean } | null {
  const s = useApp.getState();
  const tab = s.tabs.find((t) => t.id === tabId);
  if (tab?.kind !== 'editor') return null;
  const panel = tab.panel;
  if (panel && s.tabs.some((t) => t.id === panel.terminal)) {
    if (!panel.open) s.updateTab(tabId, { panel: { ...panel, open: true } });
    return { id: panel.terminal, existing: true };
  }
  const folder = panelFolder(tab);
  const term = folder ? terminalTabAt(folder.source, folder.path) : localTerminalTab();
  if (!term) {
    toast.info(i18n.t('editor.noTerminalHere'));
    return null;
  }
  // A remote terminal changes to the folder first (its initial input).
  const input = [term.initialInput, initialInput].filter(Boolean).join('');
  useApp.setState((st) => ({
    tabs: [...st.tabs, { ...term, workspace: tabId, initialInput: input || undefined }],
  }));
  s.updateTab(tabId, {
    panel: { terminal: term.id, open: true, size: panel?.size ?? PANEL_SIZE },
  });
  return { id: term.id, existing: false };
}

/** Moves the keyboard to the terminal of editor tab `tabId`'s panel (once it has started). */
export function focusPanelTerminal(tabId: string, tries = 30): void {
  const tab = useApp.getState().tabs.find((t) => t.id === tabId);
  const id = tab?.kind === 'editor' ? tab.panel?.terminal : undefined;
  const handle = id ? terminalRegistry.get(id) : undefined;
  if (handle) handle.focus();
  else if (id && tries > 0) setTimeout(() => focusPanelTerminal(tabId, tries - 1), 100);
}

/** Shows or hides the terminal panel of editor tab `tabId`, starting its terminal if needed. */
export function toggleTerminalPanel(tabId: string): void {
  const s = useApp.getState();
  const tab = s.tabs.find((t) => t.id === tabId);
  if (tab?.kind !== 'editor') return;
  const panel = tab.panel;
  if (panel?.open && s.tabs.some((t) => t.id === panel.terminal)) {
    s.updateTab(tabId, { panel: { ...panel, open: false } });
    return;
  }
  openTerminalPanel(tabId);
}

function PanelButton({
  label,
  onClick,
  children,
}: {
  label: string;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={onClick}
      className="text-subtle hover:bg-text/[0.08] hover:text-text flex size-6 items-center justify-center rounded-md transition-colors [&>svg]:size-3.5"
    >
      {children}
    </button>
  );
}

/** The divider above the panel: drag to resize. */
export function PanelDivider({ tabId }: { tabId: string }) {
  const onPointerDown = (ev: React.PointerEvent<HTMLDivElement>) => {
    ev.preventDefault();
    const stack = ev.currentTarget.parentElement;
    if (!stack) return;
    const box = stack.getBoundingClientRect();
    const move = (m: PointerEvent) => {
      const tab = useApp.getState().tabs.find((t) => t.id === tabId);
      if (tab?.kind !== 'editor' || !tab.panel) return;
      const size = Math.max(0.12, Math.min(0.88, (box.bottom - m.clientY) / box.height));
      useApp.getState().updateTab(tabId, { panel: { ...tab.panel, size } });
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };
  return (
    // A pointer-only splitter (Maximize in the panel header changes the size too).
    <div
      onPointerDown={onPointerDown}
      className="group relative h-px shrink-0 cursor-row-resize bg-[var(--border)]"
    >
      <div className="group-hover:bg-accent/40 absolute inset-x-0 -top-[3px] h-[7px] transition-colors" />
    </div>
  );
}

export function TerminalPanel({
  tab,
  visible,
  style,
}: {
  tab: EditorTab;
  visible: boolean;
  style?: React.CSSProperties;
}) {
  const { t } = useTranslation();
  const term = useApp((s) => s.tabs.find((x) => x.id === tab.panel?.terminal));
  const panel = tab.panel;
  if (!panel || term?.kind !== 'terminal') return null;
  const big = panel.size >= MAX_SIZE - 0.01;
  const update = (patch: Partial<typeof panel>) =>
    useApp.getState().updateTab(tab.id, { panel: { ...panel, ...patch } });
  return (
    <section
      aria-label={t('editor.terminalPanel')}
      className="flex min-h-0 flex-col"
      style={style}
      data-editor-terminal={tab.id}
    >
      <header className="text-subtle flex h-8 shrink-0 items-center gap-1.5 px-2 text-[11.5px] font-bold tracking-[0.06em] uppercase">
        <SquareTerminal className="size-3.5" />
        <span className="min-w-0 flex-1 truncate">{term.title}</span>
        <PanelButton
          label={big ? t('editor.restorePanel') : t('editor.maximizePanel')}
          onClick={() => update({ size: big ? PANEL_SIZE : MAX_SIZE })}
        >
          {big ? <Minimize2 /> : <Maximize2 />}
        </PanelButton>
        <PanelButton label={t('editor.hidePanel')} onClick={() => update({ open: false })}>
          <ChevronDown />
        </PanelButton>
        <PanelButton
          label={t('editor.killTerminal')}
          onClick={() => requestClose(tab.id, panel.terminal)}
        >
          <Trash2 />
        </PanelButton>
      </header>
      <TerminalSlot id={panel.terminal} visible={visible} className="min-h-0 flex-1" />
    </section>
  );
}
