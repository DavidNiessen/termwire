// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Emmet abbreviations (`ul>li.item*3`, `m10`…) in HTML-like and CSS-like files, offered as
 * completions (Tab or Enter expands them). On unless turned off in Settings → Editor; loaded
 * with the first editor.
 */
import type { MonacoApi } from './monaco/loader';

const HTML = ['html', 'xml', 'php', 'handlebars', 'razor', 'vue', 'svelte', 'mdx'];
const CSS = ['css', 'scss', 'less'];

let active: (() => void)[] | null = null;
let pending: Promise<void> | null = null;
let wanted = false;

/** Turns Emmet's completions on or off (for every editor). */
export function syncEmmet(monaco: MonacoApi, on: boolean): void {
  wanted = on;
  if (!on) {
    for (const off of active ?? []) off();
    active = null;
    return;
  }
  if (active || pending) return;
  pending = import('emmet-monaco-es')
    .then(({ emmetCSS, emmetHTML }) => {
      // The `standard` tokenizer uses Monaco's public token API (the default `monarch` one
      // reaches into internals that Monaco 0.58 changed).
      const options = { tokenizer: 'standard' as const };
      active = [emmetHTML(monaco, HTML, options), emmetCSS(monaco, CSS, options)];
      // Turned off while it loaded.
      if (!wanted) syncEmmet(monaco, false);
    })
    .catch(() => undefined)
    .finally(() => {
      pending = null;
    });
}
