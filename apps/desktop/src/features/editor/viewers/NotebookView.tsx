// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Jupyter notebooks (`.ipynb`), read-only: markdown cells rendered (and sanitised) like the
 * Markdown preview, code cells highlighted like the editor with their execution counts, and their
 * outputs — streams, plain text, images, sanitised HTML, Markdown, JSON and error tracebacks with
 * their terminal colours. Cells render in batches as they are scrolled to, so large notebooks
 * open quickly. A switch shows the notebook's JSON in the editor (with the data tree).
 */
import { BookOpen, Braces } from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type CSSProperties, type MouseEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { create } from 'zustand';

import { Button } from '@/components/ui/button';
import { Segmented, Spinner } from '@/components/ui/controls';
import { EmptyState } from '@/components/ui/misc';
import { cn } from '@/lib/cn';

import { confirmAndOpen } from '../../terminal/links';
import { modelOf } from '../documents';
import { loadMonaco } from '../monaco/loader';
import { openInEditor } from '../open';
import type { EditorDoc } from '../store';
import { rememberViewMode, useRememberedViewMode } from '../viewModes';
import { ansiToSegments, type AnsiSegment } from './ansi';
import { BarText, Gap } from './common';
import { DataView } from './DataView';
import { isExternal, isRelative, renderMarkdown } from './markdown';
import { highlightCode, loadImages } from './MarkdownView';
import {
  imageSrc,
  parseNotebook,
  sanitizeHtml,
  withAttachments,
  type Notebook,
  type NotebookCell,
  type NotebookOutput,
} from './notebook';
import { resolvePath } from './paths';

type NotebookMode = 'notebook' | 'json';

const NOTEBOOK_MODES: readonly NotebookMode[] = ['notebook', 'json'];

/** The mode of each notebook (until it is closed). */
const useModes = create<{ byDoc: Record<string, NotebookMode> }>()(() => ({ byDoc: {} }));

/** Cells rendered at first and added each time the end is scrolled to. */
const BATCH = 30;
/** Longer text outputs are cut (with a button to show all). */
const MAX_TEXT = 60_000;

function useNotebook(doc: EditorDoc, active: boolean) {
  const [state, setState] = useState<{ nb: Notebook | null; error: string | null }>({
    nb: null,
    error: null,
  });
  const ready = doc.state === 'ready';
  useEffect(() => {
    const model = modelOf(doc.id);
    if (!active || !ready || !model) return;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const update = () => {
      try {
        setState({ nb: parseNotebook(model.getValue()), error: null });
      } catch (e) {
        setState((s) => ({ nb: s.nb, error: e instanceof Error ? e.message : String(e) }));
      }
    };
    update();
    const sub = model.onDidChangeContent(() => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(update, 300);
    });
    return () => {
      sub.dispose();
      if (timer) clearTimeout(timer);
    };
  }, [doc.id, ready, active]);
  return state;
}

const STANDARD = 16;

function ansiStyle(s: AnsiSegment): { className: string; style: CSSProperties | undefined } {
  let fg = s.fg;
  let bg = s.bg;
  if (s.inverse) [fg, bg] = [bg ?? 'var(--surface-1)', fg ?? 'var(--text)'];
  const style: CSSProperties = {};
  const classes: string[] = [];
  if (typeof fg === 'number' && fg < STANDARD) classes.push(`ansi-fg-${String(fg)}`);
  else if (fg !== undefined) style.color = String(fg);
  if (typeof bg === 'number' && bg < STANDARD) classes.push(`ansi-bg-${String(bg)}`);
  else if (bg !== undefined) style.backgroundColor = String(bg);
  if (s.bold) classes.push('font-bold');
  if (s.dim) classes.push('opacity-70');
  if (s.italic) classes.push('italic');
  if (s.underline) classes.push('underline');
  return { className: classes.join(' '), style: Object.keys(style).length ? style : undefined };
}

/** Program output with its terminal colours (cut when very long). */
function TextOutput({ text, className }: { text: string; className?: string }) {
  const { t } = useTranslation();
  const [all, setAll] = useState(false);
  const cut = !all && text.length > MAX_TEXT;
  const segments = useMemo(() => ansiToSegments(cut ? text.slice(0, MAX_TEXT) : text), [text, cut]);
  return (
    <div className={className}>
      <pre className="overflow-x-auto px-3 py-2 font-mono text-[12.5px] leading-[1.5] whitespace-pre-wrap">
        {segments.map((s, i) => {
          if (!s.fg && !s.bg && !s.bold && !s.dim && !s.italic && !s.underline && !s.inverse)
            return s.text;
          const { className: c, style } = ansiStyle(s);
          return (
            <span key={i} className={c} style={style}>
              {s.text}
            </span>
          );
        })}
      </pre>
      {cut ? (
        <Button size="sm" variant="ghost" className="mx-2 mb-2" onClick={() => setAll(true)}>
          {t('notebook.showAll', { size: Math.round(text.length / 1024) })}
        </Button>
      ) : null}
    </div>
  );
}

/** Sanitised HTML (rendered markdown or an HTML output). */
function Html({ html, className, doc }: { html: string; className: string; doc: EditorDoc }) {
  const el = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const node = el.current;
    if (!node) return;
    let cancelled = false;
    if (doc.ref) loadImages(node, doc.ref, () => cancelled);
    highlightCode(node, () => cancelled);
    return () => {
      cancelled = true;
    };
  }, [html, doc.ref]);
  return (
    <div
      ref={el}
      className={className}
      // Sanitised by DOMPurify (renderMarkdown, sanitizeHtml).
      dangerouslySetInnerHTML={{ __html: html }}
    />
  );
}

function Output({ out, doc }: { out: NotebookOutput; doc: EditorDoc }) {
  const { t } = useTranslation();
  if (out.type === 'stream')
    return (
      <TextOutput
        text={out.text}
        className={cn(out.name === 'stderr' && 'bg-danger-soft/50 rounded-md')}
      />
    );
  if (out.type === 'error')
    return (
      <div data-output="error" className="bg-danger-soft/50 rounded-md">
        <TextOutput text={out.traceback || `${out.ename}: ${out.evalue}`} />
      </div>
    );
  const { mime, data } = out;
  if (mime.startsWith('image/'))
    return (
      <img
        src={imageSrc(mime, data)}
        alt={t('notebook.imageOutput')}
        className="my-1 max-w-full self-start rounded-md bg-white"
      />
    );
  if (mime === 'text/html')
    return <Html html={sanitizeHtml(data)} className="nb-html md-preview px-3 py-2" doc={doc} />;
  if (mime === 'text/markdown')
    return <Html html={renderMarkdown(data)} className="md-preview px-3 py-2" doc={doc} />;
  return <TextOutput text={data} />;
}

function Prompt({ label, count }: { label: string; count: number | null }) {
  return (
    <span className="text-subtle w-16 shrink-0 pt-2 text-right font-mono text-[11.5px] select-none">
      {label}&nbsp;[{count ?? ' '}]:
    </span>
  );
}

function CodeCell({
  cell,
  language,
  doc,
}: {
  cell: NotebookCell;
  language: string;
  doc: EditorDoc;
}) {
  const [html, setHtml] = useState<string | null>(null);
  useEffect(() => {
    let cancelled = false;
    void loadMonaco().then(async (monaco) => {
      const known = monaco.languages
        .getLanguages()
        .find((l) => l.id === language || l.aliases?.some((a) => a.toLowerCase() === language));
      const colored = await monaco.editor.colorize(cell.source, known?.id ?? 'plaintext', {
        tabSize: 4,
      });
      if (!cancelled) setHtml(colored);
    });
    return () => {
      cancelled = true;
    };
  }, [cell.source, language]);
  return (
    <div data-cell="code" className="flex flex-col gap-1">
      <div className="flex gap-2">
        <Prompt label="In" count={cell.executionCount} />
        <pre className="bg-surface-2 min-w-0 flex-1 overflow-x-auto rounded-lg border border-[var(--border)] px-3 py-2 font-mono text-[12.5px] leading-[1.5]">
          {html === null ? (
            <code>{cell.source}</code>
          ) : (
            // Monaco's colorizer escapes the source.
            <code dangerouslySetInnerHTML={{ __html: html }} />
          )}
        </pre>
      </div>
      {cell.outputs.map((o, i) => (
        <div key={i} className="flex gap-2">
          {/* Results carry the execution count; streams, displays and errors do not. */}
          {o.type === 'data' && o.executionCount !== null ? (
            <Prompt label="Out" count={o.executionCount} />
          ) : (
            <span className="w-16 shrink-0" />
          )}
          <div className="flex min-w-0 flex-1 flex-col">
            <Output out={o} doc={doc} />
          </div>
        </div>
      ))}
    </div>
  );
}

function Cell({ cell, language, doc }: { cell: NotebookCell; language: string; doc: EditorDoc }) {
  const html = useMemo(
    () =>
      cell.kind === 'markdown'
        ? renderMarkdown(withAttachments(cell.source, cell.attachments))
        : '',
    [cell],
  );
  if (cell.kind === 'code') return <CodeCell cell={cell} language={language} doc={doc} />;
  if (cell.kind === 'raw')
    return (
      <div className="flex gap-2">
        <span className="w-16 shrink-0" />
        <pre className="text-muted min-w-0 flex-1 overflow-x-auto px-3 py-2 font-mono text-[12.5px]">
          {cell.source}
        </pre>
      </div>
    );
  return (
    <div data-cell="markdown" className="flex gap-2">
      <span className="w-16 shrink-0" />
      <Html html={html} className="md-preview min-w-0 flex-1 px-3" doc={doc} />
    </div>
  );
}

function Cells({ nb, doc }: { nb: Notebook; doc: EditorDoc }) {
  const { t } = useTranslation();
  const [shown, setShown] = useState(BATCH);
  const end = useRef<HTMLDivElement>(null);
  const more = shown < nb.cells.length;

  // More cells as the end comes into view.
  useEffect(() => {
    const el = end.current;
    if (!el || !more) return;
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) setShown((n) => n + BATCH);
      },
      { rootMargin: '600px' },
    );
    io.observe(el);
    return () => io.disconnect();
  }, [more, shown]);

  const onClick = (e: MouseEvent) => {
    const a = (e.target as HTMLElement).closest('a');
    if (!a) return;
    e.preventDefault();
    const href = a.getAttribute('href') ?? '';
    if (href.startsWith('#')) {
      const id = decodeURIComponent(href.slice(1));
      (e.currentTarget as HTMLElement)
        .querySelector(`#${CSS.escape(id)}`)
        ?.scrollIntoView({ block: 'start', behavior: 'smooth' });
    } else if (isExternal(href)) {
      void confirmAndOpen(href);
    } else if (isRelative(href) && doc.ref) {
      const dir = doc.ref.path.replace(/[\\/][^\\/]*$/, '');
      openInEditor({
        source: doc.ref.source,
        path: resolvePath(dir, decodeURI(href.split('#')[0] ?? '')),
      });
    }
  };

  return (
    // Links inside rendered cells are handled here.
    // eslint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-static-element-interactions
    <div onClick={onClick} className="mx-auto flex max-w-[980px] flex-col gap-4 px-4 py-5">
      {nb.cells.slice(0, shown).map((c, i) => (
        <Cell key={i} cell={c} language={nb.language} doc={doc} />
      ))}
      {more ? (
        <div
          ref={end}
          className="text-subtle flex items-center justify-center gap-2 py-4 text-[12.5px]"
        >
          <Spinner />
          {t('notebook.moreCells', { count: nb.cells.length - shown })}
        </div>
      ) : null}
    </div>
  );
}

export function NotebookView({
  paneId,
  doc,
  visible,
}: {
  paneId: string;
  doc: EditorDoc;
  visible: boolean;
}) {
  const { t } = useTranslation();
  const stored = useModes((s) => s.byDoc[doc.id]);
  const remembered = useRememberedViewMode('notebook', doc.name, NOTEBOOK_MODES);
  const mode = stored ?? remembered ?? 'notebook';
  const setMode = (m: NotebookMode) => {
    useModes.setState((s) => ({ byDoc: { ...s.byDoc, [doc.id]: m } }));
    void rememberViewMode('notebook', doc.name, m);
  };
  const { nb, error } = useNotebook(doc, mode === 'notebook');

  if (mode === 'json')
    return (
      <DataView
        paneId={paneId}
        doc={doc}
        visible={visible}
        flavour="json"
        leading={<ModeSwitch mode={mode} onChange={setMode} />}
      />
    );

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex h-9 shrink-0 items-center gap-2 border-b border-[var(--border)] px-2">
        <ModeSwitch mode={mode} onChange={setMode} />
        <Gap />
        {nb ? (
          <BarText>
            {[nb.kernel, t('notebook.cells', { count: nb.cells.length })]
              .filter(Boolean)
              .join(' · ')}
          </BarText>
        ) : null}
      </div>
      {error && nb ? (
        <div
          role="alert"
          className="bg-danger-soft text-text shrink-0 border-b border-[var(--border)] px-3 py-1.5 text-[12.5px]"
        >
          {t('notebook.invalid', { error })}
        </div>
      ) : null}
      <div className="bg-surface-1 min-h-0 flex-1 overflow-y-auto">
        {nb ? (
          <Cells nb={nb} doc={doc} />
        ) : error ? (
          <div className="flex h-full items-center justify-center p-6">
            <EmptyState
              icon={<BookOpen />}
              title={t('viewer.cannotShow', { name: doc.name })}
              description={error}
              action={
                <Button variant="secondary" onClick={() => setMode('json')}>
                  <Braces className="size-4" />
                  {t('notebook.showJson')}
                </Button>
              }
            />
          </div>
        ) : (
          <div className="flex h-full items-center justify-center">
            <Spinner />
          </div>
        )}
      </div>
    </div>
  );
}

function ModeSwitch({
  mode,
  onChange,
}: {
  mode: NotebookMode;
  onChange: (m: NotebookMode) => void;
}) {
  const { t } = useTranslation();
  return (
    <Segmented<NotebookMode>
      value={mode}
      onChange={onChange}
      ariaLabel={t('notebook.mode')}
      className="shrink-0 p-0.5 [&>button]:h-6 [&>button]:px-2.5 [&>button]:text-[12px]"
      options={[
        { value: 'notebook', icon: <BookOpen />, label: t('notebook.notebook') },
        { value: 'json', icon: <Braces />, label: t('notebook.json') },
      ]}
    />
  );
}
