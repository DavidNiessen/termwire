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
  removeFromGroup,
  renameDoc,
  rememberRecent,
  updateDoc,
  useEditor,
  without,
  workspace,
  type EditorDoc,
} from './store';

/** Largest text sent in one IPC message (the isolation hook refuses messages over 8 MiB). */
const CHUNK = 2 * 1024 * 1024;
/** Text documents larger than this are not loaded as text at all (hex view instead). */
const MAX_TEXT_MB = 64;

const models = new Map<string, MonacoEditor.ITextModel>();
const savedVersion = new Map<string, number>();
const listeners = new Map<string, IDisposable>();
const loads = new Map<string, Promise<void>>();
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
  for (const [id, m] of models) if (m.uri.toString() === s) return id;
  return null;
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
    ref.source.type === 'remote' ? `host-${ref.source.hostId}` : `session-${ref.source.sessionId}`;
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

function trackDirty(id: string, model: MonacoEditor.ITextModel): void {
  listeners.get(id)?.dispose();
  savedVersion.set(id, model.getAlternativeVersionId());
  listeners.set(
    id,
    model.onDidChangeContent(() => {
      const dirty = model.getAlternativeVersionId() !== savedVersion.get(id);
      const doc = useEditor.getState().docs[id];
      if (doc && doc.dirty !== dirty) updateDoc(id, { dirty });
      if (dirty) {
        pinEverywhere(id);
        scheduleAutoSave(id);
      }
    }),
  );
}

/** Creates (or refills) the model of document `id` with `text`. */
async function fillModel(id: string, text: string, language: string): Promise<void> {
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
    const uri = id.startsWith('snapshot:')
      ? monaco.Uri.from({ scheme: 'twsnapshot', path: `/${id.slice(9)}/${doc.name}` })
      : uriFor(monaco, doc.ref, doc.name);
    monaco.editor.getModel(uri)?.dispose();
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
  updateDoc(id, {
    language: lang,
    eol: model.getEOL() === '\r\n' ? 'CRLF' : 'LF',
    dirty: false,
  });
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
  const id = docKey(ref);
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
  void fillModel(id, text, language).then(() => {
    updateDoc(id, { state: 'ready', dirty: text.length > 0 });
    if (text.length > 0) savedVersion.set(id, -1);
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

function scheduleAutoSave(id: string): void {
  const s = currentEditorSettings();
  if (s.autoSave !== 'afterDelay') return;
  const doc = useEditor.getState().docs[id];
  if (!doc?.ref) return;
  const old = autoSaveTimers.get(id);
  if (old) clearTimeout(old);
  autoSaveTimers.set(
    id,
    setTimeout(
      () => {
        autoSaveTimers.delete(id);
        void saveDoc(id, { quiet: true });
      },
      Math.max(200, s.autoSaveDelay),
    ),
  );
}

/** Saves every dirty file document (auto save on focus change). */
export function saveAllQuietly(): void {
  for (const d of Object.values(useEditor.getState().docs))
    if (d.dirty && d.ref && !d.saving) void saveDoc(d.id, { quiet: true });
}

/** Applies the on-save clean-ups of the settings (formatting, whitespace, final newline). */
async function beforeSave(model: MonacoEditor.ITextModel, id: string): Promise<void> {
  const settings = currentEditorSettings();
  // `.editorconfig` wins over the settings.
  const config = docConfigs.get(id);
  const s = {
    ...settings,
    trimTrailingWhitespace: config?.trimTrailingWhitespace ?? settings.trimTrailingWhitespace,
    insertFinalNewline: config?.insertFinalNewline ?? settings.insertFinalNewline,
  };
  const monaco = monacoIfLoaded();
  if (!monaco) return;
  if (s.formatOnSave) {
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
  if (s.trimTrailingWhitespace) {
    for (let line = 1; line <= model.getLineCount(); line++) {
      const text = model.getLineContent(line);
      const trimmed = text.replace(/[ \t]+$/, '');
      if (trimmed.length !== text.length)
        edits.push({
          range: new monaco.Range(line, trimmed.length + 1, line, text.length + 1),
          text: '',
        });
    }
  }
  if (s.insertFinalNewline) {
    const last = model.getLineCount();
    if (model.getLineContent(last).length > 0)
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

/** Asks where to save a document (local: the system's save dialog; remote: a path). */
export async function askSavePath(
  name: string,
  source: FsSource,
  dir: string | null,
): Promise<string | null> {
  if (source.type === 'local' && hasNativeDialogs()) {
    try {
      const { save } = await import('@tauri-apps/plugin-dialog');
      const picked = await save({
        title: i18n.t('editor.saveAs'),
        defaultPath: dir ? `${dir}/${name}` : name,
      });
      return picked;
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
  return p?.trim() ? p.trim() : null;
}

export interface SaveOptions {
  /** Overwrite even if the file changed on disk. */
  force?: boolean;
  /** Ask for a new location ("Save as"). */
  saveAs?: boolean;
  /** No toast on success (auto save). */
  quiet?: boolean;
  /** Folder to suggest for a new file, and its source. */
  where?: FileRef | null;
}

/** Encodes an edited binary document (an image) for the file at `path`. */
export type BinaryEncoder = (path: string) => Promise<Uint8Array>;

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

/** Saves a binary document (see [`registerBinaryEncoder`]). */
async function saveBinary(
  doc: EditorDoc,
  encode: BinaryEncoder,
  opts: SaveOptions,
): Promise<boolean> {
  let ref = doc.ref;
  let mode: SaveMode =
    opts.force || !doc.version
      ? { type: 'overwrite' }
      : { type: 'unchanged', version: doc.version };
  if (!ref || opts.saveAs) {
    const source = ref?.source ?? opts.where?.source ?? { type: 'local' as const };
    const dir = ref ? ref.path.replace(/[\\/][^\\/]*$/, '') : (opts.where?.path ?? null);
    const path = await askSavePath(doc.name, source, dir);
    if (!path) return false;
    ref = { source, path };
    mode = { type: 'overwrite' };
  }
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
    const { staged, rest } = await stage(toBase64(await encode(ref.path)));
    const saved = await commands.fsWriteText({
      source: ref.source,
      path: ref.path,
      text: rest,
      encoding: 'base64',
      mode,
      staged,
    });
    if (docKey(ref) === doc.id) {
      updateDoc(doc.id, {
        saving: false,
        dirty: false,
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
      savedAs.forEach((l) => l(doc.id, docKey(ref)));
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
  const doc = useEditor.getState().docs[id];
  const encode = binaryEncoders.get(id);
  if (doc && encode && !doc.saving) return saveBinary(doc, encode, opts);
  const model = models.get(id);
  if (!doc || !model || doc.saving) return false;
  let ref = doc.ref;
  let mode: SaveMode =
    opts.force || !doc.version
      ? { type: 'overwrite' }
      : { type: 'unchanged', version: doc.version };
  if (!ref || opts.saveAs) {
    const source = ref?.source ?? opts.where?.source ?? { type: 'local' as const };
    const dir = ref ? ref.path.replace(/[\\/][^\\/]*$/, '') : (opts.where?.path ?? null);
    const path = await askSavePath(doc.name, source, dir);
    if (!path) return false;
    ref = { source, path };
    mode = { type: 'overwrite' };
  }
  updateDoc(id, { saving: true });
  try {
    await beforeSave(model, id);
    const { staged, rest } = await stage(model.getValue());
    const saved = await commands.fsWriteText({
      source: ref.source,
      path: ref.path,
      text: rest,
      encoding: doc.encoding,
      mode,
      staged,
    });
    savedVersion.set(id, model.getAlternativeVersionId());
    for (const listener of savedListeners) listener(model);
    if (fileName(ref.path) === '.editorconfig') clearEditorConfigCache();
    const patch = {
      saving: false,
      dirty: false,
      version: saved.version,
      size: saved.size,
      changedOnDisk: false,
      deleted: false,
    };
    const newId = docKey(ref);
    if (newId !== id) {
      // A new name: the document moves to its new identity (and model URI).
      const name = fileName(ref.path);
      const text = model.getValue();
      const language = doc.ref ? doc.language : languageFor(name);
      const viewer = viewerFor(name);
      renameDoc(id, {
        ...doc,
        ...patch,
        id: newId,
        ref,
        name,
        viewer: viewer === 'markdown' || viewer === 'notebook' ? viewer : 'text',
      });
      disposeModel(id);
      await fillModel(newId, text, language);
      rememberRecent(ref);
    } else {
      updateDoc(id, patch);
    }
    if (!opts.quiet) toast.success(i18n.t('editor.saved', { name: fileName(ref.path) }));
    return true;
  } catch (e) {
    updateDoc(id, { saving: false });
    const code = (e as { code?: string } | null)?.code;
    if (code === 'conflict' && mode.type === 'unchanged') {
      updateDoc(id, { changedOnDisk: true });
      toast.error(i18n.t('editor.conflict', { name: doc.name }));
    } else if (isPermissionDenied(e) && ref === doc.ref && !opts.saveAs) {
      // Not allowed to write it: offer to write it as root, through `sudo` in a terminal.
      toast.error(i18n.t('editor.saveFailed', { name: doc.name, error: errorMessage(e) }), {
        action: {
          label: i18n.t('editor.saveWithSudo'),
          onClick: () => void import('./sudoSave').then((m) => m.saveWithSudo(id)),
        },
      });
    } else {
      toast.error(i18n.t('editor.saveFailed', { name: doc.name, error: errorMessage(e) }));
    }
    return false;
  }
}

/** Whether a save failed because the file (or its folder) may not be written. */
export function isPermissionDenied(e: unknown): boolean {
  const message = errorMessage(e);
  // Unix errors start with it; Windows says it within the message ("Access is denied. (os error 5)").
  return /^permission denied\b/i.test(message) || /\baccess is denied\b/i.test(message);
}

/**
 * Records that document `id` was saved some other way (with `sudo`): its text as of model
 * version `altVersion` is now the file, at `version`.
 */
export function markSaved(id: string, altVersion: number, version: string, size: number): void {
  const model = models.get(id);
  if (!model) return;
  savedVersion.set(id, altVersion);
  updateDoc(id, {
    dirty: model.getAlternativeVersionId() !== altVersion,
    version,
    size,
    changedOnDisk: false,
    deleted: false,
  });
}

/** Saves every unsaved document of workspace `tabId` (or of all workspaces). */
export async function saveAll(tabId?: string): Promise<void> {
  const ids = tabId ? new Set(workspace(tabId)?.groups.flatMap((g) => g.docs) ?? []) : openDocIds();
  for (const id of ids) {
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
  for (const id of ids) {
    const doc = useEditor.getState().docs[id];
    if (!doc?.ref || !doc.version || doc.saving || doc.state !== 'ready' || loads.has(id)) continue;
    let version: string;
    try {
      const e = await commands.fsStat(doc.ref.source, doc.ref.path);
      version = `${String(e.size ?? 0)}:${String(e.modified ?? 0)}`;
    } catch (err) {
      if ((err as { code?: string } | null)?.code === 'notFound' && !doc.deleted)
        updateDoc(id, { deleted: true });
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

function disposeModel(id: string): void {
  docConfigs.delete(id);
  dropVirtualFile(id);
  listeners.get(id)?.dispose();
  listeners.delete(id);
  savedVersion.delete(id);
  const model = models.get(id);
  if (model) releaseFromDiffs(model);
  model?.dispose();
  models.delete(id);
  const t = autoSaveTimers.get(id);
  if (t) clearTimeout(t);
  autoSaveTimers.delete(id);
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
 * Asks what to do with unsaved documents `ids` before they close. Resolves `true` if closing
 * may go on (saved, or changes discarded).
 */
export async function confirmDiscard(ids: string[]): Promise<boolean> {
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

/** Documents that nobody would show once `ids` leave group `groupId` of workspace `tabId`. */
function orphansAfter(tabId: string, groupId: string, ids: string[]): string[] {
  const state = useEditor.getState();
  const w = state.workspaces[tabId];
  if (!w) return [];
  const gone = new Set(ids);
  const next = {
    ...state,
    workspaces: {
      ...state.workspaces,
      [tabId]: {
        ...w,
        groups: w.groups.map((g) =>
          g.id === groupId ? { ...g, docs: g.docs.filter((d) => !gone.has(d)) } : g,
        ),
      },
    },
  };
  const before = openDocIds(state);
  const after = openDocIds(next);
  return [...before].filter((d) => !after.has(d));
}

/** Closes document `docId` in group `groupId` of workspace `tabId`, asking about unsaved changes. */
export async function closeDoc(tabId: string, groupId: string, docId: string): Promise<boolean> {
  if (!(await confirmDiscard(orphansAfter(tabId, groupId, [docId])))) return false;
  rememberClosed(tabId, [docId]);
  removeFromGroup(tabId, groupId, docId);
  collect([docId]);
  return true;
}

/** Closes several documents of a group (close others, to the right, saved…). */
export async function closeDocs(tabId: string, groupId: string, ids: string[]): Promise<void> {
  if (!(await confirmDiscard(orphansAfter(tabId, groupId, ids)))) return;
  rememberClosed(tabId, ids);
  for (const id of ids) removeFromGroup(tabId, groupId, id);
  collect(ids);
}

/** Files closed in each editor tab, most recent last (Mod+Shift+T reopens them). */
const closedFiles = new Map<string, FileRef[]>();
const MAX_CLOSED_FILES = 20;

function rememberClosed(tabId: string, ids: string[]): void {
  const docs = useEditor.getState().docs;
  const refs = ids.flatMap((id) => {
    const ref = docs[id]?.ref;
    return ref ? [ref] : [];
  });
  if (refs.length === 0) return;
  const list = (closedFiles.get(tabId) ?? []).filter(
    (r) => !refs.some((x) => docKey(x) === docKey(r)),
  );
  closedFiles.set(tabId, [...list, ...refs].slice(-MAX_CLOSED_FILES));
}

/** The file closed last in editor tab `tabId`, taken off the list; `null` if there is none. */
export function takeClosedFile(tabId: string): FileRef | null {
  const list = closedFiles.get(tabId);
  const ref = list?.pop() ?? null;
  if (list?.length === 0) closedFiles.delete(tabId);
  return ref;
}

/** Forgets the closed files (vault lock). */
export function forgetClosedFiles(): void {
  closedFiles.clear();
}

/** Unsaved documents that only workspace `tabId` shows (asked about when the tab closes). */
export function unsavedOnlyIn(tabId: string): string[] {
  const state = useEditor.getState();
  const rest = without(state.workspaces, tabId);
  const after = openDocIds({ ...state, workspaces: rest });
  return [...openDocIds(state)].filter((id) => state.docs[id]?.dirty && !after.has(id));
}

/** Forgets all models (vault lock). */
export function disposeAll(): void {
  for (const id of [...models.keys()]) disposeModel(id);
  dropAllVirtualFiles();
  loads.clear();
}
