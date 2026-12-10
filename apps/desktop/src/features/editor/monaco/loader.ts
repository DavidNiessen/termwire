// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Loads Monaco on first use. Everything is bundled (no CDN): the code comes from the app itself,
 * which `script-src 'self'` requires, and Vite builds the workers as separate files
 * (`worker-src 'self' blob:`). Monaco asks `MonacoEnvironment.getWorker` for every worker by label.
 */
import type * as Monaco from 'monaco-editor';

import { installEditorCommands } from './commands';
import { installKeybindings } from './keybindings';

export type MonacoApi = typeof Monaco;

let loading: Promise<MonacoApi> | null = null;
let loaded: MonacoApi | null = null;

/** The worker for a Monaco language service (`label`) or the base editor worker. */
async function workerFor(label: string): Promise<Worker> {
  switch (label) {
    case 'json': {
      const { default: W } = await import('monaco-editor/language/json/json.worker?worker');
      return new W();
    }
    case 'css':
    case 'scss':
    case 'less': {
      const { default: W } = await import('monaco-editor/language/css/css.worker?worker');
      return new W();
    }
    case 'html':
    case 'handlebars':
    case 'razor': {
      const { default: W } = await import('monaco-editor/language/html/html.worker?worker');
      return new W();
    }
    case 'typescript':
    case 'javascript': {
      const { default: W } = await import('monaco-editor/language/typescript/ts.worker?worker');
      return new W();
    }
    default: {
      const { default: W } = await import('monaco-editor/editor/editor.worker?worker');
      return new W();
    }
  }
}

/** Monaco's API, loading it (once) if needed. */
export function loadMonaco(): Promise<MonacoApi> {
  loading ??= (async () => {
    // Monaco resolves what `getWorker` returns, so a promise of a worker is fine.
    Object.defineProperty(globalThis, 'MonacoEnvironment', {
      value: { getWorker: (_id: string, label: string) => workerFor(label) },
      configurable: true,
    });
    const monaco = await import('monaco-editor');
    installEditorCommands(monaco);
    installKeybindings(monaco);
    loaded = monaco;
    return monaco;
  })();
  return loading;
}

/** Monaco if it has been loaded already (for code that must not trigger the download). */
export function monacoIfLoaded(): MonacoApi | null {
  return loaded;
}
