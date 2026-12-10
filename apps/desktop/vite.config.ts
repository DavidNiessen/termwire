// SPDX-License-Identifier: GPL-3.0-or-later
import { readFileSync } from 'node:fs';
import { fileURLToPath, URL } from 'node:url';

import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import type { Plugin } from 'vite';
import { defineConfig } from 'vitest/config';

const host = process.env.TAURI_DEV_HOST;

/** The `patchedDependencies` section of a pnpm lockfile (`null` without the file). */
function patchesOf(file: string): string | null {
  let text: string;
  try {
    text = readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
  } catch {
    return null;
  }
  return /^patchedDependencies:\n((?:[ \t].*\n?)*)/m.exec(text)?.[1] ?? '';
}

/**
 * Stops dev and build while the patches pnpm applies on install (`patchedDependencies`) differ
 * from the ones installed: after a pull that changes only a patch, pnpm checks nothing before a
 * script runs, and the app would run without the fix, silently.
 */
function installedPatches(): Plugin {
  const root = fileURLToPath(new URL('../../', import.meta.url));
  return {
    name: 'termwire:installed-patches',
    buildStart() {
      const wanted = patchesOf(`${root}pnpm-lock.yaml`);
      const installed = patchesOf(`${root}node_modules/.pnpm/lock.yaml`);
      if (wanted !== null && installed !== null && wanted !== installed) {
        this.error('The patched dependencies changed since the last install: run `pnpm install`.');
      }
    },
  };
}

export default defineConfig({
  plugins: [installedPatches(), react(), tailwindcss()],
  resolve: {
    alias: [
      { find: '@', replacement: fileURLToPath(new URL('./src', import.meta.url)) },
      // monaco-vim imports Monaco's files by their `esm/vs/…` paths, which the package's
      // exports map does not resolve: point them at the files (the same modules Monaco uses).
      {
        find: /^monaco-editor\/esm\/vs\/(.*?)(\.js)?$/,
        replacement: `${fileURLToPath(new URL('./node_modules/monaco-editor/esm/vs/', import.meta.url))}$1.js`,
      },
    ],
  },
  clearScreen: false,
  server: {
    port: 1420,
    strictPort: true,
    host: host ?? false,
    ws: host ? { protocol: 'ws', host, port: 1421 } : undefined,
    watch: { ignored: ['**/src-tauri/**'] },
  },
  envPrefix: ['VITE_', 'TAURI_ENV_'],
  build: {
    // Oldest supported system webviews: Safari 16 (macOS 13 / iOS 16), Chromium 110 (WebView2).
    target: ['es2022', 'safari16', 'chrome110'],
    minify: !process.env.TAURI_ENV_DEBUG,
    sourcemap: Boolean(process.env.TAURI_ENV_DEBUG),
    // Monaco's core is one chunk of about 4 MB; it is loaded only when the first editor opens.
    chunkSizeWarningLimit: 5000,
    // The file icons stay separate files, each loaded the first time it is shown, rather than
    // data URIs in the main chunk (there are a few hundred of them).
    assetsInlineLimit: (file) => (file.includes('/src/assets/file-icons/') ? false : undefined),
  },
  // Monaco's and pdf.js' workers are ES modules.
  worker: { format: 'es' },
  test: {
    environment: 'jsdom',
    globals: false,
    setupFiles: ['./src/test/setup.ts'],
    // The app's tests, and those of the build scripts (in Node).
    include: ['src/**/*.test.{ts,tsx}', 'scripts/**/*.test.mjs'],
    css: false,
  },
});
