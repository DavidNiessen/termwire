// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * The outline of a document: its symbols from the language server when one serves it, from the
 * built-in TypeScript/JavaScript service, or its headings for Markdown.
 */
import type { editor } from 'monaco-editor';
import { useEffect, useState } from 'react';

import { modelOf } from './documents';
import { lspDocumentSymbols } from './lsp/manager';
import type * as L from './lsp/types';
import { monacoIfLoaded } from './monaco/loader';

export type OutlineKind =
  'class' | 'function' | 'variable' | 'property' | 'enum' | 'module' | 'heading' | 'other';

export interface OutlineItem {
  name: string;
  detail: string;
  kind: OutlineKind;
  /** 1-based. */
  line: number;
  column: number;
  /** Last line of the symbol (for "where the cursor is"). */
  endLine: number;
  children: OutlineItem[];
}

/** LSP SymbolKind numbers by outline kind. */
function lspKind(k: number): OutlineKind {
  if ([5, 10, 11, 23].includes(k)) return k === 10 ? 'enum' : 'class';
  if ([6, 9, 12].includes(k)) return 'function';
  if ([13, 14, 26].includes(k)) return 'variable';
  if ([7, 8, 22].includes(k)) return 'property';
  if ([2, 3, 4].includes(k)) return 'module';
  return 'other';
}

function fromLsp(s: L.DocumentSymbol | L.SymbolInformation): OutlineItem {
  if ('location' in s) {
    const r = s.location.range;
    return {
      name: s.name,
      detail: s.containerName ?? '',
      kind: lspKind(s.kind),
      line: r.start.line + 1,
      column: r.start.character + 1,
      endLine: r.end.line + 1,
      children: [],
    };
  }
  return {
    name: s.name,
    detail: s.detail ?? '',
    kind: lspKind(s.kind),
    line: s.selectionRange.start.line + 1,
    column: s.selectionRange.start.character + 1,
    endLine: s.range.end.line + 1,
    children: (s.children ?? []).map(fromLsp),
  };
}

interface NavTree {
  text: string;
  kind: string;
  spans: { start: number; length: number }[];
  childItems?: NavTree[];
}

function tsKind(kind: string): OutlineKind {
  if (['class', 'interface', 'type'].includes(kind)) return 'class';
  if (kind === 'enum') return 'enum';
  if (['function', 'method', 'constructor', 'getter', 'setter', 'local function'].includes(kind))
    return 'function';
  if (['var', 'let', 'const', 'local var'].includes(kind)) return 'variable';
  if (['property', 'enum member'].includes(kind)) return 'property';
  if (['module', 'namespace'].includes(kind)) return 'module';
  return 'other';
}

function fromNav(model: editor.ITextModel, n: NavTree): OutlineItem | null {
  const span = n.spans[0];
  if (!span || n.text === '<function>' || n.text === '<class>') return null;
  const start = model.getPositionAt(span.start);
  const end = model.getPositionAt(span.start + span.length);
  return {
    name: n.text,
    detail: '',
    kind: tsKind(n.kind),
    line: start.lineNumber,
    column: start.column,
    endLine: end.lineNumber,
    children: byPosition((n.childItems ?? []).flatMap((c) => fromNav(model, c) ?? [])),
  };
}

/** In the order they appear in the file. */
function byPosition(items: OutlineItem[]): OutlineItem[] {
  return items.sort((a, b) => a.line - b.line || a.column - b.column);
}

type WorkerGetter = () => Promise<
  (...uris: unknown[]) => Promise<{ getNavigationTree: (file: string) => Promise<unknown> }>
>;

async function typescriptOutline(model: editor.ITextModel): Promise<OutlineItem[] | null> {
  // Monaco 0.55+: `monaco.typescript` (`monaco.languages.typescript` is a stub now).
  const ts = (
    monacoIfLoaded() as unknown as {
      typescript?: { getTypeScriptWorker?: WorkerGetter; getJavaScriptWorker?: WorkerGetter };
    } | null
  )?.typescript;
  const lang = model.getLanguageId();
  if (!ts || (lang !== 'typescript' && lang !== 'javascript')) return null;
  try {
    const getter = lang === 'typescript' ? ts.getTypeScriptWorker : ts.getJavaScriptWorker;
    if (!getter) return null;
    const worker = await (await getter())(model.uri);
    const tree = (await worker.getNavigationTree(model.uri.toString())) as NavTree | undefined;
    if (!tree || model.isDisposed()) return null;
    return byPosition((tree.childItems ?? []).flatMap((c) => fromNav(model, c) ?? []));
  } catch {
    return null;
  }
}

/** The headings of markdown `text` as a tree (headings in code blocks left out). */
export function markdownOutline(text: string): OutlineItem[] {
  const root: OutlineItem[] = [];
  const stack: { level: number; item: OutlineItem }[] = [];
  let fence: string | null = null;
  const lines = text.split(/\r?\n/);
  lines.forEach((line, i) => {
    const f = /^\s{0,3}(`{3,}|~{3,})/.exec(line);
    if (f) {
      const mark = f[1]?.charAt(0) ?? '`';
      if (fence === null) fence = mark;
      else if (fence === mark) fence = null;
      return;
    }
    if (fence !== null) return;
    const h = /^\s{0,3}(#{1,6})\s+(.+?)\s*#*\s*$/.exec(line);
    if (!h) return;
    const level = h[1]?.length ?? 1;
    const item: OutlineItem = {
      name: h[2] ?? '',
      detail: '',
      kind: 'heading',
      line: i + 1,
      column: 1,
      endLine: i + 1,
      children: [],
    };
    while (stack.length > 0 && (stack.at(-1)?.level ?? 0) >= level) stack.pop();
    (stack.at(-1)?.item.children ?? root).push(item);
    stack.push({ level, item });
  });
  // A heading's section reaches to the next heading of its level or above.
  const close = (items: OutlineItem[], end: number) => {
    items.forEach((it, k) => {
      const next = items[k + 1];
      it.endLine = next ? next.line - 1 : end;
      close(it.children, it.endLine);
    });
  };
  close(root, lines.length);
  return root;
}

/** The outline of `model`, or `null` when nothing can tell its structure. */
export async function outlineFor(model: editor.ITextModel): Promise<OutlineItem[] | null> {
  const lsp = await lspDocumentSymbols(model);
  if (lsp) return lsp.map(fromLsp).sort((a, b) => a.line - b.line);
  if (model.getLanguageId() === 'markdown') return markdownOutline(model.getValue());
  return typescriptOutline(model);
}

/** The innermost items containing `line`, outermost first (the breadcrumb path). */
export function pathAt(items: OutlineItem[], line: number): OutlineItem[] {
  for (const it of items) {
    if (line >= it.line && line <= it.endLine) return [it, ...pathAt(it.children, line)];
  }
  return [];
}

/**
 * The outline of document `docId` once it is loaded (`null`: none), following its edits.
 * `undefined` while it is being read.
 */
export function useOutline(docId: string | null, ready: boolean): OutlineItem[] | null | undefined {
  const [state, setState] = useState<{ docId: string; items: OutlineItem[] | null } | null>(null);
  useEffect(() => {
    if (!docId || !ready) return;
    const model = modelOf(docId);
    if (!model) return;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let stale = false;
    // Language services start after the file opens: ask again a few times while empty.
    let retries = 4;
    const update = () => {
      void outlineFor(model)
        .catch(() => null)
        .then((items) => {
          if (stale) return;
          setState({ docId, items });
          if ((items === null || items.length === 0) && retries-- > 0) {
            if (timer) clearTimeout(timer);
            timer = setTimeout(update, 1500);
          }
        });
    };
    update();
    const sub = model.onDidChangeContent(() => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(update, 600);
    });
    return () => {
      stale = true;
      sub.dispose();
      if (timer) clearTimeout(timer);
    };
  }, [docId, ready]);
  return state?.docId === docId ? state.items : undefined;
}
