// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Navigation as in IntelliJ, through the file's language server:
 *
 * - **Declaration or Usages** (⌘/Ctrl+click, ⌘B/Ctrl+B, F12): from a use of a symbol to its
 *   declaration; from the declaration itself to its usages (a popup of them, or the only one
 *   directly). Several declarations (overloads the server cannot tell apart, `expect` and
 *   `actual`) are listed to choose from.
 * - **Implementation(s)** (⌘⌥/Ctrl+Alt+click, ⌘⌥B/Ctrl+Alt+B): the implementations of an
 *   interface or an abstract member; one directly, several to choose from.
 * - **Type Declaration** (⌘⇧/Ctrl+Shift+click, ⇧⌘B/Ctrl+Shift+B): the declaration of the type
 *   of what is at the cursor.
 * - **Show Usages** (⌥⌘F7/Ctrl+Alt+F7): the usages in a popup at the cursor, as the server
 *   finds them.
 *
 * Every jump can be gone back from (`history.ts`). Targets in libraries (a sources archive, a
 * decompiled class) open read-only and lead on from there.
 *
 * A server that is still getting ready (importing the project, indexing) knows nothing about
 * other files yet and answers nothing. Instead of doing nothing, the editor says so at the cursor
 * and goes there once the server is ready, unless the cursor moves, the text changes or another
 * file is shown first.
 *
 * Without a language server for the file, the editor's own features do what they can.
 */
import type { editor, IDisposable, IPosition } from 'monaco-editor';
import { create } from 'zustand';

import { errorMessage } from '@/lib/ipc';
import i18n from '@/lib/i18n';

import { relativeTo } from '../../explorer/relative';
import { parentDir } from '../../sftp/paths';
import { localPathOf } from '../fileUri';
import { fileName } from '../fileTypes';
import { libraryDocOf, revealAt } from '../documents';
import type { LanguageClient } from '../lsp/client';
import { RpcError } from '../lsp/connection';
import { libraryFileName } from '../lsp/library';
import { clientFor, openServerDocument } from '../lsp/manager';
import type * as L from '../lsp/types';
import { monacoIfLoaded } from '../monaco/loader';
import { openDoc, openInEditor } from '../open';
import type { LinePreview } from '../refactor/edits';
import { previewPlaces, type Place } from '../refactor/previews';
import { recordJump, spotOf } from './history';

/**
 * Whether `signal` was aborted. Read through a call: TypeScript would otherwise keep what an
 * earlier check found across the awaits in between, where it may have changed.
 */
export const stopped = (signal: AbortSignal): boolean => signal.aborted;

export type NavTarget = 'declaration' | 'implementation' | 'typeDeclaration';

const METHOD = {
  declaration: 'definition',
  implementation: 'implementation',
  typeDeclaration: 'typeDefinition',
} as const;

/** Monaco's own commands, for files no language server serves. */
const MONACO_COMMAND: Record<NavTarget, string> = {
  declaration: 'editor.action.revealDefinition',
  implementation: 'editor.action.goToImplementation',
  typeDeclaration: 'editor.action.goToTypeDefinition',
};

/** A place a navigation popup lists. */
export interface NavItem extends Place {
  key: string;
  /** The file's name. */
  name: string;
  /** Its folder, relative to the project (or the library it is in). */
  dir: string;
  preview: LinePreview | null;
}

/** The navigation popup: places to choose from, at a point of the screen. */
export interface NavPopup {
  /** Tells popups apart (a late result of an older search must not change a newer one). */
  id: number;
  kind: 'choose' | 'usages';
  title: string;
  x: number;
  y: number;
  items: NavItem[];
  /** More may come (a search is still running). */
  loading: boolean;
  /** Some were left out (too many). */
  cut: boolean;
  ed: editor.ICodeEditor;
  pick: (item: NavItem) => void;
  /** Shows the usages in the explorer's Usages view instead (usages popups). */
  openInView?: () => void;
  /** Called when the popup closes without a pick (stops a search still running). */
  cancel: () => void;
}

export const useNavPopup = create<{ popup: NavPopup | null }>()(() => ({ popup: null }));

/** Most places a popup lists (a symbol used everywhere is better seen in the Usages view). */
export const MAX_POPUP_ITEMS = 1_000;

let popupSeq = 0;

/** Closes the navigation popup (`id`: only if it is still that one). */
export function closeNavPopup(id?: number): void {
  const p = useNavPopup.getState().popup;
  if (!p || (id !== undefined && p.id !== id)) return;
  useNavPopup.setState({ popup: null });
}

// --- Messages at the cursor ---------------------------------------------------------------------

interface MessageController {
  showMessage: (message: string, position: IPosition) => void;
  closeMessage: () => void;
}

function messages(ed: editor.ICodeEditor): MessageController | null {
  return ed.getContribution<MessageController & editor.IEditorContribution>(
    'editor.contrib.messageController',
  );
}

/** Shows `text` in a small message at `pos` (as IntelliJ's hints at the caret). */
export function say(ed: editor.ICodeEditor, pos: IPosition, text: string): void {
  messages(ed)?.showMessage(text, pos);
}

// --- Helpers ------------------------------------------------------------------------------------

/** Where on the screen `pos` of `ed` is (below its line), for a popup. */
export function pointAt(ed: editor.ICodeEditor, pos: IPosition): { x: number; y: number } {
  const at = ed.getScrolledVisiblePosition(pos);
  const box = ed.getDomNode()?.getBoundingClientRect();
  if (!at || !box) return { x: box?.left ?? 0, y: box?.top ?? 0 };
  return { x: box.left + at.left, y: box.top + at.top + at.height };
}

const contains = (r: L.Range, pos: IPosition) => {
  const line = pos.lineNumber - 1;
  const ch = pos.column - 1;
  const afterStart = line > r.start.line || (line === r.start.line && ch >= r.start.character);
  const beforeEnd = line < r.end.line || (line === r.end.line && ch <= r.end.character);
  return afterStart && beforeEnd;
};

/** Whether server URI `uri` is the document of `model`. */
function isModel(uri: string, model: editor.ITextModel): boolean {
  const m = monacoIfLoaded();
  return m ? m.Uri.parse(uri).toString() === model.uri.toString() : false;
}

const placeKey = (p: Place) =>
  `${p.uri}:${String(p.range.start.line)}:${String(p.range.start.character)}`;

/** `places` without repeats (servers may list a place twice). */
function distinct<T extends Place>(places: T[]): T[] {
  const seen = new Set<string>();
  return places.filter((p) => {
    const k = placeKey(p);
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

/** How a place is named in a list: its file, and the folder (or library) it is in. */
function nameOf(uri: string, root: string | null): { name: string; dir: string } {
  const m = monacoIfLoaded();
  const parsed = m?.Uri.parse(uri);
  if (parsed?.scheme === 'file') {
    const path = localPathOf(parsed);
    const dir = parentDir(path) ?? '';
    return {
      name: fileName(path),
      dir: root ? relativeTo(root, dir).replace(/^\.$/, '') : dir,
    };
  }
  // jar:///…/kotlin-stdlib-sources.jar!/kotlin/text/Strings.kt: the library, then the file.
  const path = parsed?.path ?? uri;
  const [archive = '', inner = ''] = path.split('!');
  return {
    name: libraryFileName(inner || path),
    dir: [libraryFileName(archive), parentDir(inner)?.replace(/^\//, '')]
      .filter(Boolean)
      .join(' · '),
  };
}

/** The list entries of `places`, sorted by folder, file and position. */
async function itemsOf(places: Place[], root: string | null): Promise<NavItem[]> {
  const previews = await previewPlaces(places);
  return places
    .map((p, i) => ({
      ...p,
      key: placeKey(p),
      ...nameOf(p.uri, root),
      preview: previews[i] ?? null,
    }))
    .sort(
      (a, b) =>
        `${a.dir}/${a.name}`.localeCompare(`${b.dir}/${b.name}`) ||
        a.range.start.line - b.range.start.line ||
        a.range.start.character - b.range.start.character,
    );
}

/**
 * Shows `place` (in the editor pane `ed` is in), remembering where the cursor was for Back.
 * A file of this device opens as any file does; a library's file through its server.
 */
export async function jumpTo(
  ed: editor.ICodeEditor,
  client: LanguageClient | null,
  place: Place,
): Promise<boolean> {
  const m = monacoIfLoaded();
  if (!m) return false;
  const uri = m.Uri.parse(place.uri);
  const at = { line: place.range.start.line + 1, column: place.range.start.character + 1 };
  const from = spotOf(ed);
  let shown = false;
  if (uri.scheme === 'file') {
    openInEditor({ source: { type: 'local' }, path: localPathOf(uri), ...at });
    shown = true;
  } else if (client) {
    shown = await openServerDocument(client, uri, at);
  } else {
    const id = libraryDocOf(uri.toString());
    if (id) {
      openDoc(id, null);
      revealAt(id, at.line, at.column);
      shown = true;
    }
  }
  if (shown) recordJump(from);
  return shown;
}

/** Navigations running, by editor: a new one (or moving away) stops the last. */
const running = new WeakMap<editor.ICodeEditor, AbortController>();

/**
 * A new navigation in `ed` for its `model`: stops the one before, and stops itself when the
 * cursor is moved, the text changes or another file is shown.
 */
function begin(
  ed: editor.ICodeEditor,
  model: editor.ITextModel,
): {
  signal: AbortSignal;
  end: () => void;
} {
  running.get(ed)?.abort();
  const ctl = new AbortController();
  running.set(ed, ctl);
  const subs: IDisposable[] = [
    ed.onDidChangeModel(() => ctl.abort()),
    model.onDidChangeContent(() => ctl.abort()),
    ed.onDidChangeCursorPosition((e) => {
      // Moved by hand (not by the jump itself).
      if (e.source !== 'api') ctl.abort();
    }),
  ];
  ctl.signal.addEventListener('abort', () => messages(ed)?.closeMessage(), { once: true });
  return {
    signal: ctl.signal,
    end: () => {
      for (const s of subs) s.dispose();
      if (running.get(ed) === ctl) running.delete(ed);
    },
  };
}

const cancelled = (e: unknown) => e instanceof RpcError && e.code === -32800;

/**
 * Asks `ask` again once `client` is ready when it found nothing while the server was still
 * getting ready, saying so at `pos` meanwhile. `null` when stopped first.
 */
async function askWhenReady<T>(
  ed: editor.ICodeEditor,
  pos: IPosition,
  client: LanguageClient,
  signal: AbortSignal,
  found: T[],
  ask: () => Promise<T[]>,
): Promise<T[] | null> {
  if (found.length > 0 || !client.busy) return found;
  say(
    ed,
    pos,
    i18n.t('navigation.waiting', {
      server: client.server.name,
      what: client.busyWith ?? i18n.t('navigation.gettingReady'),
    }),
  );
  if (!(await client.whenIdle(signal)) || stopped(signal)) return null;
  messages(ed)?.closeMessage();
  return ask();
}

const NOT_FOUND: Record<NavTarget, string> = {
  declaration: 'navigation.noDeclaration',
  implementation: 'navigation.noImplementation',
  typeDeclaration: 'navigation.noTypeDeclaration',
};

const CHOOSE: Record<NavTarget, string> = {
  declaration: 'navigation.chooseDeclaration',
  implementation: 'navigation.chooseImplementation',
  typeDeclaration: 'navigation.chooseTypeDeclaration',
};

export interface NavigateOptions {
  /** Where to start (a click); the cursor goes there. Default: the cursor. */
  position?: IPosition;
  /** Where on the screen a popup opens (a click). Default: below the cursor. */
  point?: { x: number; y: number };
  /** The editor pane `ed` belongs to (the Usages view opens files beside it). */
  near?: string | null;
  /** Opens the explorer's Usages view for the symbol at the cursor (from a usages popup). */
  findUsages?: () => void;
}

/** Goes from the symbol at the cursor of `ed` to its `target` (see the module's description). */
export async function navigate(
  ed: editor.ICodeEditor,
  target: NavTarget,
  opts: NavigateOptions = {},
): Promise<void> {
  const model = ed.getModel();
  if (!model) return;
  if (opts.position) ed.setPosition(opts.position);
  const pos = ed.getPosition();
  if (!pos) return;
  const client = clientFor(model);
  const method = METHOD[target];
  if (!client?.supports(method)) {
    ed.trigger('termwire', MONACO_COMMAND[target], null);
    return;
  }
  const word = model.getWordAtPosition(pos)?.word ?? '';
  const { signal, end } = begin(ed, model);
  try {
    const ask = () => client.locate(method, model, pos, signal);
    const links = await askWhenReady(ed, pos, client, signal, await ask(), ask);
    if (!links || stopped(signal)) return;
    const places = distinct(
      links.map((l) => ({ uri: l.targetUri, range: l.targetSelectionRange })),
    );
    if (places.length === 0) {
      say(ed, pos, i18n.t(NOT_FOUND[target], { name: word }));
      return;
    }
    // At the declaration itself: its usages.
    if (
      target === 'declaration' &&
      places.some((p) => isModel(p.uri, model) && contains(p.range, pos))
    ) {
      end();
      await showUsages(ed, { ...opts, position: pos, fromDeclaration: true });
      return;
    }
    const [only] = places;
    if (places.length === 1 && only) {
      await jumpTo(ed, client, only);
      return;
    }
    const items = await itemsOf(places, client.root);
    if (stopped(signal)) return;
    const id = ++popupSeq;
    const point = opts.point ?? pointAt(ed, pos);
    useNavPopup.setState({
      popup: {
        id,
        kind: 'choose',
        title: i18n.t(CHOOSE[target], { name: word, count: items.length }),
        ...point,
        items,
        loading: false,
        cut: false,
        ed,
        pick: (item) => void jumpTo(ed, client, item),
        cancel: () => undefined,
      },
    });
  } catch (e) {
    if (!stopped(signal) && !cancelled(e)) say(ed, pos, errorMessage(e));
  } finally {
    end();
  }
}

/** How long a usages search may take before its popup opens (a quick one jumps directly). */
const POPUP_DELAY_MS = 250;
/** How often a popup that is filling shows what came. */
const REFRESH_MS = 120;

/**
 * Shows the usages of the symbol at the cursor of `ed` in a popup there, as the server finds
 * them. From a declaration (`fromDeclaration`, Declaration or Usages) a single usage is jumped
 * to directly, as IntelliJ does.
 */
export async function showUsages(
  ed: editor.ICodeEditor,
  opts: NavigateOptions & { fromDeclaration?: boolean } = {},
): Promise<void> {
  const model = ed.getModel();
  if (!model) return;
  if (opts.position) ed.setPosition(opts.position);
  const pos = ed.getPosition();
  if (!pos) return;
  const client = clientFor(model);
  if (!client?.caps.referencesProvider) {
    ed.trigger('termwire', 'editor.action.referenceSearch.trigger', null);
    return;
  }
  const word = model.getWordAtPosition(pos)?.word ?? '';
  const { signal, end } = begin(ed, model);
  const id = ++popupSeq;
  const point = opts.point ?? pointAt(ed, pos);
  const places = new Map<string, Place>();
  const items = new Map<string, NavItem>();
  // Changed by callbacks: in an object, so checks of them are not narrowed away.
  const state = {
    shown: false,
    cut: false,
    refreshing: null as Promise<void> | null,
    again: false,
  };

  const isHere = (p: Place) => isModel(p.uri, model) && contains(p.range, pos);
  const add = (found: L.Location[]) => {
    for (const l of found) {
      const p = { uri: l.uri, range: l.range };
      if (isHere(p)) continue;
      if (places.size >= MAX_POPUP_ITEMS) {
        state.cut = true;
        return;
      }
      places.set(placeKey(p), p);
    }
  };
  const publish = (loading: boolean) => {
    // A newer popup (another search) stays.
    const current = useNavPopup.getState().popup;
    if (current && current.id > id) return;
    useNavPopup.setState({
      popup: {
        id,
        kind: 'usages',
        title: i18n.t('navigation.usagesOf', { name: word }),
        ...point,
        items: [...items.values()].sort(
          (a, b) =>
            `${a.dir}/${a.name}`.localeCompare(`${b.dir}/${b.name}`) ||
            a.range.start.line - b.range.start.line ||
            a.range.start.character - b.range.start.character,
        ),
        loading,
        cut: state.cut,
        ed,
        pick: (item) => void jumpTo(ed, client, item),
        ...(opts.findUsages ? { openInView: opts.findUsages } : {}),
        cancel: () => running.get(ed)?.abort(),
      },
    });
  };
  /** Reads the lines of the places that came since, then shows them all. */
  const refresh = async (loading: boolean): Promise<void> => {
    if (state.refreshing) {
      state.again = true;
      return state.refreshing;
    }
    state.refreshing = (async () => {
      // Places that come while lines are read are read next, before showing.
      const more = () => state.again;
      do {
        state.again = false;
        const fresh = [...places.values()].filter((p) => !items.has(placeKey(p)));
        for (const item of await itemsOf(fresh, client.root)) items.set(item.key, item);
      } while (more());
      if (!stopped(signal)) publish(loading);
    })().finally(() => (state.refreshing = null));
    return state.refreshing;
  };

  let timer: ReturnType<typeof setTimeout> | undefined;
  let last = 0;
  const onPartial = (found: L.Location[]) => {
    add(found);
    if (!state.shown || Date.now() - last < REFRESH_MS) return;
    last = Date.now();
    void refresh(true);
  };
  try {
    timer = setTimeout(() => {
      state.shown = true;
      last = Date.now();
      void refresh(true);
    }, POPUP_DELAY_MS);
    const ask = async () => {
      const r = await client.references(model, pos, false, onPartial, signal);
      add(r);
      return [...places.values()];
    };
    const found = await askWhenReady(ed, pos, client, signal, await ask(), ask);
    clearTimeout(timer);
    if (!found || stopped(signal)) {
      closeNavPopup(id);
      return;
    }
    if (found.length === 0) {
      closeNavPopup(id);
      say(ed, pos, i18n.t('navigation.noUsages', { name: word }));
      return;
    }
    const [only] = found;
    if (found.length === 1 && only && (opts.fromDeclaration || !state.shown)) {
      closeNavPopup(id);
      await jumpTo(ed, client, only);
      return;
    }
    state.shown = true;
    await refresh(false);
  } catch (e) {
    clearTimeout(timer);
    closeNavPopup(id);
    if (!stopped(signal) && !cancelled(e)) say(ed, pos, errorMessage(e));
  } finally {
    end();
  }
}
