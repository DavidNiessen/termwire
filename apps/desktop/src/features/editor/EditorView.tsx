// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * An editor tab: the activity rail and sidebar, the editor groups side by side (resizable) and
 * the status bar. Handles the editor's keyboard shortcuts and notices files changed on disk.
 */
import { useEffect, useMemo, useRef, type KeyboardEvent } from 'react';
import { useTranslation } from 'react-i18next';

import { useBreakpoint, useColorScheme } from '@/lib/platform';
import { useSettings } from '@/lib/queries';
import { useApp, type EditorTab } from '@/stores/app';

import { actionFor, useKeymap } from '../palette/shortcuts';
import { DEFAULT_TERMINAL_SETTINGS, type TerminalSettings } from '../terminal/settings';
import { askAi } from './ai/session';
import { editorOfGroup } from './CodeEditor';
import { checkOnDisk, saveAll, saveAllQuietly, saveDoc } from './documents';
import { EditorGroupView } from './EditorGroup';
import { useGitGutters } from './git/gutter';
import { useGitWatch } from './git/watch';
import { loadMonaco } from './monaco/loader';
import { applyTheme, editorBackdrop, type ThemeInput } from './monaco/theme';
import { newFile, openInEditor } from './open';
import { pickFile } from './pickers';
import { startLsp } from './lsp/manager';
import { watchProblems } from './problems';
import { useEditorSettings } from './settings';
import { ActivityRail, SidebarPanel } from './Sidebar';
import { StatusBar } from './StatusBar';
import { runFile, runSelection } from './run';
import { PanelDivider, TerminalPanel, toggleTerminalPanel } from './TerminalPanel';
import { listenEditorDrops, useEditorDrop } from './osDrop';
import {
  activeGroup,
  ensureWorkspace,
  MAX_GROUPS,
  setSizes,
  splitGroup,
  updateWorkspace,
  useEditor,
  type SidebarView,
} from './store';

/** How often visible documents are compared with their files (milliseconds). */
const DISK_POLL = 4000;

/** The theme input for the current app and terminal settings. */
export function useThemeInput(): ThemeInput {
  const theme = useApp((s) => s.theme);
  const preset = useApp((s) => s.preset);
  const scheme = useColorScheme(theme);
  const { settings: terminal } = useSettings<TerminalSettings>(
    'terminal',
    DEFAULT_TERMINAL_SETTINGS,
  );
  const { settings } = useEditorSettings();
  return useMemo(
    () => ({ scheme, preset, terminalTheme: terminal.theme, colors: settings.colors }),
    [scheme, preset, terminal.theme, settings.colors],
  );
}

/** Keeps Monaco's theme in line with the app; returns the editor's backdrop (CSS). */
export function useEditorTheme(): string {
  const input = useThemeInput();
  useEffect(() => {
    let cancelled = false;
    // The app sets data-theme / data-preset in its own effect, which runs after this one:
    // read the design tokens on the next frame.
    const raf = requestAnimationFrame(() => {
      void loadMonaco().then((m) => {
        watchProblems(m);
        startLsp(m);
        if (!cancelled) applyTheme(m, input);
      });
    });
    return () => {
      cancelled = true;
      cancelAnimationFrame(raf);
    };
  }, [input]);
  return editorBackdrop(input);
}

function GroupDivider({ tabId, index }: { tabId: string; index: number }) {
  const onPointerDown = (ev: React.PointerEvent<HTMLDivElement>) => {
    ev.preventDefault();
    const parent = ev.currentTarget.parentElement;
    const w = useEditor.getState().workspaces[tabId];
    if (!parent || !w) return;
    const total = parent.getBoundingClientRect().width;
    const startX = ev.clientX;
    const start = [...w.sizes];
    const move = (m: PointerEvent) => {
      const delta = (m.clientX - startX) / total;
      const a = start[index] ?? 0;
      const b = start[index + 1] ?? 0;
      const min = 0.12;
      const na = Math.max(min, Math.min(a + b - min, a + delta));
      const next = [...start];
      next[index] = na;
      next[index + 1] = a + b - na;
      setSizes(tabId, next);
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };
  return (
    // A pointer-only splitter (the groups can also be rearranged from the tab menus).

    <div
      onPointerDown={onPointerDown}
      className="group relative w-px shrink-0 cursor-col-resize bg-[var(--border)]"
    >
      <div className="group-hover:bg-accent/40 absolute inset-y-0 -left-[3px] w-[7px] transition-colors" />
    </div>
  );
}

export function EditorView({ tab, active }: { tab: EditorTab; active: boolean }) {
  useEffect(() => ensureWorkspace(tab.id, tab.root), [tab.id, tab.root]);
  const w = useEditor((s) => s.workspaces[tab.id]);
  const backdrop = useEditorTheme();
  const root = useRef<HTMLDivElement>(null);
  const visibleDocs = useMemo(
    () => (w ? w.groups.map((g) => g.active).filter((d): d is string => d !== null) : []),
    [w],
  );

  // Files changed on disk: checked when the tab shows, when the window gets focus, and while
  // it is visible.
  // Document ids hold a newline (source and path): key the effect with JSON.
  const visibleKey = JSON.stringify(visibleDocs);
  useEffect(() => {
    const ids = JSON.parse(visibleKey) as string[];
    if (!active || ids.length === 0) return;
    void checkOnDisk(ids);
    const onFocus = () => void checkOnDisk(ids);
    window.addEventListener('focus', onFocus);
    const timer = setInterval(() => {
      if (document.hasFocus()) void checkOnDisk(ids);
    }, DISK_POLL);
    return () => {
      window.removeEventListener('focus', onFocus);
      clearInterval(timer);
    };
  }, [active, visibleKey]);

  // Git status of the tab's folder and shown files, and change markers in the gutter.
  useGitWatch(tab, visibleDocs, active);
  useGitGutters(visibleDocs, active);

  // Auto save "on focus change" also covers leaving the window or the tab.
  const { settings } = useEditorSettings();
  useEffect(() => {
    if (settings.autoSave !== 'onFocusChange') return;
    const onBlur = () => saveAllQuietly();
    window.addEventListener('blur', onBlur);
    return () => window.removeEventListener('blur', onBlur);
  }, [settings.autoSave]);
  useEffect(() => {
    if (!active && settings.autoSave === 'onFocusChange') saveAllQuietly();
  }, [active, settings.autoSave]);

  // On phones the sidebar floats over the editor: showing a document puts it away.
  const bp = useBreakpoint();
  const shownDoc = w ? activeGroup(w).active : null;
  useEffect(() => {
    if (bp !== 'phone' || !shownDoc) return;
    updateWorkspace(tab.id, (x) => (x.sidebar ? { ...x, sidebar: null } : x));
  }, [bp, shownDoc, tab.id]);

  // Nothing has the keyboard (a dialog just closed): the editor's keys still work, handed to
  // the tab's own key handling.
  useEffect(() => {
    if (!active) return;
    const on = (e: globalThis.KeyboardEvent) => {
      if (e.target !== document.body && e.target !== document.documentElement) return;
      const { keymap, apple } = useKeymap.getState();
      if (!actionFor(e, keymap, apple, 'editor')) return;
      const copy = new KeyboardEvent('keydown', {
        key: e.key,
        code: e.code,
        ctrlKey: e.ctrlKey,
        metaKey: e.metaKey,
        altKey: e.altKey,
        shiftKey: e.shiftKey,
        bubbles: true,
        cancelable: true,
      });
      root.current?.dispatchEvent(copy);
      if (copy.defaultPrevented) e.preventDefault();
    };
    window.addEventListener('keydown', on);
    return () => window.removeEventListener('keydown', on);
  }, [active]);

  // Files dropped from the system's file manager open here.
  useEffect(() => (active ? listenEditorDrops() : undefined), [active]);
  const dropOver = useEditorDrop((st) => st.over === tab.id);
  const { t } = useTranslation();

  // The panel's terminal can end on its own (exit): the panel goes with it.
  const panelTerminal = tab.panel?.terminal;
  const panelAlive = useApp((st) => st.tabs.some((x) => x.id === panelTerminal));
  useEffect(() => {
    if (panelTerminal && !panelAlive) useApp.getState().updateTab(tab.id, { panel: undefined });
  }, [panelTerminal, panelAlive, tab.id]);
  const panelOpen = Boolean(tab.panel?.open && panelAlive);

  if (!w) return null;

  const showSidebar = (view: SidebarView) =>
    updateWorkspace(tab.id, (x) => ({ ...x, sidebar: x.sidebar === view ? null : view }));

  const onKeyDownCapture = (e: KeyboardEvent<HTMLDivElement>) => {
    const { keymap, apple, recording } = useKeymap.getState();
    if (recording || e.nativeEvent.isComposing) return;
    const action = actionFor(e.nativeEvent, keymap, apple, 'editor');
    if (!action) return;
    const g = activeGroup(w);
    const doc = g.active;
    switch (action) {
      case 'save':
        if (doc) void saveDoc(doc, { where: tab.root });
        break;
      case 'saveAs':
        if (doc) void saveDoc(doc, { saveAs: true, where: tab.root });
        break;
      case 'saveAll':
        void saveAll(tab.id);
        break;
      case 'quickOpen':
        useEditor.setState({ quickOpen: { tabId: tab.id, mode: 'files' } });
        break;
      case 'newFile':
        newFile();
        break;
      case 'openFile': {
        const source = tab.root?.source ?? { type: 'local' as const };
        void pickFile(source, tab.root?.path).then((p) => {
          if (p) openInEditor({ source, path: p, tabId: tab.id });
        });
        break;
      }
      case 'toggleSidebar':
        updateWorkspace(tab.id, (x) => ({
          ...x,
          sidebar: x.sidebar ? null : 'explorer',
        }));
        break;
      case 'explorer':
        showSidebar('explorer');
        break;
      case 'findInFiles':
        updateWorkspace(tab.id, (x) => ({ ...x, sidebar: 'search' }));
        break;
      case 'problems':
        showSidebar('problems');
        break;
      case 'sourceControl':
        showSidebar('git');
        break;
      case 'splitEditor':
        splitGroup(tab.id);
        break;
      case 'toggleTerminal':
        toggleTerminalPanel(tab.id);
        break;
      case 'runFile': {
        const d = doc ? useEditor.getState().docs[doc] : undefined;
        if (d) void runFile(tab.id, d);
        break;
      }
      case 'runSelection': {
        const ed = editorOfGroup(g.id);
        if (ed) runSelection(tab.id, ed);
        break;
      }
      case 'runTask':
        useEditor.setState({ quickOpen: { tabId: tab.id, mode: 'tasks' } });
        break;
      case 'markdownPreview':
        window.dispatchEvent(new CustomEvent('termwire:markdown-preview', { detail: g.id }));
        break;
      case 'askAi':
        void askAi(g.id);
        break;
      default:
        return;
    }
    e.preventDefault();
    e.stopPropagation();
  };

  return (
    // Keyboard shortcuts of the editor tab (the editors inside take the keys themselves).

    <div
      ref={root}
      className="relative flex h-full min-h-0"
      style={{ background: backdrop }}
      onKeyDownCapture={onKeyDownCapture}
      data-editor-tab={tab.id}
    >
      {dropOver ? (
        <div className="border-accent bg-accent/[0.06] pointer-events-none absolute inset-1 z-40 flex items-center justify-center rounded-xl border-2 border-dashed">
          <span className="glass-pop rounded-full px-4 py-2 text-[13px] font-bold">
            {t('editor.dropToOpen')}
          </span>
        </div>
      ) : null}
      <ActivityRail tabId={tab.id} w={w} />
      <SidebarPanel tab={tab} w={w} />
      <div className="flex min-w-0 flex-1 flex-col">
        <div className="flex min-h-0 flex-1 flex-col">
          <div
            className="flex min-h-0"
            style={{ flex: `${String(panelOpen ? 1 - (tab.panel?.size ?? 0) : 1)} 1 0` }}
          >
            {w.groups.map((g, i) => (
              <div
                key={g.id}
                className="flex min-w-0"
                style={{ flex: `${String(w.sizes[i] ?? 1)} 1 0` }}
              >
                <div className="min-w-0 flex-1">
                  <EditorGroupView
                    tabId={tab.id}
                    group={g}
                    focused={g.id === w.activeGroup}
                    visible={active}
                    canSplit={w.groups.length < MAX_GROUPS}
                  />
                </div>
                {i < w.groups.length - 1 ? <GroupDivider tabId={tab.id} index={i} /> : null}
              </div>
            ))}
          </div>
          {panelOpen && tab.panel ? (
            <>
              <PanelDivider tabId={tab.id} />
              <TerminalPanel
                tab={tab}
                visible={active}
                style={{ flex: `${String(tab.panel.size)} 1 0` }}
              />
            </>
          ) : null}
        </div>
        <StatusBar tabId={tab.id} w={w} />
      </div>
    </div>
  );
}

/** Focuses the editor of the active group of editor tab `tabId` (after a dialog closed). */
export function focusEditor(tabId: string): void {
  const w = useEditor.getState().workspaces[tabId];
  if (w) editorOfGroup(activeGroup(w).id)?.focus();
}
