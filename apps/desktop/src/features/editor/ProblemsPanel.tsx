// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * The problems view of the project explorer: errors and warnings of the open documents, grouped
 * by file; a click jumps to the spot. With the local AI, "Fix with AI" next to a problem asks
 * the model for a fix of its lines.
 */
import { ChevronRight, CircleAlert, CircleX, Info, Lightbulb, Sparkles } from 'lucide-react';
import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { cn } from '@/lib/cn';

import { EntryIcon } from '../files/fileIcons';
import { useAiShown } from './ai/availability';
import { fixProblem } from './ai/session';
import { docOfUri } from './documents';
import { monacoIfLoaded } from './monaco/loader';
import { openDoc, openInEditor } from './open';
import { useProblems, type Problem } from './problems';
import { updateDoc, useEditor, type EditorDoc } from './store';

const ICON = {
  error: <CircleX className="text-danger size-3.5 shrink-0" />,
  warning: <CircleAlert className="text-warning size-3.5 shrink-0" />,
  info: <Info className="text-info size-3.5 shrink-0" />,
  hint: <Lightbulb className="text-subtle size-3.5 shrink-0" />,
};

/** Whether "Fix with AI" can change the document (a text document that is not read-only). */
function fixable(doc: EditorDoc | undefined): boolean {
  return Boolean(doc && (doc.viewer === 'text' || doc.viewer === 'markdown') && !doc.readOnly);
}

/** Problems of the open documents; files open beside (or in) pane `near`. */
export function ProblemsPanel({ near }: { near?: string | undefined }) {
  const { t } = useTranslation();
  const byUri = useProblems((s) => s.byUri);
  const docs = useEditor((s) => s.docs);
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const aiShown = useAiShown();
  const files = useMemo(() => {
    const monaco = monacoIfLoaded();
    return Object.entries(byUri)
      .map(([uri, list]) => {
        const id = monaco ? docOfUri(monaco.Uri.parse(uri)) : null;
        return { uri, id, doc: id ? docs[id] : undefined, list };
      })
      .filter((f) => f.doc)
      .sort((a, b) => (a.doc?.name ?? '').localeCompare(b.doc?.name ?? ''));
  }, [byUri, docs]);

  /** Shows the problem's spot; returns the editor pane it shows in. */
  const jump = (docId: string, p: Problem): string => {
    const doc = docs[docId];
    const at = near ? { near } : {};
    if (doc?.ref) return openInEditor({ ...doc.ref, ...at, line: p.line, column: p.column });
    const paneId = openDoc(docId, null, at);
    updateDoc(docId, { reveal: { line: p.line, column: p.column } });
    return paneId;
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex h-10 shrink-0 items-center px-3">
        <span className="text-subtle flex-1 text-[12px] font-medium">{t('editor.problems')}</span>
      </div>
      {files.length === 0 ? (
        <p className="text-subtle px-3 py-2 text-[12.5px]">{t('editor.noProblems')}</p>
      ) : null}
      <div
        role="tree"
        aria-label={t('editor.problems')}
        className="min-h-0 flex-1 overflow-y-auto px-1 pb-2"
      >
        {files.map(({ uri, id, doc, list }) => {
          const open = !collapsed.has(uri);
          return (
            <div key={uri} role="treeitem" aria-expanded={open} aria-selected={false}>
              <button
                type="button"
                onClick={() =>
                  setCollapsed((c) => {
                    const n = new Set(c);
                    if (n.has(uri)) n.delete(uri);
                    else n.add(uri);
                    return n;
                  })
                }
                className="hover:bg-text/[0.05] flex h-7 w-full items-center gap-1.5 rounded-md px-1 text-left text-[13px] pointer-coarse:h-11"
              >
                <ChevronRight
                  className={cn(
                    'text-subtle size-3.5 shrink-0 transition-transform',
                    open && 'rotate-90',
                  )}
                />
                <EntryIcon name={doc?.name ?? ''} kind="file" className="size-3.5" />
                <span className="text-text min-w-0 flex-1 truncate font-semibold">{doc?.name}</span>
                <span className="bg-text/[0.08] text-muted rounded-full px-1.5 text-[11px] font-medium tabular-nums">
                  {list.length}
                </span>
              </button>
              {open && id
                ? list.map((p, i) => (
                    <div
                      key={`${String(i)}:${String(p.line)}:${String(p.column)}`}
                      className="group/problem relative"
                    >
                      <button
                        type="button"
                        onClick={() => jump(id, p)}
                        className={cn(
                          'hover:bg-text/[0.05] flex w-full items-start gap-2 rounded-md py-1 pr-2 pl-7 text-left text-[12.5px]',
                          aiShown && fixable(doc) && 'pr-8',
                        )}
                      >
                        <span className="mt-0.5">{ICON[p.severity]}</span>
                        <span className="text-text min-w-0 flex-1 break-words">
                          {p.message}
                          <span className="text-subtle ml-1.5 text-[11.5px] whitespace-nowrap">
                            {[p.source, p.code].filter(Boolean).join(' ')} [{p.line}, {p.column}]
                          </span>
                        </span>
                      </button>
                      {aiShown && fixable(doc) ? (
                        <button
                          type="button"
                          aria-label={t('editorAi.fixProblem', { message: p.message })}
                          title={t('editorAi.fix')}
                          onClick={() => void fixProblem(id, p, () => jump(id, p))}
                          className="text-muted hover:text-accent-text hover:bg-text/[0.08] absolute top-0.5 right-1 flex size-6 items-center justify-center rounded-md opacity-0 group-hover/problem:opacity-100 focus-visible:opacity-100 pointer-coarse:size-10 pointer-coarse:opacity-100"
                        >
                          <Sparkles className="size-3.5" />
                        </button>
                      ) : null}
                    </div>
                  ))
                : null}
            </div>
          );
        })}
      </div>
    </div>
  );
}
