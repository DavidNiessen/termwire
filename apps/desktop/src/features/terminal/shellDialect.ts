// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * What differs between the shells a terminal can run: POSIX shells (bash, zsh, fish) and the
 * Windows shells (PowerShell, cmd), which use backslashes in paths, ignore case in command
 * names and edit the command line with other keys.
 */
import type { ShellDialect } from '@/lib/ipc';

export type { ShellDialect };

/** The dialect for a shell name reported by `OSC 633 ; P ; Shell=…`, if it is one we know. */
export function dialectOf(name: string): ShellDialect | null {
  switch (name.trim().toLowerCase()) {
    case 'powershell':
    case 'pwsh':
      return 'powerShell';
    case 'cmd':
      return 'cmd';
    case 'bash':
    case 'zsh':
    case 'fish':
    case 'sh':
      return 'posix';
    default:
      return null;
  }
}

export function isWindowsDialect(d: ShellDialect | null | undefined): boolean {
  return d === 'powerShell' || d === 'cmd';
}

/**
 * Guesses the shell from the prompt on the cursor row, for a local Windows terminal without
 * shell integration: `PS C:\…>` is PowerShell, `C:\…>` is cmd, anything else (WSL, Git Bash)
 * a POSIX shell.
 */
export function guessWindowsDialect(promptRow: string): ShellDialect {
  if (/^PS [^>]*>/.test(promptRow)) return 'powerShell';
  if (/^[A-Za-z]:\\[^>]*>/.test(promptRow)) return 'cmd';
  return 'posix';
}

/**
 * Keys that clear the line being edited. POSIX line editors: Ctrl+E then Ctrl+U. PSReadLine
 * (Windows and Emacs modes alike): Ctrl+End deletes to the end, Ctrl+Home to the start. cmd:
 * Escape.
 */
export function clearLineKeys(d: ShellDialect | null | undefined): string {
  switch (d) {
    case 'powerShell':
      return '\x1b[1;5F\x1b[1;5H';
    case 'cmd':
      return '\x1b';
    default:
      return '\x05\x15';
  }
}

/**
 * Decodes the `\xHH` and `\\` escapes of an OSC 633 value (VS Code's encoding), and `\uHHHH`
 * (a UTF-16 code unit), which PowerShell's script writes for characters past ASCII: the console
 * writes what it is given in its code page, which may not have them.
 */
export function unescape633(s: string): string {
  return s.replace(/\\(x[0-9a-fA-F]{2}|u[0-9a-fA-F]{4}|\\)/g, (_, e: string) =>
    e === '\\' ? '\\' : String.fromCharCode(parseInt(e.slice(1), 16)),
  );
}

/**
 * Whether `p` starts like a UNC or device path (`\\server`, `//server`, `/\server`, `\\?\…`).
 * On Windows, looking at one connects to the server and sends the user's NTLM credentials, so
 * a working directory the terminal reports is never one.
 */
export function isUncPath(p: string): boolean {
  return /^[\\/]{2}/.test(p);
}

/**
 * The path in an `OSC 7` URL. `file://host/C:/Users/me` on Windows is `C:/Users/me`, not
 * `/C:/Users/me`. The host is the shell's machine and is ignored, but a path that names
 * another one (`file:////server/share`) is not a local path: `null`.
 */
export function pathOfFileUrl(data: string): string | null {
  try {
    const url = new URL(data);
    if (url.protocol !== 'file:') return null;
    const path = decodeURIComponent(url.pathname);
    if (isUncPath(path)) return null;
    if (/^\/[A-Za-z]:([/\\]|$)/.test(path)) return path.slice(1);
    return path || null;
  } catch {
    return null;
  }
}

/** The working directory in `OSC 9 ; 9 ; <path>` (ConEmu / Windows Terminal, cmd prompts). */
export function pathOfOsc9(data: string): string | null {
  if (!data.startsWith('9;')) return null;
  const p = data.slice(2).trim().replace(/^"|"$/g, '');
  return p && !isUncPath(p) ? p : null;
}

/** The working directory in `OSC 633 ; P ; Cwd=<path>` (`null`: none, or a UNC path). */
export function pathOfCwdProperty(value: string): string | null {
  const p = unescape633(value);
  return p && !isUncPath(p) ? p : null;
}

/** Command names that exist on a machine, compared the way its shell does. */
export class KnownCommands {
  private exact = new Set<string>();
  private lower = new Set<string>();

  constructor(names: Iterable<string> = []) {
    for (const n of names) this.add(n);
  }

  add(name: string): void {
    if (!name) return;
    this.exact.add(name);
    this.lower.add(name.toLowerCase());
  }

  get size(): number {
    return this.exact.size;
  }

  /** The names as listed (for "did you mean"). */
  names(): Iterable<string> {
    return this.exact;
  }

  /**
   * Whether `name` is a command: `true`, `false`, or `null` when it cannot be told (a
   * PowerShell cmdlet from a module that is not loaded yet, e.g. `Get-NetAdapter`).
   */
  has(name: string, dialect: ShellDialect | null | undefined): boolean | null {
    if (this.exact.has(name)) return true;
    if (!isWindowsDialect(dialect)) return false;
    const bare = name.replace(/\.(exe|cmd|bat|com|ps1)$/i, '').toLowerCase();
    if (this.lower.has(bare)) return true;
    // A path to a program, or a script in the current directory.
    if (/[\\/]/.test(name)) return null;
    if (dialect === 'powerShell' && /^[A-Za-z]+-[A-Za-z]/.test(name)) return null;
    return false;
  }
}
