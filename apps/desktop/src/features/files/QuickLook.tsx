// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Quick look: a read-only preview of the selected entry beside the Files list (images, video,
 * audio and PDFs in their viewers, text highlighted, Markdown rendered), with its details and
 * ways to open it.
 */
import { useQuery } from '@tanstack/react-query';
import { ExternalLink, FileText, Folder, X } from 'lucide-react';
import { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/controls';
import { commands, errorMessage, type FileEntry, type FsSource } from '@/lib/ipc';

import { detectLanguage, viewerFor } from '../editor/fileTypes';
import { loadMonaco } from '../editor/monaco/loader';
import { registerExtraLanguages } from '../editor/monaco/languages';
import { openFolder, openInEditor } from '../editor/open';
import { docKey, sourceKey, type EditorDoc } from '../editor/store';
import { ImageViewer } from '../editor/viewers/ImageViewer';
import { renderMarkdown } from '../editor/viewers/markdown';
import { loadImages } from '../editor/viewers/MarkdownView';
import { MediaViewer } from '../editor/viewers/MediaViewer';
import { formatBytes } from '../editor/viewers/common';
import { openWithSystem } from './actions';
import { EntryIcon } from './fileIcons';

const PdfViewer = lazy(() =>
  import('../editor/viewers/PdfViewer').then((m) => ({ default: m.PdfViewer })),
);

/** Text previews stop after this much of the file. */
const TEXT_LIMIT = 256 * 1024;

/** A stand-in document for the media viewers (not added to the editor). */
function previewDoc(source: FsSource, e: FileEntry): EditorDoc {
  const ref = { source, path: e.path };
  return {
    id: `preview:${docKey(ref)}`,
    ref,
    name: e.name,
    viewer: viewerFor(e.name),
    diff: null,
    language: 'plaintext',
    state: 'ready',
    error: null,
    dirty: false,
    saving: false,
    version: `${String(e.size ?? 0)}:${String(e.modified ?? 0)}`,
    encoding: 'utf8',
    eol: 'LF',
    readOnly: true,
    binary: false,
    tooLarge: false,
    size: e.size ?? null,
    changedOnDisk: false,
    deleted: false,
    reveal: null,
  };
}

function MarkdownPreview({
  source,
  entry,
  text,
}: {
  source: FsSource;
  entry: FileEntry;
  text: string;
}) {
  const body = useRef<HTMLElement>(null);
  const html = useMemo(() => renderMarkdown(text.slice(0, 64 * 1024)), [text]);
  useEffect(() => {
    const el = body.current;
    if (!el) return;
    let cancelled = false;
    loadImages(el, { source, path: entry.path }, () => cancelled);
    return () => {
      cancelled = true;
    };
  }, [html, source, entry.path]);
  return (
    <article
      ref={body}
      className="md-preview text-[13px]"
      // Sanitised by renderMarkdown.
      dangerouslySetInnerHTML={{ __html: html }}
    />
  );
}

function TextPreview({ source, entry }: { source: FsSource; entry: FileEntry }) {
  const { t } = useTranslation();
  const markdown = viewerFor(entry.name) === 'markdown';
  const file = useQuery({
    queryKey: ['quickLook', sourceKey(source), entry.path, entry.modified],
    queryFn: () => commands.fsReadText(source, entry.path, TEXT_LIMIT),
    retry: false,
  });
  const [html, setHtml] = useState<string | null>(null);
  const text = file.data?.text ?? null;
  useEffect(() => {
    if (text === null || markdown) return;
    let cancelled = false;
    void loadMonaco().then(async (monaco) => {
      registerExtraLanguages(monaco);
      const known = new Set(monaco.languages.getLanguages().map((l) => l.id));
      const lang = detectLanguage(entry.name, text, known);
      const lines = text.split('\n').slice(0, 400).join('\n');
      const colored = await monaco.editor.colorize(lines, known.has(lang) ? lang : 'plaintext', {
        tabSize: 2,
      });
      if (!cancelled) setHtml(colored);
    });
    return () => {
      cancelled = true;
    };
  }, [text, markdown, entry.name]);

  if (file.isLoading) return <Spinner />;
  if (file.error) return <p className="text-danger text-[12.5px]">{errorMessage(file.error)}</p>;
  if (file.data?.binary || file.data?.tooLarge || text === null)
    return <p className="text-subtle text-[12.5px]">{t('files.noPreview')}</p>;
  if (markdown) return <MarkdownPreview source={source} entry={entry} text={text} />;
  return (
    <pre className="text-text font-mono text-[11.5px] leading-[1.5] whitespace-pre">
      {html === null ? (
        text.slice(0, 20_000)
      ) : (
        // Monaco's colorizer escapes the text and only adds spans.
        <code dangerouslySetInnerHTML={{ __html: html }} />
      )}
    </pre>
  );
}

export function QuickLook({
  source,
  entry,
  onClose,
}: {
  source: FsSource;
  entry: FileEntry | null;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const viewer = entry ? viewerFor(entry.name) : 'text';
  const doc = entry && entry.kind !== 'dir' ? previewDoc(source, entry) : null;
  return (
    <aside
      aria-label={t('files.quickLook')}
      className="border-border bg-sidebar glass flex w-[380px] shrink-0 flex-col border-l"
    >
      <div className="flex h-10 shrink-0 items-center gap-2 border-b border-[var(--border)] pr-1.5 pl-3">
        <span className="text-subtle flex-1 text-[11px] font-extrabold tracking-[0.1em] uppercase">
          {t('files.quickLook')}
        </span>
        <button
          type="button"
          aria-label={t('common.close')}
          onClick={onClose}
          className="text-muted hover:bg-text/[0.08] hover:text-text flex size-7 items-center justify-center rounded-full"
        >
          <X className="size-3.5" />
        </button>
      </div>
      {!entry ? (
        <p className="text-subtle p-4 text-[13px]">{t('files.selectToPreview')}</p>
      ) : (
        <>
          <div className="relative min-h-0 flex-1 overflow-auto">
            {entry.kind === 'dir' ? (
              <div className="flex h-full items-center justify-center">
                <Folder className="text-info size-20 fill-current/20" />
              </div>
            ) : doc && viewer === 'image' ? (
              <ImageViewer key={entry.path} doc={doc} />
            ) : doc && (viewer === 'video' || viewer === 'audio') ? (
              <MediaViewer key={entry.path} doc={doc} kind={viewer} visible />
            ) : doc && viewer === 'pdf' ? (
              <Suspense fallback={<Spinner />}>
                <PdfViewer key={entry.path} doc={doc} />
              </Suspense>
            ) : viewer === 'hex' || viewer === 'archive' ? (
              <div className="flex h-full items-center justify-center">
                <EntryIcon name={entry.name} kind="file" className="size-20" />
              </div>
            ) : (
              <div className="p-3">
                <TextPreview source={source} entry={entry} />
              </div>
            )}
          </div>
          <div className="shrink-0 border-t border-[var(--border)] p-3">
            <div className="mb-2 flex items-center gap-2">
              <EntryIcon name={entry.name} kind={entry.kind} />
              <span
                className="text-text min-w-0 flex-1 truncate text-[13.5px] font-bold"
                title={entry.path}
              >
                {entry.name}
              </span>
            </div>
            <dl className="text-subtle grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 text-[12px]">
              {entry.kind !== 'dir' ? (
                <>
                  <dt>{t('sftp.size')}</dt>
                  <dd className="text-muted">{formatBytes(entry.size ?? null)}</dd>
                </>
              ) : null}
              <dt>{t('sftp.modified')}</dt>
              <dd className="text-muted">
                {entry.modified
                  ? new Date(entry.modified).toLocaleString(undefined, {
                      dateStyle: 'medium',
                      timeStyle: 'short',
                    })
                  : '—'}
              </dd>
              <dt>{t('files.permissions')}</dt>
              <dd className="text-muted font-mono">{entry.permissions}</dd>
              <dt>{t('files.path')}</dt>
              <dd className="text-muted truncate" title={entry.path}>
                {entry.path}
              </dd>
            </dl>
            <div className="mt-3 flex gap-2">
              {entry.kind === 'dir' ? (
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() => void openFolder(source, entry.path)}
                >
                  <FileText className="size-3.5" />
                  {t('files.openFolderInEditor')}
                </Button>
              ) : (
                <>
                  <Button
                    size="sm"
                    variant="primary"
                    onClick={() => void openInEditor({ source, path: entry.path })}
                  >
                    <FileText className="size-3.5" />
                    {t('editor.open')}
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => openWithSystem({ source, path: entry.path })}
                  >
                    <ExternalLink className="size-3.5" />
                    {t('files.openWithSystem')}
                  </Button>
                </>
              )}
            </div>
          </div>
        </>
      )}
    </aside>
  );
}
