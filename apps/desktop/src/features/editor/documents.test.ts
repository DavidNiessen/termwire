// SPDX-License-Identifier: GPL-3.0-or-later
import { beforeEach, describe, expect, it, vi } from 'vitest';

/** A file on disk: text, encoding and a version that changes with every write. */
interface DiskFile {
  text: string;
  encoding: string;
  version: number;
}

const disk = new Map<string, DiskFile>();
/** Writes wait for this when set (a slow server). */
let writeGate: Promise<void> | null = null;
/** `fsStat` waits for this when set. */
let statGate: Promise<void> | null = null;
const toasts: string[] = [];

function gate(): { promise: Promise<void>; open: () => void } {
  let open: () => void = () => undefined;
  const promise = new Promise<void>((r) => {
    open = r;
  });
  return { promise, open };
}

vi.mock('sonner', () => ({
  toast: Object.assign((t: string) => toasts.push(t), {
    success: (t: string) => toasts.push(t),
    error: (t: string) => toasts.push(`error ${t}`),
    info: (t: string) => toasts.push(t),
    warning: (t: string) => toasts.push(t),
  }),
}));
vi.mock('@/lib/i18n', () => ({ default: { t: (key: string) => key } }));
vi.mock('@/components/ask', () => ({
  askChoice: () => Promise.resolve(null),
  askText: () => Promise.resolve(null),
}));
vi.mock('@/lib/ipc', () => ({
  hasNativeDialogs: () => false,
  errorMessage: (e: unknown) => (e instanceof Error ? e.message : String(e)),
  commands: {
    fsReadText: (_source: unknown, path: string) => {
      const f = disk.get(path);
      if (!f) return Promise.reject(Object.assign(new Error('missing'), { code: 'notFound' }));
      return Promise.resolve({
        text: f.text,
        encoding: f.encoding,
        version: `v${String(f.version)}`,
        size: f.text.length,
        binary: false,
        tooLarge: false,
      });
    },
    fsWriteText: async (req: { path: string; text: string; encoding: string }) => {
      if (writeGate) await writeGate;
      const f = disk.get(req.path);
      const version = (f?.version ?? 0) + 1;
      disk.set(req.path, { text: req.text, encoding: req.encoding, version });
      return { version: `v${String(version)}`, size: req.text.length };
    },
    fsStat: async (_source: unknown, path: string) => {
      if (statGate) await statGate;
      const f = disk.get(path);
      if (!f) throw Object.assign(new Error('missing'), { code: 'notFound' });
      return { size: f.text.length, modified: f.version };
    },
  },
}));
vi.mock('./settings', () => ({
  currentEditorSettings: () => ({
    autoSave: 'off',
    autoSaveDelay: 1000,
    detectIndentation: false,
    tabSize: 2,
    insertSpaces: true,
    formatOnSave: false,
    trimTrailingWhitespace: false,
    insertFinalNewline: false,
    largeFileMb: 10,
  }),
}));
vi.mock('./editorconfig', () => ({
  editorConfigFor: () => Promise.resolve({}),
  clearEditorConfigCache: () => undefined,
}));
vi.mock('./monaco/languages', () => ({ registerExtraLanguages: () => undefined }));
vi.mock('./viewers/diffEditors', () => ({ releaseFromDiffs: () => undefined }));

/** A Monaco URI, enough for the documents (`file:` URIs compare like Monaco's: drive lower case). */
class FakeUri {
  constructor(
    readonly scheme: string,
    readonly authority: string,
    readonly path: string,
  ) {}
  toString(): string {
    const path = this.path.replace(/^\/([A-Za-z]):/, (_, d: string) => `/${d.toLowerCase()}:`);
    return `${this.scheme}://${this.authority}${path}`;
  }
}

class FakeModel {
  private alt = 1;
  private nextAlt = 2;
  private disposed = false;
  private readonly listeners = new Set<() => void>();
  constructor(
    private text: string,
    readonly uri: FakeUri,
  ) {}
  getValue(): string {
    if (this.disposed) throw new Error('Model is disposed!');
    return this.text;
  }
  getAlternativeVersionId(): number {
    if (this.disposed) throw new Error('Model is disposed!');
    return this.alt;
  }
  /** Types: replaces the whole text (one edit). */
  type(text: string): void {
    this.text = text;
    this.alt = this.nextAlt++;
    for (const l of this.listeners) l();
  }
  pushEditOperations(_: unknown, edits: { text: string }[]): null {
    this.type(edits[0]?.text ?? '');
    return null;
  }
  onDidChangeContent(l: () => void) {
    this.listeners.add(l);
    return { dispose: () => this.listeners.delete(l) };
  }
  isDisposed(): boolean {
    return this.disposed;
  }
  dispose(): void {
    this.disposed = true;
    models.delete(this.uri.toString());
  }
  getFullModelRange() {
    return {};
  }
  updateOptions = (): void => undefined;
  detectIndentation = (): void => undefined;
  getEOL(): string {
    return '\n';
  }
  getValueLength(): number {
    return this.text.length;
  }
  getLineCount(): number {
    return 1;
  }
  getLineContent(): string {
    return this.text;
  }
}

const models = new Map<string, FakeModel>();

const monaco = {
  Uri: {
    file: (path: string) =>
      new FakeUri('file', '', (path.startsWith('/') ? path : `/${path}`).replace(/\\/g, '/')),
    from: (u: { scheme: string; authority?: string; path: string }) =>
      new FakeUri(u.scheme, u.authority ?? '', u.path),
    parse: (s: string) => new FakeUri('parsed', '', s),
  },
  languages: { getLanguages: () => [{ id: 'plaintext' }, { id: 'typescript' }] },
  editor: {
    getModel: (uri: FakeUri) => models.get(uri.toString()) ?? null,
    createModel: (text: string, _lang: string, uri: FakeUri) => {
      const m = new FakeModel(text, uri);
      models.set(uri.toString(), m);
      return m;
    },
    setModelLanguage: () => undefined,
    getEditors: () => [],
  },
};
vi.mock('./monaco/loader', () => ({
  loadMonaco: () => Promise.resolve(monaco),
  monacoIfLoaded: () => monaco,
}));

const docs = await import('./documents');
const { useEditor, ensurePane, showDocIn } = await import('./store').then((s) => ({
  ...s,
  showDocIn: (pane: string, id: string) =>
    s.updatePane(pane, (p) => ({ ...p, docs: [...p.docs, id], active: id })),
}));

const local = { type: 'local' as const };
const doc = (id: string) => useEditor.getState().docs[id];
const model = (id: string) => docs.modelOf(id) as unknown as FakeModel;

/** Opens file `path` (shown in pane `p`) and waits for it. */
async function open(path: string): Promise<string> {
  const id = docs.ensureDoc({ source: local, path });
  await docs.whenLoaded(id);
  showDocIn('p', id);
  return id;
}

beforeEach(() => {
  docs.disposeAll();
  useEditor.setState({ docs: {}, panes: {} });
  ensurePane('p', null);
  disk.clear();
  models.clear();
  toasts.length = 0;
  writeGate = null;
  statGate = null;
});

describe('saving', () => {
  it('keeps what is typed while a save is written unsaved', async () => {
    disk.set('/p/a.txt', { text: 'one', encoding: 'utf8', version: 1 });
    const id = await open('/p/a.txt');
    model(id).type('two');
    const slow = gate();
    writeGate = slow.promise;
    const saving = docs.saveDoc(id);
    await new Promise((r) => setTimeout(r, 0));
    model(id).type('three');
    slow.open();
    expect(await saving).toBe(true);
    expect(disk.get('/p/a.txt')?.text).toBe('two');
    expect(doc(id)).toMatchObject({ dirty: true, saving: false, version: 'v2' });
    writeGate = null;
    expect(await docs.saveDoc(id)).toBe(true);
    expect(disk.get('/p/a.txt')?.text).toBe('three');
    expect(doc(id)?.dirty).toBe(false);
  });

  it('does not fail when the document closed while it was written', async () => {
    disk.set('/p/a.txt', { text: 'one', encoding: 'utf8', version: 1 });
    const id = await open('/p/a.txt');
    model(id).type('two');
    const slow = gate();
    writeGate = slow.promise;
    const saving = docs.saveDoc(id);
    await new Promise((r) => setTimeout(r, 0));
    useEditor.setState((s) => ({ panes: { p: { ...s.panes.p!, docs: [], active: null } } }));
    docs.collect([id]);
    slow.open();
    expect(await saving).toBe(true);
    expect(disk.get('/p/a.txt')?.text).toBe('two');
    expect(toasts.filter((t) => t.startsWith('error'))).toEqual([]);
  });

  it('marks a changed encoding unsaved until it is saved', async () => {
    disk.set('/p/a.txt', { text: 'one', encoding: 'utf8', version: 1 });
    const id = await open('/p/a.txt');
    docs.setDocEncoding(id, 'latin1');
    expect(doc(id)?.dirty).toBe(true);
    docs.setDocEncoding(id, 'utf8');
    expect(doc(id)?.dirty).toBe(false);
    docs.setDocEncoding(id, 'latin1');
    expect(await docs.saveDoc(id)).toBe(true);
    expect(disk.get('/p/a.txt')).toMatchObject({ text: 'one', encoding: 'latin1' });
    expect(doc(id)?.dirty).toBe(false);
    docs.setDocEncoding(id, 'utf8');
    expect(doc(id)?.dirty).toBe(true);
  });
});

describe('moving the file of a document', () => {
  it('keeps unsaved changes unsaved', async () => {
    disk.set('/p/A.kt', { text: 'class A', encoding: 'utf8', version: 1 });
    const id = await open('/p/A.kt');
    model(id).type('class B');
    disk.set('/p/B.kt', { text: 'class A', encoding: 'utf8', version: 1 });
    disk.delete('/p/A.kt');
    const moved = await docs.followMove(
      { source: local, path: '/p/A.kt' },
      { source: local, path: '/p/B.kt' },
    );
    expect(moved).not.toBe(id);
    expect(moved && doc(moved)).toMatchObject({ dirty: true, name: 'B.kt', version: 'v1' });
    expect(moved && model(moved).getValue()).toBe('class B');
    expect(useEditor.getState().panes.p?.docs).toEqual([moved]);
  });

  it('keeps a document without changes saved', async () => {
    disk.set('/p/A.kt', { text: 'class A', encoding: 'utf8', version: 1 });
    const id = await open('/p/A.kt');
    const moved = await docs.followMove(
      { source: local, path: '/p/A.kt' },
      { source: local, path: '/p/B.kt' },
    );
    expect(moved && doc(moved)?.dirty).toBe(false);
    expect(id).not.toBe(moved);
  });
});

describe('one document per file', () => {
  it('opens a Windows file under another spelling as the same document', async () => {
    disk.set('C:\\proj\\a.ts', { text: 'one', encoding: 'utf8', version: 1 });
    disk.set('c:\\proj\\a.ts', { text: 'one', encoding: 'utf8', version: 1 });
    const id = await open('C:\\proj\\a.ts');
    model(id).type('edited');
    const again = docs.ensureDoc({ source: local, path: 'c:\\proj\\a.ts' });
    expect(again).toBe(id);
    await docs.whenLoaded(again);
    expect(model(id).isDisposed()).toBe(false);
    expect(model(id).getValue()).toBe('edited');
  });

  it('never takes the model of another document', async () => {
    // A remote path spelled two ways gets one URI.
    const host = { type: 'remote' as const, hostId: 'h' };
    disk.set('a.txt', { text: 'one', encoding: 'utf8', version: 1 });
    disk.set('/a.txt', { text: 'one', encoding: 'utf8', version: 1 });
    const id = docs.ensureDoc({ source: host, path: '/a.txt' });
    await docs.whenLoaded(id);
    model(id).type('edited');
    const other = docs.ensureDoc({ source: host, path: 'a.txt' });
    await docs.whenLoaded(other);
    expect(other).toBe(id);
    expect(model(id).getValue()).toBe('edited');
  });
});

describe('changes on disk', () => {
  it('does not take a save during the check for a change by another program', async () => {
    disk.set('/p/a.txt', { text: 'one', encoding: 'utf8', version: 1 });
    const id = await open('/p/a.txt');
    // (The loaded version is the core's; the check compares size and time.)
    useEditor.setState((s) => ({ docs: { ...s.docs, [id]: { ...s.docs[id]!, version: '3:1' } } }));
    const slow = gate();
    statGate = slow.promise;
    const checking = docs.checkOnDisk([id]);
    model(id).type('two');
    statGate = null;
    expect(await docs.saveDoc(id)).toBe(true);
    slow.open();
    await checking;
    expect(doc(id)).toMatchObject({ changedOnDisk: false, dirty: false });
  });

  it('does not reload over text typed during the check', async () => {
    disk.set('/p/a.txt', { text: 'one', encoding: 'utf8', version: 1 });
    const id = await open('/p/a.txt');
    useEditor.setState((s) => ({ docs: { ...s.docs, [id]: { ...s.docs[id]!, version: '3:1' } } }));
    disk.set('/p/a.txt', { text: 'other', encoding: 'utf8', version: 2 });
    const slow = gate();
    statGate = slow.promise;
    const checking = docs.checkOnDisk([id]);
    model(id).type('typed');
    slow.open();
    await checking;
    expect(model(id).getValue()).toBe('typed');
    expect(doc(id)).toMatchObject({ changedOnDisk: true, dirty: true });
  });
});
