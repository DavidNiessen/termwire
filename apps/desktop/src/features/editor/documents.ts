// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Documents of the built-in editor: loading files into Monaco models, saving them back (in
 * their encoding, atomically, without overwriting changes made elsewhere), noticing changes on
 * disk, and closing them (asking about unsaved changes).
 */
import type { editor as MonacoEditor, IDisposable, Uri } from 'monaco-editor';
import { toast } from 'sonner';

import { askChoice, askText } from '@/components/ask';
import { commands, errorMessage, hasNativeDialogs, type FsSource, type SaveMode } from '@/lib/ipc';
import i18n from '@/lib/i18n';
import type { FileRef } from '@/stores/app';

import { containerSlug } from '../containers/model';

import { autoSaveSkip, cleanupsFor, idleDelay, savesOn, type AutoSaveTrigger } from './autoSave';
import { clearEditorConfigCache, editorConfigFor, type EditorConfig } from './editorconfig';
import {
  detectLanguage,
  fileName,
  isTextual,
  languageFor,
  viewerFor,
  type ViewerKind,
} from './fileTypes';
import { loadMonaco, monacoIfLoaded, type MonacoApi } from './monaco/loader';
import { registerExtraLanguages } from './monaco/languages';
import { currentEditorSettings } from './settings';
import { releaseFromDiffs } from './viewers/diffEditors';
import { dropAllVirtualFiles, dropVirtualFile, setVirtualFile } from './virtualFiles';
import {
  addDoc,
  docKey,
  openDocIds,
  pinEverywhere,
  removeDoc,
  removeFromPane,
  renameDoc,
  rememberRecent,
  updateDoc,
  useEditor,
  withoutDoc,
  type EditorDoc,
} from './store';

/** Largest text sent in one IPC message (the isolation hook refuses messages over 8 MiB). */
const CHUNK = 2 * 1024 * 1024;
/** Text documents larger than this are not loaded as text at all (hex view instead). */
const MAX_TEXT_MB = 64;

const models = new Map<string, MonacoEditor.ITextModel>();
/** The model version (`getAlternativeVersionId`) whose text the file holds; -1: none does. */
const savedVersion = new Map<string, number>();
/** The encoding each document's file was last read or written in (another one is unsaved). */
const diskEncoding = new Map<string, string>();
const listeners = new Map<string, IDisposable>();
const loads = new Map<string, Promise<void>>();
/** Documents that are not files, hooked up with `hookDoc`. */
const docHooks = new Map<string, DocHooks>();
let untitledCount = 0;

/** The Monaco model of a text document, if it is loaded. */
const savedListeners = new Set<(model: MonacoEditor.ITextModel) => void>();

/** Calls `listener` after a document was saved (language servers that want to know). */
export function onDocSaved(listener: (model: MonacoEditor.ITextModel) => void): IDisposable {
  savedListeners.add(listener);
  return { dispose: () => savedListeners.delete(listener) };
}

export function modelOf(docId: string): MonacoEditor.ITextModel | null {
  return models.get(docId) ?? null;
}

/** The document whose model has URI `uri` (go to definition, problems…). */
export function docOfUri(uri: Uri): string | null {
  const s = uri.toString();
  for (const [id, m] of models) if (!m.isDisposed() && m.uri.toString() === s) return id;
  return null;
}

/**
 * The id of file `ref`'s document: its key, or that of the open document whose model is the
 * same file under another spelling of its path (`c:\a.ts` from a language server for
 * `C:\a.ts`), so that a file never gets two documents (and two models for one URI).
 */
function idForRef(ref: FileRef): string {
  const id = docKey(ref);
  if (useEditor.getState().docs[id]) return id;
  const monaco = monacoIfLoaded();
  if (!monaco) return id;
  return docOfUri(uriFor(monaco, ref, fileName(ref.path))) ?? id;
}

function remotePath(path: string): string {
  return path.startsWith('/') ? path : `/${path}`;
}

/**
 * A model URI per file: `file:` for this device (what language servers expect), `twremote:`
 * with the source in the authority for hosts and sessions, `untitled:` for new files.
 */
export function uriFor(monaco: MonacoApi, ref: FileRef | null, name: string): Uri {
  if (!ref) return monaco.Uri.from({ scheme: 'untitled', path: `/${name}` });
  if (ref.source.type === 'local') return monaco.Uri.file(ref.path);
  const authority =
    ref.source.type === 'remote'
      ? `host-${ref.source.hostId}`
      : ref.source.type === 'container'
        ? `container-${containerSlug(ref.source)}`
        : `session-${ref.source.sessionId}`;
  return monaco.Uri.from({ scheme: 'twremote', authority, path: remotePath(ref.path) });
}

function knownLanguages(monaco: MonacoApi): Set<string> {
  return new Set(monaco.languages.getLanguages().map((l) => l.id));
}

function freshDoc(id: string, ref: FileRef | null, name: string, viewer: ViewerKind): EditorDoc {
  return {
    id,
    ref,
    name,
    viewer,
    diff: null,
    merge: null,
    pull: null,
    newPull: null,
    language: languageFor(name),
    state: 'loading',
    error: null,
    dirty: false,
    saving: false,
    version: null,
    encoding: 'utf8',
    eol: 'LF',
    readOnly: false,
    binary: false,
    tooLarge: false,
    size: null,
    changedOnDisk: false,
    deleted: false,
    reveal: null,
  };
}

/** Whether document `id` (with `model`) differs from its file: in its text or its encoding. */
function isDirty(id: string, model: MonacoEditor.ITextModel): boolean {
  if (model.getAlternativeVersionId() !== savedVersion.get(id)) return true;
  const disk = diskEncoding.get(id);
  return disk !== undefined && useEditor.getState().docs[id]?.encoding !== disk;
}

/** Updates the unsaved mark of document `id`; one with changes is pinned and auto saved. */
function refreshDirty(id: string, model: MonacoEditor.ITextModel): void {
  const dirty = isDirty(id, model);
  const doc = useEditor.getState().docs[id];
  if (doc && doc.dirty !== dirty) updateDoc(id, { dirty });
  if (dirty) {
    pinEverywhere(id);
    scheduleAutoSave(id);
  }
}

function trackDirty(id: string, model: MonacoEditor.ITextModel): void {
  listeners.get(id)?.dispose();
  savedVersion.set(id, model.getAlternativeVersionId());
  listeners.set(
    id,
    model.onDidChangeContent(() => refreshDirty(id, model)),
  );
}

/**
 * Creates (or refills) the model of document `id` with `text`. With `unsaved`, the text is not
 * what the file holds (it stays marked unsaved until it is saved).
 */
async function fillModel(
  id: string,
  text: string,
  language: string,
  unsaved = false,
): Promise<void> {
  const monaco = await loadMonaco();
  registerExtraLanguages(monaco);
  const doc = useEditor.getState().docs[id];
  if (!doc) return;
  const known = knownLanguages(monaco);
  const lang = known.has(language) ? language : 'plaintext';
  let model = models.get(id);
  if (model && !model.isDisposed()) {
    // Reload: one undoable edit, so the cursor and undo history survive.
    model.pushEditOperations([], [{ range: model.getFullModelRange(), text }], () => null);
    monaco.editor.setModelLanguage(model, lang);
  } else {
    // Snapshots (a file's committed version) get a URI of their own: several can share a name.
    // A library's source keeps the URI its language server gave it (`jar:…`), so the server
    // knows it when asked about it (go to definition from there).
    const uri = id.startsWith('snapshot:')
      ? monaco.Uri.from({ scheme: 'twsnapshot', path: `/${id.slice(9)}/${doc.name}` })
      : id.startsWith(LIBRARY_PREFIX)
        ? monaco.Uri.parse(id.slice(LIBRARY_PREFIX.length))
        : uriFor(monaco, doc.ref, doc.name);
    const other = monaco.editor.getModel(uri);
    if (other) {
      // Never take another document's model away (its text, unsaved changes and all).
      const owner = docOfUri(uri);
      if (owner !== null && owner !== id) throw new Error(i18n.t('editor.openElsewhere'));
      other.dispose();
    }
    model = monaco.editor.createModel(text, lang, uri);
    models.set(id, model);
  }
  const settings = currentEditorSettings();
  if (settings.detectIndentation) {
    model.detectIndentation(settings.insertSpaces, settings.tabSize);
  } else {
    model.updateOptions({ tabSize: settings.tabSize, insertSpaces: settings.insertSpaces });
  }
  trackDirty(id, model);
  if (unsaved) savedVersion.set(id, -1);
  updateDoc(id, { language: lang, eol: model.getEOL() === '\r\n' ? 'CRLF' : 'LF' });
  updateDoc(id, { dirty: isDirty(id, model) });
  if (unsaved) scheduleAutoSave(id);
}

async function loadText(id: string, ref: FileRef): Promise<void> {
  const settings = currentEditorSettings();
  const file = await commands.fsReadText(ref.source, ref.path, MAX_TEXT_MB * 1024 * 1024);
  const base = {
    version: file.version,
    encoding: file.encoding,
    size: file.size,
    binary: file.binary,
    tooLarge: file.tooLarge,
    changedOnDisk: false,
    deleted: false,
    error: null,
  };
  if (file.text === null) {
    // Binary: the hex view reads it in pieces; too large text: the log view does.
    const viewer = file.binary || !file.tooLarge ? 'hex' : 'log';
    updateDoc(id, { ...base, viewer, readOnly: true, state: 'ready' });
    return;
  }
  const monaco = await loadMonaco();
  registerExtraLanguages(monaco);
  const language = detectLanguage(ref.path, file.text, knownLanguages(monaco));
  diskEncoding.set(id, file.encoding);
  updateDoc(id, { encoding: file.encoding });
  await fillModel(id, file.text, language);
  updateDoc(id, {
    ...base,
    readOnly: (file.size ?? 0) > settings.largeFileMb * 1024 * 1024,
    state: 'ready',
  });
  void applyEditorConfig(id, ref);
}

/** EditorConfig settings of open documents (see `editorconfig.ts`). */
const docConfigs = new Map<string, EditorConfig>();

/** Applies the `.editorconfig` files around document `id`'s file to its model. */
async function applyEditorConfig(id: string, ref: FileRef): Promise<void> {
  const config = await editorConfigFor(ref.source, ref.path);
  const model = models.get(id);
  if (!model || model.isDisposed()) return;
  docConfigs.set(id, config);
  const options: MonacoEditor.ITextModelUpdateOptions = {};
  if (config.indentStyle) options.insertSpaces = config.indentStyle === 'space';
  const size = config.indentSize ?? config.tabWidth;
  if (size) {
    options.indentSize = size;
    options.tabSize = config.tabWidth ?? size;
  }
  if (Object.keys(options).length > 0) model.updateOptions(options);
  // Line endings only decide for empty files: an existing file keeps its own.
  const monaco = monacoIfLoaded();
  if (config.endOfLine && monaco && model.getValueLength() === 0) {
    // Not an edit of the user's: a clean document stays clean (no dirty mark, no auto save).
    const clean = !useEditor.getState().docs[id]?.dirty;
    if (clean) listeners.get(id)?.dispose();
    model.setEOL(
      config.endOfLine === 'crlf'
        ? monaco.editor.EndOfLineSequence.CRLF
        : monaco.editor.EndOfLineSequence.LF,
    );
    if (clean) trackDirty(id, model);
    updateDoc(id, { eol: config.endOfLine === 'crlf' ? 'CRLF' : 'LF' });
  } else {
    updateDoc(id, {});
  }
}

async function loadMeta(id: string, ref: FileRef): Promise<void> {
  const e = await commands.fsStat(ref.source, ref.path);
  updateDoc(id, {
    size: e.size,
    version: `${String(e.size ?? 0)}:${String(e.modified ?? 0)}`,
    readOnly: true,
    state: 'ready',
    changedOnDisk: false,
    deleted: false,
    error: null,
  });
}

function load(id: string): Promise<void> {
  const running = loads.get(id);
  if (running) return running;
  const doc = useEditor.getState().docs[id];
  if (!doc?.ref) return Promise.resolve();
  const ref = doc.ref;
  const textual = isTextual(doc.viewer);
  // Read again: an auto save that failed may work now.
  autoSavePaused.delete(id);
  const p = (textual ? loadText(id, ref) : loadMeta(id, ref))
    .catch((e: unknown) => {
      updateDoc(id, { state: 'error', error: errorMessage(e) });
    })
    .finally(() => loads.delete(id));
  loads.set(id, p);
  return p;
}

/**
 * The document for file `ref`, created (and loading) if it is not open yet. `viewer` forces a
 * viewer (e.g. `text` for "open as text"); `lazy` waits with reading the file until the
 * document is shown (restored tabs).
 */
export function ensureDoc(ref: FileRef, viewer?: ViewerKind, lazy = false): string {
  const id = idForRef(ref);
  const existing = useEditor.getState().docs[id];
  if (existing) {
    if (viewer && existing.viewer !== viewer) switchViewer(id, viewer);
    return id;
  }
  const name = fileName(ref.path);
  addDoc(freshDoc(id, ref, name, viewer ?? viewerFor(name)));
  if (!lazy) {
    rememberRecent(ref);
    void load(id);
  }
  return id;
}

/**
 * Resolves once document `id` has been read (or failed to be), starting to read it if it was
 * opened lazily. The first text document also waits for the code editor itself to load.
 */
export function whenLoaded(id: string): Promise<void> {
  const doc = useEditor.getState().docs[id];
  if (doc?.state !== 'loading') return Promise.resolve();
  return loads.get(id) ?? load(id);
}

/** Starts reading a document that was opened lazily, once it is shown. */
export function ensureLoaded(id: string): void {
  const doc = useEditor.getState().docs[id];
  if (!doc?.ref || doc.state !== 'loading' || loads.has(id) || models.has(id)) return;
  void load(id);
}

/** A new, empty, unsaved document. */
export function newUntitled(language = 'plaintext', text = ''): string {
  untitledCount += 1;
  const name = i18n.t('editor.untitled', { n: untitledCount });
  const id = `untitled:${String(untitledCount)}`;
  addDoc({ ...freshDoc(id, null, name, 'text'), language, state: 'loading' });
  void fillModel(id, text, language, text.length > 0).then(() => {
    updateDoc(id, { state: 'ready' });
  });
  return id;
}

let snapshotCount = 0;

/**
 * A read-only document with fixed text that belongs to no file (a file as committed or
 * staged in git), named `name`, in `language`.
 */
export function newSnapshot(
  name: string,
  text: string,
  language: string,
  viewer: 'text' | 'markdown' | 'table' = 'text',
): string {
  snapshotCount += 1;
  const id = `snapshot:${String(snapshotCount)}`;
  addDoc({ ...freshDoc(id, null, name, viewer), language, readOnly: true });
  void fillModel(id, text, language).then(() => updateDoc(id, { state: 'ready', readOnly: true }));
  return id;
}

/** The language of text from a file named `path`: by name, refined by the content. */
export async function languageOfText(path: string, text: string): Promise<string> {
  const monaco = await loadMonaco();
  registerExtraLanguages(monaco);
  return detectLanguage(path, text, knownLanguages(monaco));
}

const LIBRARY_PREFIX = 'library:';

/**
 * The document of a library's source that a language server serves as `uri` (as Monaco writes
 * it), if open.
 */
export function libraryDocOf(uri: string): string | null {
  const id = `${LIBRARY_PREFIX}${uri}`;
  return useEditor.getState().docs[id] ? id : null;
}

/**
 * A read-only document with the text of `uri`, a file inside a library (`jar:…!/a/B.kt`, a
 * decompiled class) that a language server serves; the same one each time it is asked for.
 * Its model has `uri` as its URI; `uri` is as Monaco writes it (`Uri.toString()`).
 */
export async function libraryDoc(
  uri: string,
  name: string,
  text: string,
  language: string,
): Promise<string> {
  const id = `${LIBRARY_PREFIX}${uri}`;
  if (useEditor.getState().docs[id]) return id;
  addDoc({ ...freshDoc(id, null, name, 'text'), language, readOnly: true });
  await fillModel(id, text, language);
  updateDoc(id, { state: 'ready', readOnly: true });
  return id;
}

/** Shows library document `id` with new text (its server says it changed). */
export function refillLibraryDoc(id: string, text: string): void {
  const model = models.get(id);
  if (!model || model.isDisposed() || model.getValue() === text) return;
  model.setValue(text);
}

let virtualCount = 0;

/**
 * A read-only document that shows `bytes` belonging to no file (an archive's entry) in
 * `viewer` (image, audio, video, PDF or hex), named `name`.
 */
export function newVirtualDoc(name: string, viewer: ViewerKind, bytes: Uint8Array): string {
  virtualCount += 1;
  const id = `virtual:${String(virtualCount)}`;
  setVirtualFile(id, bytes);
  addDoc({
    ...freshDoc(id, null, name, viewer),
    state: 'ready',
    readOnly: true,
    binary: viewer === 'hex',
    size: bytes.length,
    version: `${String(bytes.length)}:0`,
  });
  return id;
}

/** Shows a document with another viewer (CSV as text, SVG source…), loading what it needs. */
export function switchViewer(id: string, viewer: ViewerKind): void {
  const doc = useEditor.getState().docs[id];
  if (!doc || doc.viewer === viewer) return;
  const needsText = isTextual(viewer);
  updateDoc(id, { viewer });
  if (needsText && !models.has(id) && doc.ref && !doc.binary && !doc.tooLarge) {
    updateDoc(id, { state: 'loading' });
    void load(id);
  }
}

/** Sets where the cursor goes once the document is shown. */
export function revealAt(id: string, line: number, column = 1): void {
  updateDoc(id, { reveal: { line: Math.max(1, line), column: Math.max(1, column) } });
}

// --- Saving -----------------------------------------------------------------------------------

const autoSaveTimers = new Map<string, ReturnType<typeof setTimeout>>();
/** Documents whose last auto save failed (or that need `sudo`): only explicit saves now. */
const autoSavePaused = new Set<string>();
/** Auto saves being written, by document. */
const autoSaving = new Map<string, Promise<boolean>>();

function clearAutoSaveTimer(id: string): void {
  const t = autoSaveTimers.get(id);
  if (t) clearTimeout(t);
  autoSaveTimers.delete(id);
}

/** Saves document `id` once typing pauses (auto save after a delay). */
function scheduleAutoSave(id: string): void {
  const s = currentEditorSettings();
  if (!savesOn(s.autoSave, 'idle')) return;
  const doc = useEditor.getState().docs[id];
  if (!doc?.ref) return;
  clearAutoSaveTimer(id);
  autoSaveTimers.set(
    id,
    setTimeout(
      () => {
        autoSaveTimers.delete(id);
        // Still writing the previous save (a slow server): try again after another pause.
        if (useEditor.getState().docs[id]?.saving) scheduleAutoSave(id);
        else void autoSaveDoc(id, 'idle');
      },
      idleDelay(s.autoSaveDelay, doc.ref.source.type !== 'local'),
    ),
  );
}

/** Whether document `id` would be auto saved now (see `autoSave.ts`). */
export function mayAutoSave(id: string): boolean {
  const doc = useEditor.getState().docs[id];
  if (!doc) return false;
  return (
    autoSaveSkip(doc, {
      hasModel: models.has(id) && !loads.has(id),
      binaryEditor: binaryEncoders.has(id),
      paused: autoSavePaused.has(id),
    }) === null
  );
}

/**
 * Auto saves document `id` if the settings save on `trigger` and it may be saved. Resolves
 * `true` once it is saved.
 */
export async function autoSaveDoc(id: string, trigger: AutoSaveTrigger): Promise<boolean> {
  if (!savesOn(currentEditorSettings().autoSave, trigger)) return false;
  // An auto save is being written: wait for it (closing right after typing), then see.
  await autoSaving.get(id);
  if (!mayAutoSave(id)) return false;
  clearAutoSaveTimer(id);
  const saving = saveDoc(id, { quiet: true, auto: trigger }).finally(() => {
    if (autoSaving.get(id) === saving) autoSaving.delete(id);
  });
  autoSaving.set(id, saving);
  return saving;
}

/** Auto saves the documents `ids` that may be (leaving them: see `autoSaveDoc`). */
export async function autoSaveDocs(
  ids: Iterable<string>,
  trigger: AutoSaveTrigger = 'focus',
): Promise<void> {
  await Promise.all([...new Set(ids)].map((id) => autoSaveDoc(id, trigger)));
}

/**
 * Auto saves every open document that may be (the window lost focus, something runs, the
 * vault locks). With `timeoutMs`, stops waiting after that long (a server that does not
 * answer must not hold up a lock).
 */
export async function autoSaveAll(
  trigger: AutoSaveTrigger = 'focus',
  timeoutMs?: number,
): Promise<void> {
  const all = autoSaveDocs(Object.keys(useEditor.getState().docs), trigger);
  if (timeoutMs === undefined) return all;
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([
    all,
    new Promise<void>((resolve) => {
      timer = setTimeout(resolve, timeoutMs);
    }),
  ]);
  clearTimeout(timer);
}

/** The lines (1-based) that have a cursor in an editor showing `model`. */
function cursorLines(model: MonacoEditor.ITextModel): Set<number> {
  const lines = new Set<number>();
  for (const ed of monacoIfLoaded()?.editor.getEditors() ?? []) {
    if (ed.getModel() !== model) continue;
    for (const sel of ed.getSelections() ?? []) lines.add(sel.positionLineNumber);
  }
  return lines;
}

/**
 * Applies the on-save clean-ups of the settings (formatting, whitespace, final newline); auto
 * saves apply fewer (see `cleanupsFor`).
 */
async function beforeSave(
  model: MonacoEditor.ITextModel,
  id: string,
  auto: AutoSaveTrigger | null,
): Promise<void> {
  const settings = currentEditorSettings();
  // `.editorconfig` wins over the settings.
  const config = docConfigs.get(id);
  const s = cleanupsFor(
    auto,
    {
      formatOnSave: settings.formatOnSave,
      trimTrailingWhitespace: config?.trimTrailingWhitespace ?? settings.trimTrailingWhitespace,
      insertFinalNewline: config?.insertFinalNewline ?? settings.insertFinalNewline,
    },
    auto ? cursorLines(model) : new Set(),
  );
  const monaco = monacoIfLoaded();
  if (!monaco) return;
  if (s.format) {
    const ed = monaco.editor.getEditors().find((e) => e.getModel() === model);
    const action = ed?.getAction('editor.action.formatDocument');
    if (action?.isSupported()) {
      try {
        await action.run();
      } catch {
        // No formatter for this language: save as it is.
      }
    }
  }
  const edits: MonacoEditor.IIdentifiedSingleEditOperation[] = [];
  if (s.trimWhitespace) {
    for (let line = 1; line <= model.getLineCount(); line++) {
      if (s.keepLines.has(line)) continue;
      const text = model.getLineContent(line);
      const trimmed = text.replace(/[ \t]+$/, '');
      if (trimmed.length !== text.length)
        edits.push({
          range: new monaco.Range(line, trimmed.length + 1, line, text.length + 1),
          text: '',
        });
    }
  }
  if (s.finalNewline) {
    const last = model.getLineCount();
    if (model.getLineContent(last).length > 0 && !s.keepLines.has(last))
      edits.push({
        range: new monaco.Range(
          last,
          model.getLineMaxColumn(last),
          last,
          model.getLineMaxColumn(last),
        ),
        text: model.getEOL(),
      });
  }
  if (edits.length > 0) model.pushEditOperations([], edits, () => null);
}

/** Sends `text` to the core in pieces if it is larger than one IPC message. */
async function stage(text: string): Promise<{ staged: string | null; rest: string }> {
  if (text.length <= CHUNK) return { staged: null, rest: text };
  let stageId: string | null = null;
  let i = 0;
  for (; i + CHUNK < text.length; i += CHUNK)
    stageId = await commands.fsStageText(stageId, text.slice(i, i + CHUNK));
  return { staged: stageId, rest: text.slice(i) };
}

/**
 * Writes `text` to the file `ref` in `encoding` (in pieces when large), without a document: a
 * refactoring changing files that are not open. The core's answer.
 */
export async function writeText(ref: FileRef, text: string, encoding: string, mode: SaveMode) {
  const { staged, rest } = await stage(text);
  return commands.fsWriteText({
    source: ref.source,
    path: ref.path,
    text: rest,
    encoding,
    mode,
    staged,
  });
}

/** Writes `bytes` to the file `ref` (in pieces when large); the core's answer. */
export async function writeBytes(ref: FileRef, bytes: Uint8Array, mode: SaveMode) {
  const { staged, rest } = await stage(toBase64(bytes));
  return commands.fsWriteText({
    source: ref.source,
    path: ref.path,
    text: rest,
    encoding: 'base64',
    mode,
    staged,
  });
}

/** Where to save a document, and whether the system's save dialog asked about replacing it. */
interface SaveTarget {
  path: string;
  /** The system's save dialog chose it: it has asked about replacing a file already there. */
  asked: boolean;
}

/** Asks where to save a document (local: the system's save dialog; remote: a path). */
async function askSaveTarget(
  name: string,
  source: FsSource,
  dir: string | null,
): Promise<SaveTarget | null> {
  if (source.type === 'local' && hasNativeDialogs()) {
    try {
      const { save } = await import('@tauri-apps/plugin-dialog');
      const picked = await save({
        title: i18n.t('editor.saveAs'),
        defaultPath: dir ? `${dir}/${name}` : name,
      });
      return picked ? { path: picked, asked: true } : null;
    } catch {
      // No native dialog (browser mock): ask for the path instead.
    }
  }
  const p = await askText({
    title: i18n.t('editor.saveAs'),
    label: i18n.t('editor.savePath'),
    initial: dir ? `${dir.replace(/[\\/]+$/, '')}/${name}` : name,
    confirm: i18n.t('common.save'),
  });
  return p?.trim() ? { path: p.trim(), asked: false } : null;
}

/** Asks where to save a document (local: the system's save dialog; remote: a path). */
export async function askSavePath(
  name: string,
  source: FsSource,
  dir: string | null,
): Promise<string | null> {
  return (await askSaveTarget(name, source, dir))?.path ?? null;
}

/**
 * Writes with `write` in `mode`. A new file (Save as to a path that was typed in) that exists
 * already is only replaced once the user agrees; resolves `null` when they do not.
 */
async function writeAsking<T>(
  path: string,
  mode: SaveMode,
  write: (mode: SaveMode) => Promise<T>,
): Promise<T | null> {
  try {
    return await write(mode);
  } catch (e) {
    if (mode.type !== 'new' || (e as { code?: string } | null)?.code !== 'conflict') throw e;
    const answer = await askChoice({
      title: i18n.t('editor.replaceExisting'),
      description: path,
      choices: [{ value: 'overwrite', label: i18n.t('editor.overwrite'), variant: 'danger' }],
    });
    if (answer !== 'overwrite') return null;
    return write({ type: 'overwrite' });
  }
}

export interface SaveOptions {
  /** Overwrite even if the file changed on disk. */
  force?: boolean;
  /** Ask for a new location ("Save as"). */
  saveAs?: boolean;
  /** No toast on success (auto save). */
  quiet?: boolean;
  /**
   * An auto save, and what started it: fewer clean-ups (see `cleanupsFor`), and a failure
   * pauses auto save for the document until an explicit save.
   */
  auto?: AutoSaveTrigger;
  /** Folder to suggest for a new file, and its source. */
  where?: FileRef | null;
}

/** The encoded content of an edited binary document, as of when it was encoded. */
export interface BinaryContent {
  bytes: Uint8Array;
  /**
   * Called once `bytes` are the document's file, at `version`. Returns whether the document
   * has edits made since it was encoded (it stays unsaved then).
   */
  saved: (version: string) => boolean;
}

/** Encodes an edited binary document (an image) for the file at `path`. */
export type BinaryEncoder = (path: string) => Promise<BinaryContent>;

const binaryEncoders = new Map<string, BinaryEncoder>();

/**
 * Lets `saveDoc` save document `id` from binary content (the image editor). Returns the
 * function that takes it back.
 */
export function registerBinaryEncoder(id: string, encode: BinaryEncoder): () => void {
  binaryEncoders.set(id, encode);
  return () => {
    if (binaryEncoders.get(id) === encode) binaryEncoders.delete(id);
  };
}

function toBase64(bytes: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000)
    bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

/**
 * Where a save writes: the document's file, or (Save as, or a document without one) a file to
 * ask for; with the mode to write it in. `null` when no file was chosen.
 */
async function saveTarget(
  doc: EditorDoc,
  opts: SaveOptions,
): Promise<{ ref: FileRef; mode: SaveMode } | null> {
  const mode: SaveMode =
    opts.force || !doc.version
      ? { type: 'overwrite' }
      : { type: 'unchanged', version: doc.version };
  if (doc.ref && !opts.saveAs) return { ref: doc.ref, mode };
  const source = doc.ref?.source ?? opts.where?.source ?? { type: 'local' as const };
  const dir = doc.ref ? doc.ref.path.replace(/[\\/][^\\/]*$/, '') : (opts.where?.path ?? null);
  const target = await askSaveTarget(doc.name, source, dir);
  if (!target) return null;
  const ref = { source, path: target.path };
  // Another file than the document's own is replaced only if the user said so.
  const replace = target.asked || idForRef(ref) === doc.id;
  return { ref, mode: replace ? { type: 'overwrite' } : { type: 'new' } };
}

/** Saves a binary document (see [`registerBinaryEncoder`]). */
async function saveBinary(
  doc: EditorDoc,
  encode: BinaryEncoder,
  opts: SaveOptions,
): Promise<boolean> {
  const target = await saveTarget(doc, opts);
  if (!target) return false;
  const { ref } = target;
  let { mode } = target;
  updateDoc(doc.id, { saving: true });
  try {
    if (mode.type === 'unchanged') {
      // Viewer documents know their file's version as `size:millis` (from its listing); the
      // core checks its own exact one. Ask for that and compare here.
      const expected = mode.version;
      const now = await commands.fsReadText(ref.source, ref.path, 0).catch(() => null);
      if (!now) {
        mode = { type: 'new' };
      } else if (sameStamp(expected, now.version)) {
        mode = { type: 'unchanged', version: now.version };
      } else {
        updateDoc(doc.id, { saving: false, changedOnDisk: true });
        toast.error(i18n.t('editor.conflict', { name: doc.name }));
        return false;
      }
    }
    const content = await encode(ref.path);
    const saved = await writeAsking(ref.path, mode, (m) => writeBytes(ref, content.bytes, m));
    if (!saved) {
      updateDoc(doc.id, { saving: false });
      return false;
    }
    if (idForRef(ref) === doc.id) {
      // Edits made while it was written are still unsaved.
      const dirty = doc.id in useEditor.getState().docs && content.saved(saved.version);
      updateDoc(doc.id, {
        saving: false,
        dirty,
        version: saved.version,
        size: saved.size,
        changedOnDisk: false,
        deleted: false,
      });
    } else {
      // Saved under another name: the original file keeps its content; show the new one.
      updateDoc(doc.id, { saving: false });
      ensureDoc(ref);
      rememberRecent(ref);
      savedAs.forEach((l) => l(doc.id, idForRef(ref)));
    }
    if (!opts.quiet) toast.success(i18n.t('editor.saved', { name: fileName(ref.path) }));
    return true;
  } catch (e) {
    updateDoc(doc.id, { saving: false });
    const code = (e as { code?: string } | null)?.code;
    if (code === 'conflict' && mode.type === 'unchanged') {
      updateDoc(doc.id, { changedOnDisk: true });
      toast.error(i18n.t('editor.conflict', { name: doc.name }));
    } else {
      toast.error(i18n.t('editor.saveFailed', { name: doc.name, error: errorMessage(e) }));
    }
    return false;
  }
}

const savedAs = new Set<(from: string, to: string) => void>();

/** Calls `listener` when a binary document was saved under another name (from, to ids). */
export function onSavedAs(listener: (from: string, to: string) => void): () => void {
  savedAs.add(listener);
  return () => savedAs.delete(listener);
}

/** Saves a document. Resolves `true` once it is saved. */
export async function saveDoc(id: string, opts: SaveOptions = {}): Promise<boolean> {
  const own = docHooks.get(id)?.save;
  if (own) return own();
  const doc = useEditor.getState().docs[id];
  const encode = binaryEncoders.get(id);
  if (doc && encode && !doc.saving) return saveBinary(doc, encode, opts);
  const model = models.get(id);
  if (!doc || !model || doc.saving) return false;
  // This save covers the pause auto save was waiting for.
  clearAutoSaveTimer(id);
  const target = await saveTarget(doc, opts);
  if (!target) return false;
  const { ref, mode } = target;
  /** The document still has this model (it was not closed or reloaded meanwhile). */
  const alive = () => models.get(id) === model && !model.isDisposed();
  updateDoc(id, { saving: true });
  try {
    await beforeSave(model, id, opts.auto ?? null);
    if (!alive()) {
      updateDoc(id, { saving: false });
      return false;
    }
    // What is written: the text and encoding as of now (typing goes on while it is written).
    const text = model.getValue();
    const altVersion = model.getAlternativeVersionId();
    const encoding = useEditor.getState().docs[id]?.encoding ?? doc.encoding;
    const saved = await writeAsking(ref.path, mode, (m) => writeText(ref, text, encoding, m));
    if (!saved) {
      updateDoc(id, { saving: false });
      return false;
    }
    if (fileName(ref.path) === '.editorconfig') clearEditorConfigCache();
    if (!opts.quiet) toast.success(i18n.t('editor.saved', { name: fileName(ref.path) }));
    // Closed while it was written: nothing left to mark saved.
    if (!alive()) return true;
    autoSavePaused.delete(id);
    for (const listener of savedListeners) listener(model);
    const patch = {
      saving: false,
      version: saved.version,
      size: saved.size,
      changedOnDisk: false,
      deleted: false,
    };
    const newId = idForRef(ref);
    if (newId !== id) {
      // A new name: the document moves to its new identity (and model URI), unsaved if it
      // was changed while it was written.
      const changed =
        model.getAlternativeVersionId() !== altVersion ||
        useEditor.getState().docs[id]?.encoding !== encoding;
      await rekeyDoc(id, ref, patch, doc.ref ? doc.language : languageFor(fileName(ref.path)), {
        unsaved: changed,
        encoding,
      });
    } else {
      savedVersion.set(id, altVersion);
      diskEncoding.set(id, encoding);
      updateDoc(id, patch);
      refreshDirty(id, model);
    }
    return true;
  } catch (e) {
    updateDoc(id, { saving: false });
    const code = (e as { code?: string } | null)?.code;
    // A failed save says so once: auto save then waits for an explicit save that works.
    autoSavePaused.add(id);
    const paused = opts.auto ? { description: i18n.t('editor.autoSavePaused') } : {};
    if (code === 'conflict' && mode.type === 'unchanged') {
      updateDoc(id, { changedOnDisk: true });
      toast.error(i18n.t('editor.conflict', { name: doc.name }));
    } else if (isPermissionDenied(e) && ref === doc.ref && !opts.saveAs) {
      // Not allowed to write it: offer to write it as root, through `sudo` in a terminal.
      toast.error(i18n.t('editor.saveFailed', { name: doc.name, error: errorMessage(e) }), {
        ...paused,
        action: {
          label: i18n.t('editor.saveWithSudo'),
          onClick: () => void import('./sudoSave').then((m) => m.saveWithSudo(id)),
        },
      });
    } else {
      toast.error(i18n.t('editor.saveFailed', { name: doc.name, error: errorMessage(e) }), paused);
    }
    return false;
  }
}

/**
 * Gives text document `id` the identity of file `ref` (another path): its tabs, model (with its
 * text, unsaved changes included) and name follow, with `patch` applied and language `language`.
 * `unsaved`: its text is not what the file holds; `encoding`: the file's encoding (by default
 * that of the file it had).
 */
async function rekeyDoc(
  id: string,
  ref: FileRef,
  patch: Partial<EditorDoc>,
  language: string,
  { unsaved, encoding = diskEncoding.get(id) }: { unsaved: boolean; encoding?: string },
): Promise<string> {
  const doc = useEditor.getState().docs[id];
  const model = models.get(id);
  const newId = idForRef(ref);
  if (!doc || !model || model.isDisposed() || newId === id) return id;
  const name = fileName(ref.path);
  const text = model.getValue();
  const viewer = viewerFor(name);
  renameDoc(id, {
    ...doc,
    ...patch,
    id: newId,
    ref,
    name,
    viewer: viewer === 'markdown' || viewer === 'notebook' ? viewer : 'text',
  });
  // (The model's URI is the file's: the new one needs a model of its own, with a new history.)
  disposeModel(id);
  if (encoding !== undefined) diskEncoding.set(newId, encoding);
  await fillModel(newId, text, language, unsaved);
  rememberRecent(ref);
  return newId;
}

/**
 * Makes the open document of file `from` (if any) follow it to `to` after it was moved or
 * renamed on disk (by a refactoring). A new file extension brings its language. Changes it has
 * that are not saved (the refactoring's own edits too) stay unsaved. Resolves the document's id
 * then (or `null` when the file was not open).
 */
export async function followMove(from: FileRef, to: FileRef): Promise<string | null> {
  const id = idForRef(from);
  const doc = useEditor.getState().docs[id];
  const model = models.get(id);
  if (!doc || !model || model.isDisposed()) return null;
  const sameKind = languageFor(fileName(from.path)) === languageFor(fileName(to.path));
  const unsaved = model.getAlternativeVersionId() !== savedVersion.get(id);
  return rekeyDoc(id, to, {}, sameKind ? doc.language : languageFor(fileName(to.path)), {
    unsaved,
  });
}

/** Whether a save failed because the file (or its folder) may not be written. */
export function isPermissionDenied(e: unknown): boolean {
  const message = errorMessage(e);
  // Unix errors start with it; Windows says it within the message ("Access is denied. (os error 5)").
  return /^permission denied\b/i.test(message) || /\baccess is denied\b/i.test(message);
}

/**
 * Records that document `id` was saved some other way (with `sudo`): its text as of model
 * version `altVersion` is now the file, in `encoding`, at `version`.
 */
export function markSaved(
  id: string,
  altVersion: number,
  encoding: string,
  version: string,
  size: number,
): void {
  const model = models.get(id);
  if (!model || model.isDisposed()) return;
  savedVersion.set(id, altVersion);
  diskEncoding.set(id, encoding);
  // It takes `sudo` to write: auto save would only fail.
  autoSavePaused.add(id);
  updateDoc(id, { version, size, changedOnDisk: false, deleted: false });
  updateDoc(id, { dirty: isDirty(id, model) });
}

/**
 * Sets the encoding document `id` is saved in. It is unsaved while that is not its file's
 * encoding (and auto saved like a change of its text).
 */
export function setDocEncoding(id: string, encoding: string): void {
  const doc = useEditor.getState().docs[id];
  if (!doc || doc.encoding === encoding) return;
  updateDoc(id, { encoding });
  const model = models.get(id);
  if (model && !model.isDisposed()) refreshDirty(id, model);
}

/** Saves every unsaved document that is open. */
export async function saveAll(): Promise<void> {
  for (const id of openDocIds()) {
    const d = useEditor.getState().docs[id];
    if (d?.dirty) await saveDoc(id);
  }
}

/** Reads the file again, dropping unsaved changes. */
export async function reloadDoc(id: string): Promise<void> {
  const doc = useEditor.getState().docs[id];
  if (!doc?.ref) return;
  updateDoc(id, { state: models.has(id) ? 'ready' : 'loading', changedOnDisk: false });
  await load(id);
}

// --- Changes on disk --------------------------------------------------------------------------

/**
 * Checks whether the files of documents `ids` changed on disk. Unmodified documents reload
 * silently; documents with unsaved changes get a notice (keep / reload / compare).
 */
export async function checkOnDisk(ids: Iterable<string>): Promise<void> {
  const checkable = (
    d: EditorDoc | undefined,
  ): d is EditorDoc & { ref: FileRef; version: string } =>
    Boolean(d?.ref && d.version && !d.saving && d.state === 'ready' && !loads.has(d.id));
  for (const id of ids) {
    const before = useEditor.getState().docs[id];
    if (!checkable(before)) continue;
    let version: string | null = null;
    try {
      const e = await commands.fsStat(before.ref.source, before.ref.path);
      version = `${String(e.size ?? 0)}:${String(e.modified ?? 0)}`;
    } catch (err) {
      if ((err as { code?: string } | null)?.code !== 'notFound') continue;
    }
    // What the document is now: it may have been saved, reloaded or typed in meanwhile (a
    // save's new version is no change on disk, nor is the file of a document that moved).
    const doc = useEditor.getState().docs[id];
    if (!checkable(doc) || doc.version !== before.version || doc.ref.path !== before.ref.path)
      continue;
    if (version === null) {
      if (!doc.deleted) updateDoc(id, { deleted: true });
      continue;
    }
    if (doc.deleted) updateDoc(id, { deleted: false });
    // Text documents carry the core's exact version; compare size + mtime the same way.
    const same = doc.version === version || sameStamp(doc.version, version);
    if (same) continue;
    if (!doc.dirty && models.has(id)) await reloadDoc(id);
    else if (!models.has(id) && !doc.dirty) await load(id);
    else if (!doc.changedOnDisk) updateDoc(id, { changedOnDisk: true });
  }
}

/** Whether two versions (`size:seconds.nanos` or `size:millis`) name the same size and time. */
export function sameStamp(a: string, b: string): boolean {
  const parse = (v: string) => {
    const [size, time = ''] = v.split(':');
    const ms = time.includes('.')
      ? Number(time.split('.')[0]) * 1000 +
        Math.floor(Number(`0.${time.split('.')[1] ?? '0'}`) * 1000)
      : Number(time);
    return { size, ms };
  };
  const x = parse(a);
  const y = parse(b);
  return x.size === y.size && Math.abs(x.ms - y.ms) < 1;
}

// --- Closing ----------------------------------------------------------------------------------

/**
 * What a document that is not a file does in place of saving and closing: a merge applies its
 * result when it is saved, and lets go of its editors' models when it closes.
 */
export interface DocHooks {
  save?: () => Promise<boolean>;
  dispose?: () => void;
}

/** Hooks document `id` up (see `DocHooks`), until it closes. */
export function hookDoc(id: string, hooks: DocHooks): void {
  docHooks.set(id, hooks);
}

function disposeModel(id: string): void {
  const hooks = docHooks.get(id);
  docHooks.delete(id);
  hooks?.dispose?.();
  docConfigs.delete(id);
  dropVirtualFile(id);
  listeners.get(id)?.dispose();
  listeners.delete(id);
  savedVersion.delete(id);
  diskEncoding.delete(id);
  const model = models.get(id);
  if (model) releaseFromDiffs(model);
  model?.dispose();
  models.delete(id);
  clearAutoSaveTimer(id);
  autoSavePaused.delete(id);
}

/** Forgets documents nobody shows any more (their models are disposed). */
export function collect(ids: Iterable<string>): void {
  const open = openDocIds();
  const queue = [...ids];
  for (let id = queue.shift(); id !== undefined; id = queue.shift()) {
    if (open.has(id)) continue;
    const diff = useEditor.getState().docs[id]?.diff;
    if (diff) {
      // The files a comparison showed may be unused now as well.
      queue.push(diff.modified);
      if (diff.original.kind === 'doc') queue.push(diff.original.docId);
    }
    disposeModel(id);
    removeDoc(id);
  }
}

/**
 * Asks what to do with unsaved documents `ids` before they close, after auto saving those it
 * may (see `autoSave.ts`). Resolves `true` if closing may go on (saved, or changes discarded).
 */
export async function confirmDiscard(ids: string[]): Promise<boolean> {
  await autoSaveDocs(ids);
  const dirty = ids
    .map((id) => useEditor.getState().docs[id])
    .filter((d): d is EditorDoc => Boolean(d?.dirty));
  if (dirty.length === 0) return true;
  const first = dirty[0];
  const answer = await askChoice({
    title:
      dirty.length === 1 && first
        ? i18n.t('editor.unsavedTitle', { name: first.name })
        : i18n.t('editor.unsavedManyTitle', { count: dirty.length }),
    description: i18n.t('editor.unsavedBody'),
    choices: [
      { value: 'discard', label: i18n.t('editor.dontSave'), variant: 'danger' },
      {
        value: 'save',
        label: dirty.length === 1 ? i18n.t('common.save') : i18n.t('editor.saveAll'),
      },
    ],
  });
  if (answer === 'discard') return true;
  if (answer !== 'save') return false;
  for (const d of dirty) if (!(await saveDoc(d.id))) return false;
  return true;
}

/** Documents that nobody would show once `ids` leave editor pane `paneId`. */
function orphansAfter(paneId: string, ids: string[]): string[] {
  const state = useEditor.getState();
  const p = state.panes[paneId];
  if (!p) return [];
  const next = {
    ...state,
    panes: { ...state.panes, [paneId]: ids.reduce(withoutDoc, p) },
  };
  const before = openDocIds(state);
  const after = openDocIds(next);
  return [...before].filter((d) => !after.has(d));
}

/**
 * Closes document `docId` in editor pane `paneId`, asking about unsaved changes. A pane left
 * without documents closes (see `watchEditorTabs`).
 */
export async function closeDoc(paneId: string, docId: string): Promise<boolean> {
  if (!(await confirmDiscard(orphansAfter(paneId, [docId])))) return false;
  rememberClosed([docId]);
  removeFromPane(paneId, docId);
  collect([docId]);
  return true;
}

/** Closes several documents of an editor pane (close others, to the right, saved…). */
export async function closeDocs(paneId: string, ids: string[]): Promise<void> {
  if (!(await confirmDiscard(orphansAfter(paneId, ids)))) return;
  rememberClosed(ids);
  for (const id of ids) removeFromPane(paneId, id);
  collect(ids);
}

/** Files closed in the editor, most recent last (Mod+Shift+T reopens them). */
let closedFiles: FileRef[] = [];
const MAX_CLOSED_FILES = 20;

function rememberClosed(ids: string[]): void {
  const docs = useEditor.getState().docs;
  const refs = ids.flatMap((id) => {
    const ref = docs[id]?.ref;
    return ref ? [ref] : [];
  });
  if (refs.length === 0) return;
  const rest = closedFiles.filter((r) => !refs.some((x) => docKey(x) === docKey(r)));
  closedFiles = [...rest, ...refs].slice(-MAX_CLOSED_FILES);
}

/** The file closed last, taken off the list; `null` if there is none. */
export function takeClosedFile(): FileRef | null {
  return closedFiles.pop() ?? null;
}

/** Forgets the closed files (vault lock). */
export function forgetClosedFiles(): void {
  closedFiles = [];
}

/** Forgets all models (vault lock). */
export function disposeAll(): void {
  for (const id of new Set([...models.keys(), ...docHooks.keys()])) disposeModel(id);
  dropAllVirtualFiles();
  loads.clear();
}
