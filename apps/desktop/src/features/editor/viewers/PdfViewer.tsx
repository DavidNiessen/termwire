// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * PDF documents with pdf.js (bundled with its worker, evaluation of PDF scripts off): pages
 * rendered as they scroll into view, selectable text, zoom (fit width or a percentage) and a
 * page counter. The file streams over `twfile:` with range requests, so large PDFs open fast.
 */
import { ChevronDown, ChevronUp, Maximize, Minus, Plus, Search } from 'lucide-react';
import type * as PdfJsModule from 'pdfjs-dist/legacy/build/pdf.mjs';
import type { PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { Spinner } from '@/components/ui/controls';
import { Input } from '@/components/ui/input';

import type { EditorDoc } from '../store';
import { virtualBytes } from '../virtualFiles';
import { BarText, formatBytes, Gap, ToolButton, useMediaUrl, ViewerBar } from './common';
import { ViewerError } from './ViewerError';

type PdfJs = typeof PdfJsModule;

let loading: Promise<PdfJs> | null = null;

/** pdf.js with its worker (once). */
function loadPdfJs(): Promise<PdfJs> {
  loading ??= (async () => {
    const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
    const { default: PdfWorker } =
      await import('pdfjs-dist/legacy/build/pdf.worker.min.mjs?worker');
    pdfjs.GlobalWorkerOptions.workerPort = new PdfWorker();
    return pdfjs;
  })();
  return loading;
}

const GAP = 16;

/** Marks the text layer spans of a page that contain `query` (lower case). */
function markHits(layer: Element | null, query: string): void {
  if (!layer) return;
  for (const span of layer.querySelectorAll('span')) {
    const hit = query !== '' && span.textContent.toLowerCase().includes(query);
    span.classList.toggle('pdf-hit', hit);
  }
}

function Page({
  pdf,
  pdfjs,
  index,
  scale,
  width,
  height,
  query,
}: {
  pdf: PDFDocumentProxy;
  pdfjs: PdfJs;
  index: number;
  scale: number;
  width: number;
  height: number;
  /** Search text (lower case) to highlight. */
  query: string;
}) {
  const queryRef = useRef(query);
  const box = useRef<HTMLDivElement>(null);
  const [shown, setShown] = useState(false);

  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const io = new IntersectionObserver((e) => setShown(e.some((x) => x.isIntersecting)), {
      rootMargin: '600px 0px',
    });
    io.observe(el);
    return () => io.disconnect();
  }, []);

  useEffect(() => {
    const el = box.current;
    if (!shown || !el) return;
    const run = { cancelled: false };
    const stopped = () => run.cancelled;
    let page: PDFPageProxy | null = null;
    let task: { cancel: () => void } | null = null;
    let text: { cancel: () => void } | null = null;
    void (async () => {
      page = await pdf.getPage(index + 1);
      if (stopped()) return;
      const viewport = page.getViewport({ scale });
      const ratio = window.devicePixelRatio || 1;
      const canvas = document.createElement('canvas');
      canvas.width = Math.floor(viewport.width * ratio);
      canvas.height = Math.floor(viewport.height * ratio);
      canvas.style.width = `${String(viewport.width)}px`;
      canvas.style.height = `${String(viewport.height)}px`;
      canvas.className = 'block';
      const render = page.render({
        canvas,
        viewport,
        transform: ratio === 1 ? undefined : [ratio, 0, 0, ratio, 0, 0],
      });
      task = render;
      await render.promise;
      if (stopped()) return;
      const layer = document.createElement('div');
      layer.className = 'pdf-text-layer';
      el.replaceChildren(canvas, layer);
      const textLayer = new pdfjs.TextLayer({
        textContentSource: page.streamTextContent(),
        container: layer,
        viewport,
      });
      text = textLayer;
      await textLayer.render();
      markHits(layer, queryRef.current);
    })().catch(() => undefined);
    return () => {
      run.cancelled = true;
      task?.cancel();
      text?.cancel();
      page?.cleanup();
    };
  }, [shown, pdf, pdfjs, index, scale]);

  useEffect(() => {
    queryRef.current = query;
    markHits(box.current?.querySelector('.pdf-text-layer') ?? null, query);
  }, [query]);

  return (
    <div
      ref={box}
      data-page={index + 1}
      className="relative mx-auto bg-white shadow-[var(--shadow)]"
      style={
        {
          width,
          height,
          '--total-scale-factor': String(scale),
          '--scale-round-x': '1px',
          '--scale-round-y': '1px',
        } as React.CSSProperties
      }
    />
  );
}

export function PdfViewer({ doc }: { doc: EditorDoc }) {
  const { t } = useTranslation();
  const url = useMediaUrl(doc);
  const [pdfjs, setPdfjs] = useState<PdfJs | null>(null);
  const [pdf, setPdf] = useState<PDFDocumentProxy | null>(null);
  const [sizes, setSizes] = useState<{ w: number; h: number }[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [fit, setFit] = useState(true);
  const [zoom, setZoom] = useState(1);
  const [width, setWidth] = useState(800);
  const [page, setPage] = useState(1);
  const [pageInput, setPageInput] = useState('1');
  const [search, setSearch] = useState('');
  // Pages with hits, for the query they were found for.
  const [found, setFound] = useState<{
    pdf: PDFDocumentProxy;
    query: string;
    pages: number[];
  } | null>(null);
  // Page texts of the document they were read from (a changed file is read again).
  const texts = useRef<{ pdf: PDFDocumentProxy | null; pages: Map<number, string> }>({
    pdf: null,
    pages: new Map(),
  });
  const box = useRef<HTMLDivElement>(null);
  const query = search.trim().toLowerCase();

  // Pages that contain the search text (page texts are read once and kept).
  useEffect(() => {
    if (!pdf || query === '') return;
    const run = { cancelled: false };
    const timer = setTimeout(() => {
      void (async () => {
        const pages: number[] = [];
        if (texts.current.pdf !== pdf) texts.current = { pdf, pages: new Map() };
        const cache = texts.current.pages;
        for (let i = 1; i <= pdf.numPages; i++) {
          let text = cache.get(i);
          if (text === undefined) {
            const p = await pdf.getPage(i);
            const content = await p.getTextContent();
            text = content.items
              .map((it) => ('str' in it ? it.str : ''))
              .join(' ')
              .toLowerCase();
            cache.set(i, text);
          }
          if (run.cancelled) return;
          if (text.includes(query)) pages.push(i);
        }
        setFound({ pdf, query, pages });
      })();
    }, 250);
    return () => {
      run.cancelled = true;
      clearTimeout(timer);
    };
  }, [pdf, query]);
  const hits = query !== '' && found?.query === query && found.pdf === pdf ? found.pages : null;

  useEffect(() => {
    if (!url.data) return;
    const run = { cancelled: false };
    const stopped = () => run.cancelled;
    let loadingTask: { destroy: () => Promise<void> } | null = null;
    void loadPdfJs()
      .then(async (lib) => {
        // pdf.js no longer evaluates code from documents; XFA forms stay off as well.
        // An archive's entry: its bytes (the webview may not fetch `blob:` URLs).
        const bytes = virtualBytes(doc.id);
        const task = lib.getDocument(
          bytes
            ? { data: bytes.slice(), enableXfa: false }
            : { url: url.data ?? '', enableXfa: false },
        );
        loadingTask = task;
        const d = await task.promise;
        if (stopped()) return;
        // Page sizes for the layout: exact for the first pages, the first page's size for the
        // rest of a long document (reading every page first would make it slow to open).
        const dims: { w: number; h: number }[] = [];
        for (let i = 1; i <= d.numPages; i++) {
          if (i > 50 && dims[0]) {
            dims.push(dims[0]);
            continue;
          }
          const p = await d.getPage(i);
          const v = p.getViewport({ scale: 1 });
          dims.push({ w: v.width, h: v.height });
        }
        if (stopped()) return;
        setPdfjs(lib);
        setSizes(dims);
        setPdf(d);
      })
      .catch((e: unknown) => {
        if (!stopped()) setError(e instanceof Error ? e.message : String(e));
      });
    return () => {
      run.cancelled = true;
      void loadingTask?.destroy();
    };
  }, [url.data, doc.id]);

  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setWidth(el.clientWidth));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const widest = Math.max(1, ...sizes.map((s) => s.w));
  const scale = fit ? Math.max(0.2, Math.min(3, (width - 48) / widest)) : zoom;
  const setScale = (z: number) => {
    setFit(false);
    setZoom(Math.max(0.2, Math.min(5, z)));
  };
  const tops = sizes.reduce<number[]>((acc, _s, i) => {
    acc.push(i === 0 ? GAP : (acc[i - 1] ?? 0) + (sizes[i - 1]?.h ?? 0) * scale + GAP);
    return acc;
  }, []);
  const goTo = (n: number) => {
    const p = Math.max(1, Math.min(sizes.length, n));
    box.current?.scrollTo({ top: (tops[p - 1] ?? 0) - GAP });
  };
  // New results: show the first page with a hit, unless this page has one.
  const hitsKey = hits?.join(',');
  useEffect(() => {
    const first = hits?.[0];
    if (first && !hits.includes(page)) goTo(first);
    // Only when the results change, not while scrolling.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hitsKey]);

  /** The next (or previous) page with a hit after the current one. */
  const nextHit = (back: boolean) => {
    if (!hits || hits.length === 0) return;
    const target = back
      ? ([...hits].reverse().find((p) => p < page) ?? hits.at(-1))
      : (hits.find((p) => p > page) ?? hits[0]);
    if (target) goTo(target);
  };

  if (error) return <ViewerError doc={doc} message={error} />;
  return (
    <div className="flex h-full min-h-0 flex-col">
      <ViewerBar>
        <ToolButton
          label={t('viewer.previousPage')}
          disabled={page <= 1}
          onClick={() => goTo(page - 1)}
        >
          <ChevronUp />
        </ToolButton>
        <ToolButton
          label={t('viewer.nextPage')}
          disabled={page >= sizes.length}
          onClick={() => goTo(page + 1)}
        >
          <ChevronDown />
        </ToolButton>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            goTo(Number(pageInput));
          }}
          className="flex items-center gap-1"
        >
          <Input
            aria-label={t('viewer.page')}
            value={pageInput}
            onChange={(e) => setPageInput(e.target.value)}
            onBlur={() => setPageInput(String(page))}
            className="h-7 w-12 text-center text-[12.5px] tabular-nums"
          />
          <BarText>/ {sizes.length || '…'}</BarText>
        </form>
        <span className="bg-border mx-1 h-4 w-px shrink-0" aria-hidden />
        <ToolButton label={t('viewer.zoomOut')} onClick={() => setScale(scale / 1.2)}>
          <Minus />
        </ToolButton>
        <BarText>{Math.round(scale * 100)}%</BarText>
        <ToolButton label={t('viewer.zoomIn')} onClick={() => setScale(scale * 1.2)}>
          <Plus />
        </ToolButton>
        <ToolButton label={t('viewer.fitWidth')} pressed={fit} onClick={() => setFit(true)}>
          <Maximize />
        </ToolButton>
        <span className="bg-border mx-1 h-4 w-px shrink-0" aria-hidden />
        <div className="relative w-48 shrink-0">
          <Search className="text-subtle absolute top-1/2 left-2 size-3.5 -translate-y-1/2" />
          <Input
            aria-label={t('viewer.searchPdf')}
            placeholder={t('viewer.searchPdf')}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                nextHit(e.shiftKey);
              }
            }}
            className="h-7 pl-7 text-[12.5px]"
          />
        </div>
        {hits ? (
          <BarText>
            {hits.length === 0 ? t('viewer.noHits') : t('viewer.hitPages', { count: hits.length })}
          </BarText>
        ) : null}
        <Gap />
        <BarText>{formatBytes(doc.size)}</BarText>
      </ViewerBar>
      <div
        ref={box}
        onScroll={(e) => {
          const top = e.currentTarget.scrollTop + e.currentTarget.clientHeight / 3;
          let p = 1;
          tops.forEach((y, i) => {
            if (y <= top) p = i + 1;
          });
          if (p !== page) {
            setPage(p);
            setPageInput(String(p));
          }
        }}
        className="relative min-h-0 flex-1 overflow-auto bg-black/20"
      >
        {!pdf || !pdfjs ? (
          <div className="absolute inset-0 flex items-center justify-center">
            <Spinner />
          </div>
        ) : (
          <div className="flex flex-col items-center gap-4 py-4">
            {sizes.map((s, i) => (
              <Page
                // Pages re-render when the zoom changes.
                key={`${String(i)}:${String(scale)}`}
                pdf={pdf}
                pdfjs={pdfjs}
                index={i}
                scale={scale}
                width={s.w * scale}
                height={s.h * scale}
                query={query}
              />
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
