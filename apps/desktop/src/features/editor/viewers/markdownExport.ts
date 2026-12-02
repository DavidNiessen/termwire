// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Markdown as a standalone HTML page: the preview's sanitised HTML with a small stylesheet
 * (light and dark), saved next to the file by default. Relative images keep their paths, so
 * they show when the page sits in the same folder.
 */
import { toast } from 'sonner';

import { askChoice } from '@/components/ask';
import { commands, errorMessage, hasNativeDialogs } from '@/lib/ipc';
import i18n from '@/lib/i18n';

import { askSavePath } from '../documents';
import type { EditorDoc } from '../store';
import { renderMarkdown } from './markdown';

const STYLE = `
:root { color-scheme: light dark; --fg: #1f2328; --muted: #59636e; --bg: #ffffff;
  --line: #d1d9e0; --code: #f6f8fa; --accent: #0969da; }
@media (prefers-color-scheme: dark) { :root { --fg: #e6edf3; --muted: #9198a1; --bg: #0d1117;
  --line: #3d444d; --code: #151b23; --accent: #4493f8; } }
* { box-sizing: border-box; }
body { margin: 0; background: var(--bg); color: var(--fg);
  font: 16px/1.6 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; }
main { max-width: 860px; margin: 0 auto; padding: 40px 24px 64px; }
h1, h2, h3, h4, h5, h6 { line-height: 1.25; margin: 1.5em 0 0.6em; font-weight: 700; }
h1, h2 { padding-bottom: 0.3em; border-bottom: 1px solid var(--line); }
main > :first-child > :first-child { margin-top: 0; }
p, ul, ol, blockquote, pre, table { margin: 0 0 1em; }
a { color: var(--accent); }
img { max-width: 100%; }
code, pre { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 0.9em; }
:not(pre) > code { background: var(--code); padding: 0.15em 0.4em; border-radius: 6px; }
pre { background: var(--code); padding: 14px 16px; border-radius: 8px; overflow: auto; }
blockquote { margin-left: 0; padding: 0 1em; color: var(--muted); border-left: 4px solid var(--line); }
table { border-collapse: collapse; display: block; overflow: auto; }
th, td { border: 1px solid var(--line); padding: 6px 13px; }
th { font-weight: 600; }
hr { border: 0; border-top: 1px solid var(--line); margin: 2em 0; }
li > input[type="checkbox"] { margin-right: 0.4em; }
ul:has(> li > input[type="checkbox"]) { list-style: none; padding-left: 1.2em; }
`;

function escapeHtml(s: string): string {
  return s.replace(
    /[&<>"]/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c] ?? c,
  );
}

/** The first heading of `source`, else `fallback` (the page title). */
function titleOf(source: string, fallback: string): string {
  return /^#\s+(.+)$/m.exec(source)?.[1]?.trim() ?? fallback;
}

/** A standalone HTML page for markdown `source`. */
export function markdownPage(source: string, name: string): string {
  const body = renderMarkdown(source)
    // The preview loads relative images itself; the page lets the browser load them.
    .replace(/\sdata-src="/g, ' src="')
    .replace(/\sdata-line="\d+"/g, '');
  const title = escapeHtml(titleOf(source, name.replace(/\.[^.]+$/, '')));
  return `<!doctype html>
<html>
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="generator" content="Termwire">
<title>${title}</title>
<style>${STYLE}</style>
</head>
<body>
<main>
${body}
</main>
</body>
</html>
`;
}

/** Asks where to save `doc` (markdown `source`) as HTML and writes it. */
export async function exportMarkdown(doc: EditorDoc, source: string): Promise<void> {
  const fileSource = doc.ref?.source ?? { type: 'local' as const };
  const dir = doc.ref ? doc.ref.path.replace(/[\\/][^\\/]*$/, '') : null;
  const name = `${doc.name.replace(/\.[^.]+$/, '') || 'document'}.html`;
  const path = await askSavePath(name, fileSource, dir);
  if (!path) return;
  const write = (overwrite: boolean) =>
    commands.fsWriteText({
      source: fileSource,
      path,
      text: markdownPage(source, doc.name),
      encoding: 'utf8',
      mode: { type: overwrite ? 'overwrite' : 'new' },
      staged: null,
    });
  // The system's save dialog has asked about replacing a file already.
  const asked = fileSource.type === 'local' && hasNativeDialogs();
  try {
    try {
      await write(asked);
    } catch (e) {
      if ((e as { code?: string } | null)?.code !== 'conflict') throw e;
      const answer = await askChoice({
        title: i18n.t('markdown.exportExists'),
        description: path,
        choices: [{ value: 'overwrite', label: i18n.t('markdown.overwrite'), variant: 'danger' }],
      });
      if (answer !== 'overwrite') return;
      await write(true);
    }
    toast.success(i18n.t('markdown.exported', { name: path.split(/[\\/]/).pop() }));
  } catch (e) {
    toast.error(errorMessage(e));
  }
}
