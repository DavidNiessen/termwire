// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Termwire's snippets in the editor: inserted at the cursor as an editor snippet, so their
 * `{{name}}` / `{{name:default}}` variables become tab stops (the same name in several places
 * is filled in once).
 */
import type { editor } from 'monaco-editor';

const VARIABLE = /\{\{\s*([A-Za-z_][A-Za-z0-9_]*)\s*(?::([^}]*))?\}\}/g;

/** Text with `\`, `$` and `}` escaped for Monaco's snippet syntax. */
function escape(text: string): string {
  return text.replace(/[\\$}]/g, (c) => `\\${c}`);
}

/** A Termwire snippet script as a Monaco snippet (variables as numbered placeholders). */
export function toEditorSnippet(script: string): string {
  const numbers = new Map<string, { n: number; value: string }>();
  let out = '';
  let at = 0;
  for (const m of script.matchAll(VARIABLE)) {
    const name = m[1] ?? '';
    out += escape(script.slice(at, m.index));
    let v = numbers.get(name);
    if (v === undefined) {
      const def = m[2]?.trim() ?? '';
      v = { n: numbers.size + 1, value: def === '' ? name : def };
      numbers.set(name, v);
    }
    out += `\${${String(v.n)}:${escape(v.value)}}`;
    at = m.index + m[0].length;
  }
  return out + escape(script.slice(at));
}

interface SnippetController {
  insert: (template: string) => void;
}

/**
 * Inserts snippet `script` at the cursor of `ed`, once the command palette (or menu) that asked
 * for it has closed (with its animation) and given focus back.
 */
export function insertSnippet(ed: editor.ICodeEditor, script: string): void {
  setTimeout(() => {
    const controller = ed.getContribution<SnippetController & editor.IEditorContribution>(
      'snippetController2',
    );
    ed.focus();
    if (controller) controller.insert(toEditorSnippet(script));
    else ed.trigger('termwire', 'type', { text: script });
  }, 250);
}
