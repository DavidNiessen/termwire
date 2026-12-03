// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * The Markdown editor: source, live preview or both side by side (scrolling together), with a
 * formatting toolbar. The preview resolves relative images and links against the file's folder
 * (on its host for remote files), highlights code blocks like the editor does, and its task-list
 * checkboxes toggle the source.
 */
import {
  Bold,
  Code,
  Columns2,
  Eye,
  FileDown,
  Heading,
  Image,
  Italic,
  Link,
  List,
  ListChecks,
  ListOrdered,
  Minus,
  PenLine,
  Quote,
  SquareCode,
  Strikethrough,
  Table,
} from 'lucide-react';
import type { editor as MonacoEditor } from 'monaco-editor';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { create } from 'zustand';

import { Segmented, Tooltip } from '@/components/ui/controls';
import { DropdownMenu } from '@/components/ui/overlay';
import { cn } from '@/lib/cn';
import { useBreakpoint } from '@/lib/platform';
import type { FileRef } from '@/stores/app';

import { confirmAndOpen } from '../../terminal/links';
import { CodeEditor } from '../CodeEditor';
import { modelOf } from '../documents';
import { mediaUrl } from '../media';
import { loadMonaco } from '../monaco/loader';
import { openInEditor } from '../open';
import { useEditorSettings, type MarkdownMode } from '../settings';
import type { EditorDoc } from '../store';
import { rememberViewMode, useRememberedViewMode } from '../viewModes';
import { resolvePath } from './paths';
import { isExternal, isRelative, renderMarkdown, taskLines, toggleTask } from './markdown';
import { exportMarkdown } from './markdownExport';

/** Loads the preview's relative images (`data-src`) from the folder of `ref`. */
export function loadImages(el: HTMLElement, ref: FileRef, cancelled: () => boolean): void {
  const dir = ref.path.replace(/[\\/][^\\/]*$/, '');
  for (const img of el.querySelectorAll<HTMLImageElement>('img[data-src]')) {
    const path = resolvePath(dir, decodeURI(img.dataset.src ?? ''));
    void mediaUrl(ref.source, path)
      .then((url) => {
        if (!cancelled()) img.src = url;
      })
      .catch(() => undefined);
  }
}

/** Highlights the fenced code blocks (`language-…`) of rendered markdown like the editor. */
export function highlightCode(el: HTMLElement, cancelled: () => boolean): void {
  void loadMonaco().then((monaco) => {
    for (const code of el.querySelectorAll<HTMLElement>('pre > code[class*="language-"]')) {
      const lang = /language-([\w+-]+)/.exec(code.className)?.[1] ?? '';
      const known = monaco.languages
        .getLanguages()
        .find((l) => l.id === lang || l.aliases?.includes(lang));
      if (!known) continue;
      void monaco.editor.colorize(code.textContent, known.id, { tabSize: 2 }).then((colored) => {
        if (!cancelled()) code.innerHTML = colored;
      });
    }
  });
}

/** The mode of each Markdown document (until it is closed). */
const useModes = create<{ byDoc: Record<string, MarkdownMode> }>()(() => ({ byDoc: {} }));

const MODES: readonly MarkdownMode[] = ['split', 'preview', 'editor'];

/**
 * The document's mode: the one picked for it, else the one the last file of its type was left
 * in, else the default from the settings.
 */
function useMode(doc: EditorDoc): [MarkdownMode, (m: MarkdownMode) => void] {
  const { settings } = useEditorSettings();
  const compact = useBreakpoint() === 'phone';
  const stored = useModes((s) => s.byDoc[doc.id]);
  const remembered = useRememberedViewMode('markdown', doc.name, MODES);
  const chosen = stored ?? remembered ?? settings.markdownMode;
  const mode = compact && chosen === 'split' ? 'editor' : chosen;
  const { id, name } = doc;
  const set = useCallback(
    (m: MarkdownMode) => {
      useModes.setState((s) => ({ byDoc: { ...s.byDoc, [id]: m } }));
      void rememberViewMode('markdown', name, m);
    },
    [id, name],
  );
  return [mode, set];
}

type Ed = MonacoEditor.IStandaloneCodeEditor;

/** Wraps each selection in `before`…`after` (or inserts them around `placeholder`). */
function wrap(ed: Ed, before: string, after: string, placeholder: string) {
  const model = ed.getModel();
  const sels = ed.getSelections();
  if (!model || !sels) return;
  ed.pushUndoStop();
  ed.executeEdits(
    'markdown',
    sels.map((s) => {
      const text = model.getValueInRange(s);
      return { range: s, text: `${before}${text || placeholder}${after}` };
    }),
  );
  ed.pushUndoStop();
  ed.focus();
}

/** Adds (or removes, if every line has it) `prefix` at the start of the selected lines. */
function prefixLines(ed: Ed, prefix: string | ((i: number) => string), strip: RegExp) {
  const model = ed.getModel();
  const sel = ed.getSelection();
  if (!model || !sel) return;
  const lines: number[] = [];
  for (let l = sel.startLineNumber; l <= sel.endLineNumber; l++) lines.push(l);
  const all = lines.every((l) => strip.test(model.getLineContent(l)));
  ed.pushUndoStop();
  ed.executeEdits(
    'markdown',
    lines.map((l, i) => {
      const text = model.getLineContent(l);
      const p = typeof prefix === 'string' ? prefix : prefix(i);
      const next = all ? text.replace(strip, '') : `${p}${text.replace(strip, '')}`;
      return {
        range: { startLineNumber: l, startColumn: 1, endLineNumber: l, endColumn: text.length + 1 },
        text: next,
      };
    }),
  );
  ed.pushUndoStop();
  ed.focus();
}

/** Inserts a block (table, code fence, rule) on its own lines at the cursor. */
function insertBlock(ed: Ed, block: string) {
  const pos = ed.getPosition();
  const model = ed.getModel();
  if (!pos || !model) return;
  const line = model.getLineContent(pos.lineNumber);
  const text = `${line.trim() ? '\n\n' : ''}${block}\n`;
  const col = model.getLineMaxColumn(pos.lineNumber);
  ed.pushUndoStop();
  ed.executeEdits('markdown', [
    {
      range: {
        startLineNumber: pos.lineNumber,
        startColumn: col,
        endLineNumber: pos.lineNumber,
        endColumn: col,
      },
      text,
    },
  ]);
  ed.pushUndoStop();
  ed.focus();
}

function ToolButton({
  label,
  onClick,
  children,
}: {
  label: string;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <Tooltip content={label}>
      <button
        type="button"
        aria-label={label}
        onClick={onClick}
        className="text-muted hover:bg-text/[0.08] hover:text-text flex size-7 shrink-0 items-center justify-center rounded-md transition-colors [&>svg]:size-4"
      >
        {children}
      </button>
    </Tooltip>
  );
}

function Toolbar({ ed }: { ed: Ed | null }) {
  const { t } = useTranslation();
  if (!ed) return null;
  const sep = <span className="bg-border mx-1 h-4 w-px shrink-0" aria-hidden />;
  return (
    <div className="flex min-w-0 [scrollbar-width:none] items-center gap-0.5 overflow-x-auto">
      <DropdownMenu
        items={[1, 2, 3, 4].map((n) => ({
          label: t('markdown.heading', { n }),
          onSelect: () => prefixLines(ed, `${'#'.repeat(n)} `, /^#{1,6}\s+/),
        }))}
        trigger={
          <button
            type="button"
            aria-label={t('markdown.headings')}
            className="text-muted hover:bg-text/[0.08] hover:text-text flex size-7 shrink-0 items-center justify-center rounded-md"
          >
            <Heading className="size-4" />
          </button>
        }
      />
      <ToolButton
        label={t('markdown.bold')}
        onClick={() => wrap(ed, '**', '**', t('markdown.boldText'))}
      >
        <Bold />
      </ToolButton>
      <ToolButton
        label={t('markdown.italic')}
        onClick={() => wrap(ed, '_', '_', t('markdown.italicText'))}
      >
        <Italic />
      </ToolButton>
      <ToolButton
        label={t('markdown.strikethrough')}
        onClick={() => wrap(ed, '~~', '~~', t('markdown.strikeText'))}
      >
        <Strikethrough />
      </ToolButton>
      <ToolButton label={t('markdown.inlineCode')} onClick={() => wrap(ed, '`', '`', 'code')}>
        <Code />
      </ToolButton>
      {sep}
      <ToolButton
        label={t('markdown.bulletList')}
        onClick={() => prefixLines(ed, '- ', /^\s*[-*+]\s+(\[[ xX]\]\s+)?/)}
      >
        <List />
      </ToolButton>
      <ToolButton
        label={t('markdown.numberedList')}
        onClick={() => prefixLines(ed, (i) => `${String(i + 1)}. `, /^\s*\d+[.)]\s+/)}
      >
        <ListOrdered />
      </ToolButton>
      <ToolButton
        label={t('markdown.taskList')}
        onClick={() => prefixLines(ed, '- [ ] ', /^\s*[-*+]\s+\[[ xX]\]\s+/)}
      >
        <ListChecks />
      </ToolButton>
      <ToolButton label={t('markdown.quote')} onClick={() => prefixLines(ed, '> ', /^>\s?/)}>
        <Quote />
      </ToolButton>
      {sep}
      <ToolButton
        label={t('markdown.link')}
        onClick={() => wrap(ed, '[', '](https://)', t('markdown.linkText'))}
      >
        <Link />
      </ToolButton>
      <ToolButton
        label={t('markdown.image')}
        onClick={() => wrap(ed, '![', '](image.png)', t('markdown.imageText'))}
      >
        <Image />
      </ToolButton>
      <ToolButton label={t('markdown.codeBlock')} onClick={() => insertBlock(ed, '```\ncode\n```')}>
        <SquareCode />
      </ToolButton>
      <ToolButton
        label={t('markdown.table')}
        onClick={() => insertBlock(ed, '| Column | Column |\n| --- | --- |\n| Cell | Cell |')}
      >
        <Table />
      </ToolButton>
      <ToolButton label={t('markdown.rule')} onClick={() => insertBlock(ed, '---')}>
        <Minus />
      </ToolButton>
    </div>
  );
}

function Preview({
  doc,
  ed,
  scrollRef,
}: {
  doc: EditorDoc;
  ed: Ed | null;
  scrollRef: React.RefObject<HTMLDivElement | null>;
}) {
  const [html, setHtml] = useState('');
  const body = useRef<HTMLDivElement>(null);
  const ready = doc.state === 'ready';

  // Render from the model, as it changes.
  useEffect(() => {
    const model = modelOf(doc.id);
    if (!ready || !model) return;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const render = () => setHtml(renderMarkdown(model.getValue()));
    render();
    const sub = model.onDidChangeContent(() => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(render, 120);
    });
    return () => {
      sub.dispose();
      if (timer) clearTimeout(timer);
    };
  }, [doc.id, ready]);

  // After rendering: images from the file's folder, highlighted code, live checkboxes.
  useEffect(() => {
    const el = body.current;
    if (!el) return;
    let cancelled = false;
    if (doc.ref) loadImages(el, doc.ref, () => cancelled);
    highlightCode(el, () => cancelled);
    el.querySelectorAll<HTMLInputElement>('input[type="checkbox"]').forEach((box) => {
      box.disabled = false;
    });
    return () => {
      cancelled = true;
    };
  }, [html, doc.ref]);

  const onClick = (e: React.MouseEvent) => {
    const target = e.target as HTMLElement;
    if (target instanceof HTMLInputElement && target.type === 'checkbox') {
      e.preventDefault();
      const model = modelOf(doc.id);
      if (!model || doc.readOnly) return;
      const boxes = [...(body.current?.querySelectorAll('input[type="checkbox"]') ?? [])];
      const line = taskLines(model.getValue())[boxes.indexOf(target)];
      if (!line) return;
      const text = model.getLineContent(line);
      model.pushEditOperations(
        [],
        [
          {
            range: {
              startLineNumber: line,
              startColumn: 1,
              endLineNumber: line,
              endColumn: text.length + 1,
            },
            text: toggleTask(text),
          },
        ],
        () => null,
      );
      return;
    }
    const a = target.closest('a');
    if (!a) return;
    e.preventDefault();
    const href = a.getAttribute('href') ?? '';
    if (href.startsWith('#')) {
      const id = decodeURIComponent(href.slice(1));
      body.current
        ?.querySelector(`#${CSS.escape(id)}`)
        ?.scrollIntoView({ block: 'start', behavior: 'smooth' });
      return;
    }
    if (isExternal(href)) {
      void confirmAndOpen(href);
      return;
    }
    if (isRelative(href) && doc.ref) {
      const [file = '', anchor] = href.split('#');
      const dir = doc.ref.path.replace(/[\\/][^\\/]*$/, '');
      const line = /^L(\d+)/.exec(anchor ?? '')?.[1];
      openInEditor({
        source: doc.ref.source,
        path: resolvePath(dir, decodeURI(file)),
        ...(line ? { line: Number(line) } : {}),
      });
    }
  };

  const syncing = useRef<'editor' | 'preview' | null>(null);
  // Scrolling the preview scrolls the editor to the same block.
  const onScroll = () => {
    const el = scrollRef.current;
    if (!el || !ed || syncing.current === 'preview') return;
    syncing.current = 'editor';
    const blocks = [...(body.current?.querySelectorAll<HTMLElement>('[data-line]') ?? [])];
    const top = el.scrollTop;
    const block = blocks.findLast((b) => b.offsetTop <= top + 8) ?? blocks[0];
    if (block) ed.setScrollTop(ed.getTopForLineNumber(Number(block.dataset.line)));
    window.setTimeout(() => (syncing.current = null), 80);
  };

  // Scrolling the editor scrolls the preview.
  useEffect(() => {
    if (!ed) return;
    const sub = ed.onDidScrollChange(() => {
      const el = scrollRef.current;
      if (!el || syncing.current === 'editor') return;
      syncing.current = 'preview';
      const first = ed.getVisibleRanges()[0]?.startLineNumber ?? 1;
      const blocks = [...(body.current?.querySelectorAll<HTMLElement>('[data-line]') ?? [])];
      const block = blocks.findLast((b) => Number(b.dataset.line) <= first);
      el.scrollTop = block ? block.offsetTop - 8 : 0;
      window.setTimeout(() => (syncing.current = null), 80);
    });
    return () => sub.dispose();
  }, [ed, scrollRef, syncing]);

  return (
    // Links and task checkboxes inside the rendered document are handled here.
    // eslint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-static-element-interactions
    <div ref={scrollRef} onScroll={onScroll} onClick={onClick} className="h-full overflow-y-auto">
      <article
        ref={body}
        className="md-preview mx-auto max-w-[820px] px-8 py-6"
        // The HTML is sanitised by DOMPurify in renderMarkdown.
        dangerouslySetInnerHTML={{ __html: html }}
      />
    </div>
  );
}

export function MarkdownView({
  paneId,
  doc,
  visible,
}: {
  paneId: string;
  doc: EditorDoc;
  visible: boolean;
}) {
  const { t } = useTranslation();
  const [mode, setMode] = useMode(doc);
  const [ed, setEd] = useState<Ed | null>(null);
  const previewScroll = useRef<HTMLDivElement>(null);
  const onEditor = useCallback((e: Ed | null) => setEd(e), []);
  const compact = useBreakpoint() === 'phone';

  // Mod+Shift+V in this pane: preview on/off.
  useEffect(() => {
    const on = (e: Event) => {
      if ((e as CustomEvent<string>).detail !== paneId) return;
      setMode(
        mode === 'editor'
          ? compact
            ? 'preview'
            : 'split'
          : mode === 'split'
            ? 'preview'
            : 'editor',
      );
    };
    window.addEventListener('termwire:markdown-preview', on);
    return () => window.removeEventListener('termwire:markdown-preview', on);
  }, [paneId, mode, setMode, compact]);

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex h-9 shrink-0 items-center gap-2 border-b border-[var(--border)] px-2">
        <Segmented<MarkdownMode>
          value={mode}
          onChange={setMode}
          ariaLabel={t('markdown.mode')}
          className="shrink-0 p-0.5 [&>button]:h-6 [&>button]:px-2.5 [&>button]:text-[12px]"
          options={[
            { value: 'editor', icon: <PenLine />, label: t('markdown.source') },
            ...(compact
              ? []
              : [{ value: 'split' as const, icon: <Columns2 />, label: t('markdown.split') }]),
            { value: 'preview', icon: <Eye />, label: t('markdown.preview') },
          ]}
        />
        {mode !== 'preview' && !doc.readOnly ? <Toolbar ed={ed} /> : null}
        <span className="min-w-0 flex-1" />
        <ToolButton
          label={t('markdown.export')}
          onClick={() => {
            const model = modelOf(doc.id);
            if (model) void exportMarkdown(doc, model.getValue());
          }}
        >
          <FileDown />
        </ToolButton>
      </div>
      <div className="flex min-h-0 flex-1">
        <div className={cn('min-w-0 flex-1', mode === 'preview' && 'hidden')}>
          <CodeEditor paneId={paneId} docId={doc.id} visible={visible} onEditor={onEditor} />
        </div>
        {mode !== 'editor' ? (
          <div
            className={cn(
              'bg-surface-1 min-w-0 flex-1',
              mode === 'split' && 'border-l border-[var(--border)]',
            )}
          >
            <Preview doc={doc} ed={mode === 'split' ? ed : null} scrollRef={previewScroll} />
          </div>
        ) : null}
      </div>
    </div>
  );
}
