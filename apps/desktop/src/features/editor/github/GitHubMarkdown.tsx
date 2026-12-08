// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Markdown written on GitHub (a pull request's description, comments, reviews), rendered as
 * the Markdown preview renders files: sanitised, code coloured like the editor. Links resolve
 * against the page they were written on; links to GitHub open in the browser, others after
 * asking. Images are not loaded (the app loads nothing from the web on its own): each becomes
 * a link to it.
 */
import { openUrl } from '@tauri-apps/plugin-opener';
import { useEffect, useMemo, useRef } from 'react';
import { useTranslation } from 'react-i18next';

import { cn } from '@/lib/cn';

import { confirmAndOpen } from '../../terminal/links';
import { renderMarkdown } from '../viewers/markdown';
import { highlightCode } from '../viewers/MarkdownView';

/** `href` against `base`, if it is a web or mail link. */
export function resolveLink(href: string, base: string): URL | null {
  try {
    const url = new URL(href, base);
    return ['http:', 'https:', 'mailto:'].includes(url.protocol) ? url : null;
  } catch {
    return null;
  }
}

/** Opens `url`: directly on GitHub's own host `host`, elsewhere after asking. */
function follow(url: URL, host: string): void {
  if (url.protocol === 'https:' && url.host === host) void openUrl(url.href);
  else void confirmAndOpen(url.href);
}

export function GitHubMarkdown({
  source,
  base,
  host,
  className,
}: {
  source: string;
  /** The page it was written on (relative links start there). */
  base: string;
  /** GitHub's host: its links open without asking. */
  host: string;
  className?: string;
}) {
  const { t } = useTranslation();
  const ref = useRef<HTMLDivElement>(null);
  const html = useMemo(() => renderMarkdown(source), [source]);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    let cancelled = false;
    // Images: a link with their description instead.
    for (const img of el.querySelectorAll<HTMLImageElement>('img')) {
      const src = img.getAttribute('src') ?? img.dataset.src ?? '';
      const url = resolveLink(src, base);
      const link = document.createElement('a');
      link.className = 'tw-gh-image';
      link.textContent = img.alt.trim() || t('github.pr.image');
      if (url) link.href = url.href;
      img.replaceWith(link);
    }
    highlightCode(el, () => cancelled);
    return () => {
      cancelled = true;
    };
  }, [html, base, t]);

  return (
    // Links inside the rendered text are handled here.
    // eslint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-static-element-interactions
    <div
      ref={ref}
      className={cn('md-preview tw-gh-markdown', className)}
      onClick={(e) => {
        const a = (e.target as HTMLElement).closest('a');
        if (!a) return;
        e.preventDefault();
        const href = a.getAttribute('href') ?? '';
        if (href.startsWith('#')) {
          // A heading of this text.
          ref.current
            ?.querySelector(`[id="${CSS.escape(decodeURIComponent(href.slice(1)))}"]`)
            ?.scrollIntoView({ block: 'start', behavior: 'smooth' });
          return;
        }
        const url = resolveLink(href, base);
        if (url) follow(url, host);
      }}
      // The HTML is sanitised by DOMPurify in renderMarkdown.
      dangerouslySetInnerHTML={{ __html: html }}
    />
  );
}
