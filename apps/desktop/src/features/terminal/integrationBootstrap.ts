// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Choosing the loader that types shell integration into a running shell (see
 * `term_integration_bootstrap`): PowerShell and cmd are told apart by their prompt, every other
 * shell gets the line that serves bash, zsh and fish.
 */
import type { commands } from '@/lib/ipc';

import { guessWindowsDialect } from './shellDialect';

export type IntegrationBootstrap = Awaited<ReturnType<typeof commands.termIntegrationBootstrap>>;

/** Which loader to type at a prompt: `posix` (bash, zsh, fish), `powerShell` or `cmd`. */
export type LoaderKind = 'posix' | 'powerShell' | 'cmd';

/**
 * The loader for the prompt on the cursor row: `PS …>` is PowerShell (`pwsh` on Linux too),
 * `C:\…>` is cmd, anything else a POSIX shell or fish.
 */
export function loaderFor(promptRow: string): LoaderKind {
  return guessWindowsDialect(promptRow.trimStart());
}

/** The line to type first for `kind`. */
export function loaderLine(b: IntegrationBootstrap, kind: LoaderKind): string {
  switch (kind) {
    case 'powerShell':
      return b.powershellStart;
    case 'cmd':
      return b.cmd;
    default:
      return b.start;
  }
}

/** The script lines for the shell the loader reported (empty: not supported). */
export function scriptLines(b: IntegrationBootstrap, shell: string): string[] {
  switch (shell) {
    case 'bash':
      return b.bash;
    case 'zsh':
      return b.zsh;
    case 'fish':
      return b.fish;
    case 'powershell':
      return b.powershell;
    default:
      return [];
  }
}
