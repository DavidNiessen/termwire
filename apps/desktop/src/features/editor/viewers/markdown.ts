// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Markdown to safe HTML for the preview (GitHub-flavoured: tables, task lists, strikethrough).
 * Every top-level block carries the source line it starts on (`data-line`), so the editor and
 * the preview can scroll together. The HTML is sanitised: no scripts, event handlers, frames or
 * forms; links and images are resolved by the preview itself.
 */
import DOMPurify from 'dompurify';
import { Marked, type Token } from 'marked';

const md = new Marked({ gfm: true, breaks: false });

/** A sanitiser of its own (its hooks do not affect other uses of DOMPurify). */
const purify = DOMPurify(window);
// Relative images are loaded by the preview from the file's own folder: keep them from being
// requested from the app's origin meanwhile. Headings get ids for `#anchor` links.
purify.addHook('afterSanitizeAttributes', (node) => {
  if (node.tagName === 'IMG') {
    const src = node.getAttribute('src') ?? '';
    if (isRelative(src)) {
      node.setAttribute('data-src', src);
      node.removeAttribute('src');
    }
    node.setAttribute('loading', 'lazy');
  }
  if (/^H[1-6]$/.test(node.tagName) && !node.id) node.id = slugify(node.textContent);
});

/** The anchor id of a heading (as GitHub makes them). */
export function slugify(text: string): string {
  return text
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s-]/gu, '')
    .replace(/\s+/g, '-');
}

/** Renders markdown `source` to sanitised HTML with `data-line` (1-based) on top-level blocks. */
export function renderMarkdown(source: string): string {
  const tokens = md.lexer(source);
  let line = 1;
  const parts: string[] = [];
  for (const token of tokens) {
    const start = line;
    line += (token.raw.match(/\n/g) ?? []).length;
    if (token.type === 'space') continue;
    const links = (tokens as unknown as { links: unknown }).links;
    const list = Object.assign([token] as Token[], { links });
    const html = md.parser(list);
    parts.push(`<div data-line="${String(start)}">${html}</div>`);
  }
  return purify.sanitize(parts.join(''), {
    ADD_ATTR: ['data-line', 'data-src'],
    FORBID_TAGS: ['style', 'form', 'iframe', 'object', 'embed', 'base', 'meta', 'link'],
    FORBID_ATTR: ['style'],
  });
}

/** Line numbers (1-based) of the task-list markers (`- [ ]`, `* [x]`…) outside code blocks. */
export function taskLines(source: string): number[] {
  const out: number[] = [];
  let fence: string | null = null;
  source.split('\n').forEach((text, i) => {
    const f = /^\s*(```+|~~~+)/.exec(text)?.[1];
    if (f) {
      if (fence === null) fence = f.startsWith('`') ? '`' : '~';
      else if (f.startsWith(fence)) fence = null;
      return;
    }
    if (fence === null && /^\s*(?:[-*+]|\d+[.)])\s+\[[ xX]\]\s/.test(text)) out.push(i + 1);
  });
  return out;
}

/** The text of `line` with its task checkbox toggled. */
export function toggleTask(line: string): string {
  return line.replace(/\[([ xX])\]/, (_, c: string) => (c === ' ' ? '[x]' : '[ ]'));
}

/** Whether a link target is a web or mail address (opened outside the app). */
export function isExternal(href: string): boolean {
  return /^(https?:|mailto:)/i.test(href);
}

/** Whether an image or link target points into the file's own source (a relative path). */
export function isRelative(href: string): boolean {
  return !/^([a-z][a-z0-9+.-]*:|\/\/|#)/i.test(href);
}
