// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * A Monaco editor showing one document of an editor pane. Each pane has one editor instance;
 * switching documents swaps the model and restores where the cursor and scroll position were.
 */
import type { IDisposable, editor as MonacoEditor } from 'monaco-editor';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { create } from 'zustand';

import { Spinner } from '@/components/ui/controls';
import { cn } from '@/lib/cn';
import { useBreakpoint } from '@/lib/platform';
import { fontFamily } from '@/features/appearance/derive';
import { useTerminalFont } from '@/features/appearance/fonts';

import i18n from '@/lib/i18n';

import { addAiActions } from './ai/actions';
import { EditorAi } from './ai/EditorAi';
import { autoSaveAll, docOfUri, modelOf } from './documents';
import { comparableWithHead, compareWithHead, openFileHistory } from './git/actions';
import { useInlineBlame } from './git/blame';
import { fileStatus, repoFor, useGit } from './git/status';
import { githubOf, openPathOnGitHub, selectedLines } from './github/github';
import { findUsages, renameSymbol } from './refactor/usages';
import { installNavigationGesture } from './navigation/gesture';
import { navigateBack, navigateForward } from './navigation/history';
import { navigate, showUsages, type NavigateOptions } from './navigation/navigate';
import { defineEditorCommand, EditorCommand } from './monaco/commands';
import { loadMonaco, type MonacoApi } from './monaco/loader';
import { THEME_NAME } from './monaco/theme';
import { installEditorMenu } from './editorMenu';
import { installImagePaste } from './pasteImage';
import { runFile, runSelection } from './run';
import { enableVim } from './vim';
import { followSize } from './followSize';
import { syncEmmet } from './emmet';
import {
  currentEditorSettings,
  MINIMAP_MAX_COLUMNS,
  MINIMAP_MIN_COLUMNS,
  useEditorSettings,
  type EditorSettings,
} from './settings';
import { markPaneFocused } from '../workspaces/paneFocus';
import { pinEverywhere, updateDoc, useEditor } from './store';

/** Editors by editor pane id (commands such as "format document" act on the focused one). */
const editors = new Map<string, MonacoEditor.IStandaloneCodeEditor>();
/** Cursor and scroll state per editor pane and document. */
const viewStates = new Map<string, MonacoEditor.ICodeEditorViewState | null>();

export function editorOfPane(paneId: string): MonacoEditor.IStandaloneCodeEditor | null {
  return editors.get(paneId) ?? null;
}

/** Every editor, with its pane id. */
export function allEditors(): [string, MonacoEditor.IStandaloneCodeEditor][] {
  return [...editors];
}

/** Where the cursor is in the focused editor (for the status bar). */
export interface CursorInfo {
  paneId: string;
  line: number;
  column: number;
  /** Selected characters and number of cursors. */
  selected: number;
  cursors: number;
}

export const useCursor = create<{ info: CursorInfo | null }>()(() => ({ info: null }));

const MONO_FALLBACK =
  "'JetBrains Mono', ui-monospace, 'SF Mono', 'Cascadia Code', Menlo, Consolas, monospace";

/**
 * Monaco options from the editor settings. `terminalFont` is the terminal's font stack (CSS),
 * used unless the editor names a font of its own.
 */
export function editorOptions(
  s: EditorSettings,
  terminalFont: string,
  compact: boolean,
): MonacoEditor.IEditorOptions {
  return {
    fontFamily: s.fontFamily ? fontFamily(s.fontFamily, 'mono') : terminalFont || MONO_FALLBACK,
    fontSize: s.fontSize,
    lineHeight: s.lineHeight,
    fontLigatures: s.ligatures,
    wordWrap: compact ? 'on' : s.wordWrap === 'bounded' ? 'bounded' : s.wordWrap,
    wordWrapColumn: 120,
    minimap: {
      enabled: s.minimap && !compact,
      renderCharacters: false,
      scale: s.minimapScale,
      maxColumn: s.minimapWidth,
    },
    lineNumbers: compact && s.lineNumbers === 'relative' ? 'on' : s.lineNumbers,
    renderWhitespace: s.renderWhitespace,
    bracketPairColorization: { enabled: s.bracketPairColorization },
    guides: {
      bracketPairs: s.guides ? 'active' : false,
      indentation: s.guides,
      highlightActiveIndentation: s.guides,
    },
    stickyScroll: { enabled: s.stickyScroll && !compact },
    cursorStyle: s.cursorStyle,
    cursorBlinking: s.cursorBlinking,
    cursorSmoothCaretAnimation: s.smoothScrolling ? 'on' : 'off',
    smoothScrolling: s.smoothScrolling,
    scrollBeyondLastLine: false,
    padding: { top: 10, bottom: 10 },
    // Laid out by followSize instead (not every frame while a divider is dragged).
    automaticLayout: false,
    fixedOverflowWidgets: true,
    mouseWheelZoom: true,
    renderLineHighlight: 'all',
    linkedEditing: true,
    inlayHints: { enabled: 'onUnlessPressed' },
    unicodeHighlight: { ambiguousCharacters: true, invisibleCharacters: true },
    folding: !compact,
    glyphMargin: !compact,
    // Room for the change bars of git (git/gutter.ts) and a gap before the text.
    lineDecorationsWidth: compact ? 8 : 10,
    lineNumbersMinChars: compact ? 3 : 4,
    // The app's own menu instead (see editorMenu.tsx).
    contextmenu: false,
    dragAndDrop: true,
    links: true,
    colorDecorators: true,
    suggest: { preview: true, showStatusBar: true },
    // Rows as tall as the terminal's completion list.
    suggestLineHeight: 30,
    suggestFontSize: 13,
    quickSuggestions: { other: true, comments: false, strings: true },
    scrollbar: { verticalScrollbarSize: 10, horizontalScrollbarSize: 10, useShadows: false },
    overviewRulerBorder: false,
    accessibilitySupport: 'auto',
  };
}

/**
 * Whether `ed` may take the keyboard as its file shows: only from nowhere or from its own pane,
 * never from a dialog or another pane the keyboard moved to while the file was loading.
 */
function mayTakeFocus(ed: MonacoEditor.IStandaloneCodeEditor): boolean {
  const active = document.activeElement;
  if (!active || active === document.body || active === document.documentElement) return true;
  const pane = ed.getContainerDomNode().closest('[data-editor-pane]');
  return Boolean(pane?.contains(active));
}

function trackCursor(ed: MonacoEditor.IStandaloneCodeEditor, paneId: string): void {
  const pos = ed.getPosition();
  const model = ed.getModel();
  const sels = ed.getSelections() ?? [];
  const selected = model ? sels.reduce((n, s) => n + model.getValueLengthInRange(s), 0) : 0;
  useCursor.setState({
    info: pos
      ? { paneId, line: pos.lineNumber, column: pos.column, selected, cursors: sels.length }
      : null,
  });
}

interface Props {
  paneId: string;
  docId: string;
  /** The pane is on screen (the editor takes focus when a document opens). */
  visible: boolean;
  className?: string;
  /** Called with the editor once it exists (markdown scroll sync). */
  onEditor?: (ed: MonacoEditor.IStandaloneCodeEditor | null) => void;
}

/** The editor pane of editor `ed`. */
function paneOfEditor(ed: MonacoEditor.ICodeEditor): string | null {
  for (const [pane, e] of editors) if (e === ed) return pane;
  return null;
}

/** What navigation from editor `ed` needs to know of its pane. */
function navigationOptions(ed: MonacoEditor.ICodeEditor): NavigateOptions {
  const near = paneOfEditor(ed);
  return { near, findUsages: () => void findUsages(ed, near) };
}

// As commands for key bindings (keymaps), on the editor the keyboard is in.
defineEditorCommand(EditorCommand.findUsages, (ed) => findUsages(ed, paneOfEditor(ed)));
defineEditorCommand(EditorCommand.rename, (ed) => renameSymbol(ed, paneOfEditor(ed)));
defineEditorCommand(EditorCommand.gotoDeclaration, (ed) =>
  navigate(ed, 'declaration', navigationOptions(ed)),
);
defineEditorCommand(EditorCommand.gotoImplementation, (ed) =>
  navigate(ed, 'implementation', navigationOptions(ed)),
);
defineEditorCommand(EditorCommand.gotoTypeDeclaration, (ed) =>
  navigate(ed, 'typeDeclaration', navigationOptions(ed)),
);
defineEditorCommand(EditorCommand.showUsages, (ed) => showUsages(ed, navigationOptions(ed)));
defineEditorCommand(EditorCommand.navigateBack, (ed) => navigateBack(ed));
defineEditorCommand(EditorCommand.navigateForward, (ed) => navigateForward(ed));

/**
 * IntelliJ's navigation in the editor's context menu (the keys come from the keymap): Go to
 * Declaration or Usages, Implementation(s), Type Declaration and Show Usages, where the file's
 * language has them.
 */
function addNavigationActions(ed: MonacoEditor.IStandaloneCodeEditor): void {
  const add = (id: string, label: string, precondition: string, run: () => unknown) =>
    ed.addAction({ id, label, precondition, run: () => void run() });
  add(
    EditorCommand.gotoDeclaration,
    i18n.t('navigation.gotoDeclaration'),
    'editorHasDefinitionProvider',
    () => navigate(ed, 'declaration', navigationOptions(ed)),
  );
  add(
    EditorCommand.gotoImplementation,
    i18n.t('navigation.gotoImplementation'),
    'editorHasImplementationProvider',
    () => navigate(ed, 'implementation', navigationOptions(ed)),
  );
  add(
    EditorCommand.gotoTypeDeclaration,
    i18n.t('navigation.gotoTypeDeclaration'),
    'editorHasTypeDefinitionProvider',
    () => navigate(ed, 'typeDeclaration', navigationOptions(ed)),
  );
  add(EditorCommand.showUsages, i18n.t('navigation.showUsages'), 'editorHasReferenceProvider', () =>
    showUsages(ed, navigationOptions(ed)),
  );
}

/**
 * "Find Usages" and "Rename…" in the editor's context menu, where the file's language has them
 * (the keys are app shortcuts): IntelliJ-like, through the language server (see
 * `refactor/usages.ts`).
 */
function addRefactorActions(ed: MonacoEditor.IStandaloneCodeEditor, paneId: string): void {
  ed.addAction({
    id: 'termwire.findUsages',
    label: i18n.t('refactor.findUsages'),
    precondition: 'editorHasReferenceProvider',
    run: () => findUsages(ed, paneId),
  });
  ed.addAction({
    id: 'termwire.rename',
    label: i18n.t('refactor.rename'),
    precondition: 'editorHasRenameProvider && !editorReadonly',
    run: () => renameSymbol(ed, paneId),
  });
}

/**
 * "Run file", "Run selection", "File history", "Compare with HEAD" (for a file with changes
 * against its last commit), and "Open on GitHub" and "Copy GitHub Link" (at the selected lines,
 * in a repository on GitHub) in the editor's context menu (the keys are app shortcuts).
 */
function addRunActions(ed: MonacoEditor.IStandaloneCodeEditor, paneId: string): void {
  const docOf = () => {
    const model = ed.getModel();
    const id = model ? docOfUri(model.uri) : null;
    return id ? useEditor.getState().docs[id] : undefined;
  };
  ed.addAction({
    id: 'termwire.runFile',
    label: i18n.t('editor.runFile'),
    contextMenuGroupId: 'termwire',
    contextMenuOrder: 1,
    precondition: undefined,
    run: () => {
      const doc = docOf();
      if (doc) void runFile(paneId, doc);
    },
  });
  ed.addAction({
    id: 'termwire.runSelection',
    label: i18n.t('editor.runSelection'),
    contextMenuGroupId: 'termwire',
    contextMenuOrder: 2,
    run: () => runSelection(paneId, ed),
  });
  ed.addAction({
    id: 'termwire.fileHistory',
    label: i18n.t('git.fileHistory'),
    contextMenuGroupId: 'termwire',
    contextMenuOrder: 3,
    run: () => {
      if (!docOf()?.ref) return;
      markPaneFocused(paneId);
      openFileHistory(paneId);
    },
  });
  // Whether the shown file has changes against its last commit (kept up to date with git).
  const changed = ed.createContextKey<boolean>('termwire.gitChanged', false);
  const update = () => {
    const ref = docOf()?.ref;
    changed.set(
      ref ? comparableWithHead(fileStatus(repoFor(ref.source, ref.path), ref.path)) : false,
    );
  };
  update();
  const unsubscribe = useGit.subscribe((s, prev) => {
    if (s.repos !== prev.repos) update();
  });
  const models = ed.onDidChangeModel(update);
  ed.onDidDispose(() => {
    unsubscribe();
    models.dispose();
  });
  // Whether the shown file is in a repository on GitHub (and tracked: GitHub has it).
  const onGitHub = ed.createContextKey<boolean>('termwire.onGitHub', false);
  let asked = 0;
  const updateGitHub = () => {
    const ref = docOf()?.ref;
    const repo = ref ? repoFor(ref.source, ref.path) : null;
    const tracked = ref && fileStatus(repo, ref.path)?.unstaged !== 'untracked';
    if (!repo || !tracked) {
      onGitHub.set(false);
      return;
    }
    const n = ++asked;
    void githubOf(repo).then(
      (gh) => n === asked && onGitHub.set(gh !== null),
      () => n === asked && onGitHub.set(false),
    );
  };
  updateGitHub();
  const unsubscribeGitHub = useGit.subscribe((s, prev) => {
    if (s.repos !== prev.repos) updateGitHub();
  });
  const modelsGitHub = ed.onDidChangeModel(updateGitHub);
  ed.onDidDispose(() => {
    unsubscribeGitHub();
    modelsGitHub.dispose();
  });
  const github = (copy: boolean) => {
    const ref = docOf()?.ref;
    const sel = ed.getSelection();
    if (ref) void openPathOnGitHub(ref, { copy, ...(sel ? { lines: selectedLines(sel) } : {}) });
  };
  ed.addAction({
    id: 'termwire.openOnGitHub',
    label: i18n.t('github.openOnGitHub'),
    precondition: 'termwire.onGitHub',
    run: () => github(false),
  });
  ed.addAction({
    id: 'termwire.copyGitHubLink',
    label: i18n.t('github.copyLink'),
    precondition: 'termwire.onGitHub',
    run: () => github(true),
  });
  ed.addAction({
    id: 'termwire.compareWithHead',
    label: i18n.t('git.compareWithHead'),
    contextMenuGroupId: 'termwire',
    contextMenuOrder: 4,
    precondition: 'termwire.gitChanged',
    run: () => {
      const ref = docOf()?.ref;
      if (ref) void compareWithHead(ref, paneId);
    },
  });
}

/**
 * A handle on the minimap's left edge: drag it to make the minimap wider or narrower (saved as
 * the minimap width setting, in columns).
 */
function MinimapResizer({ ed }: { ed: MonacoEditor.IStandaloneCodeEditor }) {
  const { t } = useTranslation();
  const { update } = useEditorSettings();
  const [box, setBox] = useState(() => minimapBox(ed));
  useEffect(() => {
    const sub = ed.onDidLayoutChange(() => setBox(minimapBox(ed)));
    return () => sub.dispose();
  }, [ed]);
  if (!box) return null;
  const onPointerDown = (ev: React.PointerEvent<HTMLDivElement>) => {
    if (ev.button !== 0) return;
    ev.preventDefault();
    const startX = ev.clientX;
    const start = minimapBox(ed);
    if (!start) return;
    // Pixels per column at scale 1.
    const perColumn = start.width / Math.max(1, start.columns) / start.scale;
    let columns = start.columns;
    let scale = start.scale;
    const move = (m: PointerEvent) => {
      const width = start.width + (startX - m.clientX);
      // Monaco keeps the minimap narrow next to the text at a small scale: when more columns
      // do not reach the width, a larger scale does.
      for (const s of [1, 2, 3]) {
        scale = s;
        columns = Math.round(
          Math.max(MINIMAP_MIN_COLUMNS, Math.min(MINIMAP_MAX_COLUMNS, width / (perColumn * s))),
        );
        ed.updateOptions({ minimap: { maxColumn: columns, scale } });
        if (ed.getLayoutInfo().minimap.minimapWidth >= width - 4) break;
      }
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      update({ minimapWidth: columns, minimapScale: scale });
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };
  return (
    // A pointer-only handle (the width is also a setting in Settings → Editor).
    <div
      title={t('settings.editor.minimapWidth')}
      onPointerDown={onPointerDown}
      className="hover:bg-accent/40 absolute top-0 z-[5] w-[5px] cursor-col-resize transition-colors"
      style={{ left: box.left - 2, height: box.height }}
    />
  );
}

/** Where the minimap of `ed` is (and how many columns it shows), or `null` without one. */
function minimapBox(
  ed: MonacoEditor.IStandaloneCodeEditor,
): { left: number; width: number; height: number; columns: number; scale: number } | null {
  const info = ed.getLayoutInfo();
  if (info.minimap.minimapWidth <= 0) return null;
  const raw = ed.getRawOptions().minimap;
  const columns = raw?.maxColumn ?? currentEditorSettings().minimapWidth;
  const scale = raw?.scale ?? currentEditorSettings().minimapScale;
  return {
    left: info.minimap.minimapLeft,
    width: info.minimap.minimapWidth,
    height: info.height,
    columns,
    scale,
  };
}

export function CodeEditor({ paneId, docId, visible, className, onEditor }: Props) {
  const host = useRef<HTMLDivElement>(null);
  const [ed, setEd] = useState<MonacoEditor.IStandaloneCodeEditor | null>(null);
  const [monaco, setMonaco] = useState<MonacoApi | null>(null);
  const { settings } = useEditorSettings();
  const terminalFont = useTerminalFont();
  const bp = useBreakpoint();
  const compact = bp === 'phone';
  const doc = useEditor((s) => s.docs[docId]);
  const ready = doc?.state === 'ready';
  const readOnly = doc?.readOnly ?? false;
  const reveal = doc?.reveal ?? null;
  const shown = useRef<string | null>(null);
  const vimBar = useRef<HTMLDivElement>(null);
  const { t } = useTranslation();

  // Create the editor once.
  useEffect(() => {
    let disposed = false;
    let instance: MonacoEditor.IStandaloneCodeEditor | null = null;
    let unfollow: (() => void) | null = null;
    void loadMonaco().then((m) => {
      if (disposed || !host.current) return;
      instance = m.editor.create(host.current, {
        ...editorOptions(currentEditorSettings(), terminalFont, compact),
        model: null,
        theme: THEME_NAME,
      });
      unfollow = followSize(instance, host.current);
      editors.set(paneId, instance);
      addRunActions(instance, paneId);
      addRefactorActions(instance, paneId);
      addNavigationActions(instance);
      const created = instance;
      installNavigationGesture(m, created, () => navigationOptions(created));
      addAiActions(m, instance, paneId);
      installImagePaste(instance);
      installEditorMenu(m, instance);
      setMonaco(m);
      setEd(instance);
    });
    return () => {
      disposed = true;
      unfollow?.();
      if (instance) {
        const current = shown.current;
        if (current) viewStates.set(`${paneId}\n${current}`, instance.saveViewState());
        editors.delete(paneId);
        instance.dispose();
      }
    };
    // The editor lives as long as its pane; options are updated below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [paneId]);

  useEffect(() => {
    onEditor?.(ed);
  }, [ed, onEditor]);

  useInlineBlame(ed, settings.inlineBlame && ready);

  // Emmet abbreviations in HTML and CSS files (a setting for every editor).
  useEffect(() => {
    if (monaco) syncEmmet(monaco, settings.emmet);
  }, [monaco, settings.emmet]);

  // Vim key bindings, when they are on.
  const vim = settings.keymap === 'vim';
  useEffect(() => {
    const bar = vimBar.current;
    if (!ed || !vim || !bar) return;
    let off: IDisposable | null = null;
    let disposed = false;
    void enableVim(ed, bar).then((d) => {
      if (disposed) d.dispose();
      else off = d;
    });
    return () => {
      disposed = true;
      off?.dispose();
      bar.replaceChildren();
    };
  }, [ed, vim]);

  // Options follow the settings.
  useEffect(() => {
    ed?.updateOptions({ ...editorOptions(settings, terminalFont, compact), readOnly });
  }, [ed, settings, terminalFont, compact, readOnly]);

  // Show the document's model (once it is loaded).
  useEffect(() => {
    if (!ed || !ready) return;
    const model = modelOf(docId);
    if (!model || ed.getModel() === model) return;
    const prev = shown.current;
    if (prev) viewStates.set(`${paneId}\n${prev}`, ed.saveViewState());
    ed.setModel(model);
    shown.current = docId;
    const state = viewStates.get(`${paneId}\n${docId}`);
    if (state) ed.restoreViewState(state);
    if (visible && mayTakeFocus(ed)) ed.focus();
    trackCursor(ed, paneId);
  }, [ed, ready, docId, paneId, visible]);

  // Jump to a line (opened from the terminal, search results, go to definition).
  useEffect(() => {
    if (!ed || !ready || !reveal || ed.getModel() !== modelOf(docId)) return;
    const pos = { lineNumber: reveal.line, column: reveal.column };
    ed.setPosition(pos);
    ed.revealPositionInCenter(pos);
    if (mayTakeFocus(ed)) ed.focus();
    // The status bar's cursor: the cursor listener (below) may not be subscribed yet when the
    // document was ready before the editor was (it is subscribed later in the same commit).
    trackCursor(ed, paneId);
    updateDoc(docId, { reveal: null });
  }, [ed, ready, reveal, docId, paneId]);

  // Focus, cursor and auto save on focus change.
  useEffect(() => {
    if (!ed || !monaco) return;
    const subs = [
      ed.onDidFocusEditorText(() => {
        markPaneFocused(paneId);
        trackCursor(ed, paneId);
      }),
      ed.onDidChangeCursorSelection(() => trackCursor(ed, paneId)),
      // Auto save: the keyboard left the editor (for the terminal, another pane, a panel…);
      // not for the editor's own widgets (find, rename).
      ed.onDidBlurEditorWidget(() => void autoSaveAll()),
      // Double-click in a preview document keeps it open.
      ed.onMouseDown((e) => {
        if (e.event.detail >= 2 && shown.current) pinEverywhere(shown.current);
      }),
    ];
    return () => {
      for (const s of subs) s.dispose();
    };
  }, [ed, monaco, paneId]);

  return (
    <div className={cn('relative h-full min-h-0 w-full', className)}>
      <div
        ref={host}
        // (Clips the editor while a drag keeps its size, see followSize.)
        className={cn('absolute inset-x-0 top-0 overflow-hidden', vim ? 'bottom-6' : 'bottom-0')}
        data-editor-code={paneId}
        // Vim's control keys and IntelliJ's keys stay with the editor (see `editorKeeps`).
        data-vim={vim ? '' : undefined}
        data-keymap={settings.keymap === 'intellij' ? 'intellij' : undefined}
      />
      {ed && settings.minimap && !compact ? <MinimapResizer ed={ed} /> : null}
      {vim ? (
        <div
          ref={vimBar}
          aria-label={t('editor.vimStatus')}
          role="status"
          className="vim-status text-muted absolute inset-x-0 bottom-0 flex h-6 items-center gap-3 border-t border-[var(--border)] px-3 font-mono text-[12px]"
        />
      ) : null}
      {ed && monaco ? <EditorAi ed={ed} monaco={monaco} paneId={paneId} /> : null}
      {!ready ? (
        <div className="absolute inset-0 flex items-center justify-center">
          <Spinner />
        </div>
      ) : null}
    </div>
  );
}
