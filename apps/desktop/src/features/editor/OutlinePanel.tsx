// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * The outline of the active document (classes, functions, variables… or Markdown headings),
 * following its edits; the symbol at the cursor is highlighted, a click goes there, and the
 * list can be filtered.
 */
import {
  Box,
  Braces,
  ChevronRight,
  Dot,
  Hash,
  ListOrdered,
  Search,
  SquareFunction,
  Variable,
  Wrench,
} from 'lucide-react';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

import { Input } from '@/components/ui/input';
import { cn } from '@/lib/cn';
import type { EditorTab } from '@/stores/app';

import { editorOfGroup, useCursor } from './CodeEditor';
import { modelOf } from './documents';
import { outlineFor, type OutlineItem, type OutlineKind } from './outline';
import { activeGroup, useEditor } from './store';

const ICONS: Record<OutlineKind, ReactNode> = {
  class: <Box className="text-warning" />,
  function: <SquareFunction className="text-accent-text" />,
  variable: <Variable className="text-info" />,
  property: <Wrench className="text-info" />,
  enum: <ListOrdered className="text-warning" />,
  module: <Braces className="text-muted" />,
  heading: <Hash className="text-subtle" />,
  other: <Dot className="text-subtle" />,
};

/** Items (and their parents) whose name contains `q`. */
function filterTree(items: OutlineItem[], q: string): OutlineItem[] {
  if (!q) return items;
  return items.flatMap((it) => {
    const children = filterTree(it.children, q);
    return it.name.toLowerCase().includes(q) || children.length > 0 ? [{ ...it, children }] : [];
  });
}

/** The innermost item that contains `line`. */
function itemAt(items: OutlineItem[], line: number): OutlineItem | null {
  for (const it of items) {
    if (line >= it.line && line <= it.endLine) return itemAt(it.children, line) ?? it;
  }
  return null;
}

export function OutlinePanel({ tab }: { tab: EditorTab }) {
  const { t } = useTranslation();
  const w = useEditor((s) => s.workspaces[tab.id]);
  const group = w ? activeGroup(w) : null;
  const docId = group?.active ?? null;
  const doc = useEditor((s) => (docId ? s.docs[docId] : undefined));
  const [outline, setOutline] = useState<{ docId: string; items: OutlineItem[] | null } | null>(
    null,
  );
  const [filter, setFilter] = useState('');
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const cursor = useCursor((s) => (s.info?.groupId === group?.id ? s.info : null));
  const ready = doc?.state === 'ready';

  // The outline follows the document's edits (and its language server's answers).
  useEffect(() => {
    if (!docId || !ready) return;
    const model = modelOf(docId);
    if (!model) return;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let stale = false;
    const update = () => {
      void outlineFor(model).then((items) => {
        if (!stale) setOutline({ docId, items });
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

  const items = outline?.docId === docId ? outline.items : null;
  const q = filter.trim().toLowerCase();
  const shown = useMemo(() => filterTree(items ?? [], q), [items, q]);
  const current = cursor && items ? itemAt(items, cursor.line) : null;

  const go = (it: OutlineItem) => {
    if (!group) return;
    const ed = editorOfGroup(group.id);
    if (!ed) return;
    ed.setPosition({ lineNumber: it.line, column: it.column });
    ed.revealLineInCenterIfOutsideViewport(it.line);
    ed.focus();
  };

  const row = (it: OutlineItem, depth: number, key: string): ReactNode => {
    const open = q !== '' || !collapsed.has(key);
    const hasChildren = it.children.length > 0;
    return (
      <div
        key={key}
        role="treeitem"
        aria-expanded={hasChildren ? open : undefined}
        aria-selected={current === it}
      >
        <div
          className={cn(
            'hover:bg-text/[0.06] flex h-7 items-center gap-1 rounded-md pr-2 text-[13px]',
            current === it && 'bg-accent-soft text-accent-text',
          )}
          style={{ paddingLeft: 4 + depth * 14 }}
        >
          {hasChildren ? (
            <button
              type="button"
              aria-label={open ? t('editor.collapse') : t('editor.expand')}
              onClick={() =>
                setCollapsed((c) => {
                  const n = new Set(c);
                  if (n.has(key)) n.delete(key);
                  else n.add(key);
                  return n;
                })
              }
              className="text-subtle flex size-4 shrink-0 items-center justify-center"
            >
              <ChevronRight className={cn('size-3.5 transition-transform', open && 'rotate-90')} />
            </button>
          ) : (
            <span className="size-4 shrink-0" />
          )}
          <button
            type="button"
            onClick={() => go(it)}
            className="flex min-w-0 flex-1 items-center gap-1.5 text-left [&>svg]:size-3.5 [&>svg]:shrink-0"
          >
            {ICONS[it.kind]}
            <span className="text-text min-w-0 truncate">{it.name}</span>
            {it.detail ? (
              <span className="text-subtle min-w-0 truncate text-[11.5px]">{it.detail}</span>
            ) : null}
          </button>
        </div>
        {hasChildren && open
          ? it.children.map((c, i) => row(c, depth + 1, `${key}/${String(i)}:${c.name}`))
          : null}
      </div>
    );
  };

  let body: ReactNode;
  if (!doc) body = t('editor.outlineNoFile');
  else if (doc.viewer !== 'text' && doc.viewer !== 'markdown') body = t('editor.outlineNone');
  else if (outline?.docId !== docId) body = null;
  else if (items === null || items.length === 0) body = t('editor.outlineNone');
  else if (shown.length === 0) body = t('editor.outlineNoMatch');
  else body = undefined;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex h-10 shrink-0 items-center px-3">
        <span className="text-subtle flex-1 truncate text-[11px] font-extrabold tracking-[0.1em] uppercase">
          {t('editor.outline')}
        </span>
      </div>
      <div className="relative shrink-0 px-2 pb-2">
        <Search className="text-subtle absolute top-1/2 left-4 size-3.5 -translate-y-[calc(50%+4px)]" />
        <Input
          aria-label={t('editor.outlineFilter')}
          placeholder={t('editor.outlineFilter')}
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
          className="h-8 pl-7 text-[12.5px]"
        />
      </div>
      <div
        role="tree"
        aria-label={t('editor.outline')}
        className="min-h-0 flex-1 overflow-y-auto px-1 pb-2"
      >
        {body === undefined ? (
          shown.map((it, i) => row(it, 0, `${String(i)}:${it.name}`))
        ) : body ? (
          <p className="text-subtle px-3 py-2 text-[12.5px]">{body}</p>
        ) : null}
      </div>
    </div>
  );
}
