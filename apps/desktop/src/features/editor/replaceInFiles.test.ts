// SPDX-License-Identifier: GPL-3.0-or-later
import { beforeEach, describe, expect, it, vi } from 'vitest';

/** A document as the mocked document layer has it: its text, once read. */
interface FakeDoc {
  text: string | null;
  readOnly?: boolean;
  /** Read once this resolves (the code editor loading, the file being read). */
  read: Promise<void>;
}

const docs = new Map<string, FakeDoc>();
const opened: string[] = [];
const toasts: { kind: string; text: string }[] = [];

vi.mock('sonner', () => ({
  toast: {
    success: (text: string) => toasts.push({ kind: 'success', text }),
    warning: (text: string) => toasts.push({ kind: 'warning', text }),
    error: (text: string) => toasts.push({ kind: 'error', text }),
  },
}));
vi.mock('@/lib/i18n', () => ({
  default: { t: (key: string, opts?: object) => `${key} ${JSON.stringify(opts ?? {})}` },
}));
vi.mock('./open', () => ({
  openInEditor: (req: { path: string }) => opened.push(req.path),
}));
vi.mock('./store', () => ({
  useEditor: {
    getState: () => ({
      docs: Object.fromEntries([...docs].map(([id, d]) => [id, { readOnly: d.readOnly }])),
    }),
  },
}));
vi.mock('./documents', () => ({
  ensureDoc: (ref: { path: string }) => ref.path,
  whenLoaded: (id: string) => docs.get(id)?.read ?? Promise.resolve(),
  modelOf: (id: string) => {
    const doc = docs.get(id);
    if (doc?.text === null || doc === undefined) return null;
    return {
      findMatches: (source: string) =>
        [...(doc.text ?? '').matchAll(new RegExp(source, 'g'))].map((m) => ({
          range: { start: m.index, end: m.index + m[0].length },
        })),
      pushEditOperations: (_: unknown, edits: { range: { start: number; end: number } }[]) => {
        let text = doc.text ?? '';
        for (const e of [...edits].reverse()) {
          text = `${text.slice(0, e.range.start)}brand${text.slice(e.range.end)}`;
        }
        doc.text = text;
      },
    };
  },
}));

const { DEFAULT_SEARCH_OPTIONS, replaceInFiles } = await import('./SearchPanel');

const root = { source: { type: 'local' as const }, path: '/site' };

describe('replacing in files', () => {
  beforeEach(() => {
    docs.clear();
    opened.length = 0;
    toasts.length = 0;
  });

  it('waits for every document to be read, however long that takes', async () => {
    let read: () => void = () => undefined;
    const slow = new Promise<void>((r) => {
      read = r;
    });
    docs.set('/site/style.css', { text: null, read: slow });
    docs.set('/site/theme.css', { text: 'accent accent', read: Promise.resolve() });
    const done = replaceInFiles(
      root,
      ['/site/style.css', '/site/theme.css'],
      'accent',
      'brand',
      DEFAULT_SEARCH_OPTIONS,
    );
    // The code editor takes its time to load (the first document waits for it).
    await new Promise((r) => setTimeout(r, 10));
    expect(docs.get('/site/theme.css')?.text).toBe('accent accent');
    const style = docs.get('/site/style.css');
    if (style) style.text = '--accent: red;';
    read();
    expect(await done).toEqual(['/site/style.css', '/site/theme.css']);
    expect(docs.get('/site/style.css')?.text).toBe('--brand: red;');
    expect(docs.get('/site/theme.css')?.text).toBe('brand brand');
    expect(opened).toEqual(['/site/style.css', '/site/theme.css']);
    expect(toasts.map((t) => t.kind)).toEqual(['success']);
    expect(toasts[0]?.text).toContain('"count":3');
  });

  it('keeps the files it could not change, and says which', async () => {
    docs.set('/site/a.css', { text: 'accent', read: Promise.resolve() });
    docs.set('/site/locked.css', { text: 'accent', readOnly: true, read: Promise.resolve() });
    docs.set('/site/gone.css', { text: null, read: Promise.resolve() });
    docs.set('/site/none.css', { text: 'nothing here', read: Promise.resolve() });
    const left = await replaceInFiles(
      root,
      ['/site/a.css', '/site/locked.css', '/site/gone.css', '/site/none.css'],
      'accent',
      'brand',
      DEFAULT_SEARCH_OPTIONS,
    );
    // A file with no match anymore has none to show either.
    expect(left).toEqual(['/site/a.css', '/site/none.css']);
    expect(docs.get('/site/locked.css')?.text).toBe('accent');
    expect(opened).toEqual(['/site/a.css']);
    expect(toasts.map((t) => t.kind)).toEqual(['success', 'warning']);
    expect(toasts[1]?.text).toContain('locked.css');
    expect(toasts[1]?.text).toContain('gone.css');
  });
});
