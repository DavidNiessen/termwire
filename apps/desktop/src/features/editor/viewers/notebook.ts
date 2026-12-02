// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Jupyter notebooks (`.ipynb`, nbformat 4) for the notebook viewer: the cells with their source
 * and outputs, which representation of a rich output is shown, and HTML outputs sanitised (no
 * scripts, styles, frames, forms or remote images). Rendering is the viewer's job.
 */
import DOMPurify from 'dompurify';

export type NotebookOutput =
  | { type: 'stream'; name: string; text: string }
  | { type: 'data'; mime: string; data: string; executionCount: number | null }
  | { type: 'error'; ename: string; evalue: string; traceback: string };

export interface NotebookCell {
  kind: 'markdown' | 'code' | 'raw';
  source: string;
  executionCount: number | null;
  outputs: NotebookOutput[];
  /** Markdown cell attachments (`attachment:name` in the source): name to data URL. */
  attachments: Record<string, string>;
}

export interface Notebook {
  /** The kernel's language (for highlighting code cells). */
  language: string;
  kernel: string | null;
  cells: NotebookCell[];
}

/** Multi-line strings in notebooks are a string or a list of lines. */
export function joinText(v: unknown): string {
  if (typeof v === 'string') return v;
  if (Array.isArray(v)) return v.map((x) => (typeof x === 'string' ? x : '')).join('');
  return '';
}

/** Rich output types in order of preference (the first one a notebook has is shown). */
export const MIME_ORDER = [
  'image/png',
  'image/jpeg',
  'image/gif',
  'image/webp',
  'image/svg+xml',
  'text/html',
  'text/markdown',
  'application/json',
  'text/latex',
  'text/plain',
];

/** The representation to show of an output's `data` bundle. */
export function pickMime(data: Record<string, unknown>): string | null {
  for (const m of MIME_ORDER) if (m in data) return m;
  const other = Object.keys(data).find((k) => k.startsWith('text/'));
  return other ?? null;
}

/** `v` if it is a string (or number), `fallback` otherwise. */
function str(v: unknown, fallback: string): string {
  return typeof v === 'string' ? v : typeof v === 'number' ? String(v) : fallback;
}

function record(v: unknown): Record<string, unknown> {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
}

function outputOf(raw: unknown): NotebookOutput | null {
  const o = record(raw);
  switch (o.output_type) {
    case 'stream':
      return { type: 'stream', name: str(o.name, 'stdout'), text: joinText(o.text) };
    case 'error':
      return {
        type: 'error',
        ename: str(o.ename, 'Error'),
        evalue: str(o.evalue, ''),
        traceback: Array.isArray(o.traceback) ? o.traceback.map(String).join('\n') : '',
      };
    case 'execute_result':
    case 'display_data':
    case 'update_display_data': {
      const data = record(o.data);
      const mime = pickMime(data);
      if (!mime) return null;
      const value = data[mime];
      return {
        type: 'data',
        mime,
        data:
          mime === 'application/json' && typeof value !== 'string'
            ? JSON.stringify(value, null, 2)
            : joinText(value),
        executionCount: typeof o.execution_count === 'number' ? o.execution_count : null,
      };
    }
    // nbformat 3 style `pyout`/`pyerr` and unknown types are not shown.
    default:
      return null;
  }
}

/** Parses a notebook's JSON (throws if it is not JSON or not a notebook). */
export function parseNotebook(text: string): Notebook {
  const nb = record(JSON.parse(text) as unknown);
  if (!Array.isArray(nb.cells)) throw new Error('Not a Jupyter notebook (no "cells" list)');
  const meta = record(nb.metadata);
  const kernelspec = record(meta.kernelspec);
  const info = record(meta.language_info);
  const language = str(info.name, str(kernelspec.language, 'python')).toLowerCase();
  const cells = nb.cells.map((raw): NotebookCell => {
    const c = record(raw);
    const kind = c.cell_type === 'markdown' || c.cell_type === 'raw' ? c.cell_type : 'code';
    const attachments: Record<string, string> = {};
    for (const [name, bundle] of Object.entries(record(c.attachments))) {
      const b = record(bundle);
      const mime = Object.keys(b).find((k) => k.startsWith('image/'));
      if (mime) attachments[name] = `data:${mime};base64,${joinText(b[mime]).replace(/\s/g, '')}`;
    }
    return {
      kind,
      source: joinText(c.source),
      executionCount: typeof c.execution_count === 'number' ? c.execution_count : null,
      outputs: Array.isArray(c.outputs)
        ? c.outputs.flatMap((o) => {
            const out = outputOf(o);
            return out ? [out] : [];
          })
        : [],
      attachments,
    };
  });
  const kernel = typeof kernelspec.display_name === 'string' ? kernelspec.display_name : null;
  return { language, kernel, cells };
}

/** A markdown cell's source with `attachment:` images replaced by their data. */
export function withAttachments(source: string, attachments: Record<string, string>): string {
  if (Object.keys(attachments).length === 0) return source;
  return source.replace(/attachment:([^\s)"'>]+)/g, (all, name: string) => {
    const url = attachments[decodeURIComponent(name)];
    return url ?? all;
  });
}

/** The `src` of an image output (base64 for bitmaps, the SVG text encoded). */
export function imageSrc(mime: string, data: string): string {
  if (mime === 'image/svg+xml')
    return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(data)}`;
  return `data:${mime};base64,${data.replace(/\s/g, '')}`;
}

/** A sanitiser of its own for notebook HTML (its hooks do not affect other uses). */
const purify = DOMPurify(window);
purify.addHook('afterSanitizeAttributes', (node) => {
  // Only inline images: anything else would load from the network (or be blocked by the CSP).
  if (node.tagName === 'IMG' && !/^data:image\//i.test(node.getAttribute('src') ?? ''))
    node.remove();
  if (node.tagName === 'A') node.setAttribute('rel', 'noopener noreferrer');
});

/** HTML output made safe to show: no scripts, styles, frames, forms, or event handlers. */
export function sanitizeHtml(html: string): string {
  return purify.sanitize(html, {
    USE_PROFILES: { html: true },
    FORBID_TAGS: [
      'script',
      'style',
      'iframe',
      'frame',
      'frameset',
      'object',
      'embed',
      'form',
      'input',
      'button',
      'select',
      'textarea',
      'base',
      'meta',
      'link',
      'video',
      'audio',
      'source',
    ],
    FORBID_ATTR: ['style', 'srcset', 'action', 'formaction'],
  });
}
