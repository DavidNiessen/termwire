// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Resuming programs in terminals reopened on start ("Resume programs", Settings → General).
 *
 * Programs that support it register the command that restores them (`OSC 7577`, checked in
 * the core against a token only the terminal's programs know; see `term_intel::resume`). The
 * core tells the tab the program to resume (`programResume`), and the open tabs are saved with
 * it. When the tab is reopened, the program runs again: in place of the shell if it was the
 * terminal's first process, otherwise typed at the shell's first prompt, in its directory, as
 * the program itself (never a shell function or alias of the same name). A resume is tried
 * once: if it fails it is not tried again.
 */
import type { ProgramResumeMode, ShellDialect } from '@/lib/ipc';

/** A program to run again in a reopened terminal (as the core reports it). */
export interface ResumeProgram {
  /** A bare program name or an absolute path, then its arguments (one literal each). */
  argv: string[];
  /** The absolute directory to run it in, if the program named one. */
  cwd?: string | null;
  /** It was the terminal's first process: it starts in place of the shell. */
  first: boolean;
}

/** The limits the core keeps (`term_intel::resume`), checked again on what is read back. */
const MAX_ARGV = 64;
const MAX_ELEMENT_LEN = 4096;

/** Any control character: a command line with one would do something else than it shows. */
const CONTROL = /\p{Cc}/u;

function isAbsolute(p: string): boolean {
  // Not a UNC or device path (`\\server`, `//server`): looking at one connects to the server.
  if (/^[\\/]{2}/.test(p)) return false;
  return p.startsWith('/') || /^[A-Za-z]:[\\/]/.test(p);
}

/** Whether `p` names a program: a bare name or an absolute path, nothing relative. */
function isProgram(p: string): boolean {
  if (!p || p.startsWith('-') || p.includes('=')) return false;
  if (isAbsolute(p)) return true;
  return !/[\\/:]/.test(p) && p !== '.' && p !== '..';
}

function isElement(s: unknown): s is string {
  return typeof s === 'string' && s.length <= MAX_ELEMENT_LEN && !CONTROL.test(s);
}

/**
 * A saved program, if it is one: the document it comes from may be from another version, or
 * changed. `null` otherwise.
 */
export function readResumeProgram(v: unknown): ResumeProgram | null {
  if (typeof v !== 'object' || v === null) return null;
  const o = v as Record<string, unknown>;
  const { argv, cwd } = o;
  if (!Array.isArray(argv) || argv.length === 0 || argv.length > MAX_ARGV) return null;
  if (!argv.every(isElement)) return null;
  const [program] = argv;
  if (program === undefined || !isProgram(program)) return null;
  if (cwd !== undefined && cwd !== null && !(isElement(cwd) && isAbsolute(cwd))) return null;
  return {
    argv: [...argv],
    cwd: typeof cwd === 'string' ? cwd : null,
    first: o.first === true,
  };
}

/** How the program is named to the user: its file name and arguments (`vim notes.md`). */
export function resumeLabel(p: ResumeProgram, max = 60): string {
  const [program = '', ...args] = p.argv;
  const name = program.split(/[\\/]/).pop() ?? program;
  const text = [name, ...args.map((a) => (a === '' || /\s/.test(a) ? `"${a}"` : a))].join(' ');
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

/** Whether a reopened terminal runs its program again: yes, after asking, or not. */
export type ResumeDecision = 'on' | 'ask' | 'off';

/**
 * The decision for a terminal: from the app's settings, and for an SSH session the host's
 * "Resume programs" (`host`, after group inheritance; `null`: the app's setting).
 */
export function resumeDecision(
  settings: { restoreTabs: boolean; resumePrograms: boolean; resumeAsk: boolean },
  host: ProgramResumeMode | null | undefined,
): ResumeDecision {
  if (!settings.restoreTabs || !settings.resumePrograms) return 'off';
  if (host === 'off' || host === 'on' || host === 'ask') return host;
  return settings.resumeAsk ? 'ask' : 'on';
}

/** The shells a command line is built for (bash, zsh and fish are `posix`). */
export type ResumeShell = ShellDialect;

/**
 * `s` as one word for bash, zsh and fish alike: plain, or in single quotes with each single
 * quote and backslash in double quotes of its own (fish reads `\\` and `\'` inside single
 * quotes as escapes, POSIX shells do not; in double quotes both read `\\` as one backslash).
 */
function shellWord(s: string): string {
  if (/^[A-Za-z0-9_+.,/:@-]+$/.test(s)) return s;
  if (s === '') return "''";
  return s
    .split(/(['\\])/)
    .filter((part) => part !== '')
    .map((part) => (part === "'" ? `"'"` : part === '\\' ? '"\\\\"' : `'${part}'`))
    .join('');
}

/** `s` as a PowerShell string (it takes typographic single quotes as quotes too). */
function powerShellWord(s: string): string {
  return `'${s.replace(/['‘’‚‛]/g, (c) => c + c)}'`;
}

/**
 * The line that runs `p` at a prompt of `shell`: in its directory (and only if the shell got
 * there), as the program itself rather than a function, alias or builtin of the shell with
 * the same name. `null` where the shell cannot do that safely (cmd), or the program is not
 * one (see `readResumeProgram`).
 */
export function resumeLine(p: ResumeProgram, shell: ResumeShell): string | null {
  const checked = readResumeProgram(p);
  if (!checked) return null;
  const [program = '', ...args] = checked.argv;
  const cwd = checked.cwd ?? null;
  switch (shell) {
    case 'posix': {
      // `env` runs the program found on PATH (or at its absolute path), never a function.
      const run = ['env', '--', program, ...args].map(shellWord).join(' ');
      return cwd ? `cd ${shellWord(cwd)} && ${run}` : run;
    }
    case 'powerShell': {
      // An application, not an alias or function of that name.
      const target = isAbsolute(program)
        ? powerShellWord(program)
        : `(Get-Command -CommandType Application -TotalCount 1 -Name ${powerShellWord(program)})`;
      const run = `& ${[target, ...args.map(powerShellWord)].join(' ')}`;
      return cwd ? `Set-Location -LiteralPath ${powerShellWord(cwd)}; if ($?) { ${run} }` : run;
    }
    case 'cmd':
      return null;
  }
}
