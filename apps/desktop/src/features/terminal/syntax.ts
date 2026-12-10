// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * A small, forgiving shell lexer for colouring the command line while it is typed: commands
 * (known, unknown, still being typed), subcommands, options, strings, variables, operators,
 * keywords, assignments, paths, comments and `# …` AI prompts. It never fails; odd input
 * just gets fewer colours. [`TOKEN_STYLE`] says which of these are actually coloured.
 *
 * PowerShell and cmd lines are read with their own rules: a backslash separates directories
 * (PowerShell escapes with a backtick, cmd with `^`), `$env:NAME` and `%NAME%` are variables,
 * cmd has no single quotes or comments and its switches start with `/`.
 */
import type { CommandShape, ShellDialect } from '@/lib/ipc';

export type TokenKind =
  | 'command'
  | 'unknownCommand'
  | 'subcommand'
  | 'keyword'
  | 'option'
  | 'string'
  | 'variable'
  | 'operator'
  | 'comment'
  | 'assignment'
  | 'path'
  | 'argument'
  /** The `#` that turns the line into a question for the AI. */
  | 'aiMarker'
  /** The question after it. */
  | 'aiPrompt';

export interface Token {
  /** UTF-16 offsets in the line. */
  start: number;
  end: number;
  kind: TokenKind;
}

/** Commands whose first non-option argument is another command. */
const WRAPPERS = new Set([
  'sudo',
  'doas',
  'env',
  'time',
  'nohup',
  'nice',
  'exec',
  'command',
  'builtin',
  'xargs',
  'watch',
  'caffeinate',
  'chronic',
  'stdbuf',
  'unbuffer',
  'npx',
  'bunx',
]);

const KEYWORDS = new Set([
  'if',
  'then',
  'else',
  'elif',
  'fi',
  'for',
  'while',
  'until',
  'do',
  'done',
  'case',
  'esac',
  'in',
  'function',
  'select',
  'time',
  '!',
  '{',
  '}',
  '[[',
  ']]',
]);

/** Keywords after which a command follows. */
const COMMAND_AFTER = new Set(['then', 'else', 'elif', 'do', 'if', 'while', 'until', '!', '{']);

/** PowerShell keywords (compared without case). */
const PS_KEYWORDS = new Set([
  'if',
  'elseif',
  'else',
  'foreach',
  'for',
  'while',
  'do',
  'until',
  'switch',
  'function',
  'filter',
  'return',
  'param',
  'try',
  'catch',
  'finally',
  'throw',
  'break',
  'continue',
  'in',
  'begin',
  'process',
  'end',
  '{',
  '}',
]);
const PS_COMMAND_AFTER = new Set(['else', 'try', 'finally', 'do', '{', 'begin', 'process', 'end']);

const OPERATORS = [
  '2>&1',
  '1>&2',
  '>&2',
  '>&1',
  '&>>',
  '&&',
  '||',
  ';;',
  '|&',
  '>>',
  '<<',
  '&>',
  '2>',
  '>&',
  '<&',
  '|',
  ';',
  '&',
  '>',
  '<',
  '(',
  ')',
];
/** Operators that start a new command. */
const SEPARATORS = new Set(['&&', '||', ';;', '|&', '|', ';', '&', '(']);

export type Known = (command: string) => boolean | null;

/** The subcommands and value-taking options of a command, if its spec has subcommands. */
export type Shapes = (command: string) => CommandShape | undefined;

export interface LexOptions {
  /** Subcommand trees, so `git commit` colours `commit` as a subcommand. */
  shapes?: Shapes;
  /** A line starting with `#` asks the AI (Enter opens the AI bar) instead of being a comment. */
  aiPrompt?: boolean;
}

interface Word {
  start: number;
  end: number;
  text: string;
}

function escapeOf(dialect: ShellDialect): string {
  return dialect === 'powerShell' ? '`' : dialect === 'cmd' ? '^' : '\\';
}

/** A path as typed in a Windows shell: `C:\\…`, `.\\…`, `..\\…`, `~\\…`, `\\\\server\\…`. */
const WIN_PATH = /^([A-Za-z]:[\\/]|\.{1,2}[\\/]|~[\\/]|\\\\|\.{1,2}$|~$)/;

/** Variables in PowerShell (`$name`, `$env:NAME`, `${…}`) or cmd (`%NAME%`). */
function windowsVariables(dialect: ShellDialect): RegExp {
  return dialect === 'cmd'
    ? /%[A-Za-z_][A-Za-z0-9_]*%?/g
    : /\$(\{[^}]*\}?|(?:env:)?[A-Za-z_][A-Za-z0-9_]*|[?$^_])/gi;
}

/** Splits a word into string / variable runs; the rest gets `base`. */
function wordTokens(
  line: string,
  w: Word,
  base: TokenKind,
  dialect: ShellDialect = 'posix',
): Token[] {
  if (dialect !== 'posix') return windowsWordTokens(line, w, base, dialect);
  const out: Token[] = [];
  let i = w.start;
  let runStart = i;
  const flush = (to: number, kind: TokenKind) => {
    if (to > runStart) out.push({ start: runStart, end: to, kind });
    runStart = to;
  };
  while (i < w.end) {
    const c = line[i];
    if (c === "'") {
      flush(i, base);
      const close = line.indexOf("'", i + 1);
      i = close < 0 || close >= w.end ? w.end : close + 1;
      flush(i, 'string');
    } else if (c === '"') {
      flush(i, base);
      let j = i + 1;
      while (j < w.end && line[j] !== '"') j += line[j] === '\\' ? 2 : 1;
      i = Math.min(w.end, j + 1);
      // Variables inside double quotes stay visible.
      const inner = line.slice(runStart, i);
      const re = /\$(\{[^}]*\}?|[A-Za-z_][A-Za-z0-9_]*|[?$!#@*0-9])/g;
      let last = runStart;
      for (const m of inner.matchAll(re)) {
        const s = runStart + m.index;
        if (s > last) out.push({ start: last, end: s, kind: 'string' });
        out.push({ start: s, end: s + m[0].length, kind: 'variable' });
        last = s + m[0].length;
      }
      if (i > last) out.push({ start: last, end: i, kind: 'string' });
      runStart = i;
    } else if (c === '$') {
      flush(i, base);
      const m = /^\$(\{[^}]*\}?|\(\(?|[A-Za-z_][A-Za-z0-9_]*|[?$!#@*0-9])?/.exec(
        line.slice(i, w.end),
      );
      i += Math.max(1, m?.[0].length ?? 1);
      flush(i, 'variable');
    } else if (c === '\\') {
      i += 2;
    } else {
      i++;
    }
  }
  flush(Math.min(i, w.end), base);
  return out;
}

/** [`wordTokens`] for PowerShell and cmd. */
function windowsWordTokens(line: string, w: Word, base: TokenKind, dialect: ShellDialect): Token[] {
  const out: Token[] = [];
  const esc = escapeOf(dialect);
  const quotes = dialect === 'cmd' ? '"' : '"\'';
  let i = w.start;
  let runStart = i;
  const flush = (to: number, kind: TokenKind) => {
    if (to > runStart) out.push({ start: runStart, end: to, kind });
    runStart = to;
  };
  /** Marks variables inside `[from, to)`, the rest as `kind`. */
  const withVariables = (from: number, to: number, kind: TokenKind) => {
    const inner = line.slice(from, to);
    let last = from;
    for (const m of inner.matchAll(windowsVariables(dialect))) {
      const s = from + m.index;
      if (s > last) out.push({ start: last, end: s, kind });
      out.push({ start: s, end: s + m[0].length, kind: 'variable' });
      last = s + m[0].length;
    }
    if (to > last) out.push({ start: last, end: to, kind });
    runStart = to;
  };
  while (i < w.end) {
    const c = line[i] ?? '';
    if (quotes.includes(c)) {
      flush(i, base);
      let j = i + 1;
      while (j < w.end) {
        if (line[j] === c) {
          // A doubled quote stays inside the string (PowerShell).
          if (dialect === 'powerShell' && line[j + 1] === c) {
            j += 2;
            continue;
          }
          break;
        }
        j += dialect === 'powerShell' && c === '"' && line[j] === '`' ? 2 : 1;
      }
      i = Math.min(w.end, j + 1);
      if (c === "'") flush(i, 'string');
      else withVariables(runStart, i, 'string');
    } else if (c === esc) {
      i += 2;
    } else {
      i++;
    }
  }
  // Variables outside quotes.
  const end = Math.min(i, w.end);
  if (end > runStart) withVariables(runStart, end, base);
  return out;
}

/**
 * Tokens of `line`, which may be a command of several lines: a line break separates commands
 * (as `;` does) unless the escape character before it continues the line. `known` says whether
 * a command exists (`null`: cannot tell). A command word that ends at `cursor` is still being
 * typed and is never marked unknown.
 */
export function tokenizeLine(
  line: string,
  known: Known,
  cursor = -1,
  dialect: ShellDialect = 'posix',
  options: LexOptions = {},
): Token[] {
  const windows = dialect !== 'posix';
  const esc = escapeOf(dialect);
  const tokens: Token[] = [];
  let i = 0;
  let expectCommand = true;
  /** After a wrapper: skip its options before the wrapped command. */
  let afterWrapper = false;
  /** The command (or subcommand) whose subcommands may follow, until its first argument. */
  let shape: CommandShape | undefined;
  /** The previous word was an option that takes a value: this word is that value. */
  let optionValue = false;
  const startCommand = (name: string) => {
    shape = options.shapes?.(name);
    optionValue = false;
  };
  const n = line.length;
  if (options.aiPrompt && dialect !== 'cmd') {
    const hash = line.search(/\S/);
    if (hash >= 0 && line[hash] === '#') {
      tokens.push({ start: hash, end: hash + 1, kind: 'aiMarker' });
      const text = line.slice(hash + 1).search(/\S/);
      if (text >= 0) tokens.push({ start: hash + 1 + text, end: n, kind: 'aiPrompt' });
      return tokens;
    }
  }
  while (i < n) {
    const c = line[i] ?? '';
    if (c === ' ' || c === '\t') {
      i++;
      continue;
    }
    // A line continuation (the escape character right before a line break): the command goes
    // on in the next line.
    if (c === esc && line[i + 1] === '\n') {
      i += 2;
      continue;
    }
    // A line break ends the command, as `;` does: the next line starts another one.
    if (c === '\n') {
      i++;
      expectCommand = true;
      afterWrapper = false;
      shape = undefined;
      optionValue = false;
      continue;
    }
    if (c === '#' && dialect !== 'cmd' && (i === 0 || /\s/.test(line[i - 1] ?? ''))) {
      // To the end of its line.
      const eol = line.indexOf('\n', i);
      const end = eol < 0 ? n : eol;
      tokens.push({ start: i, end, kind: 'comment' });
      i = end;
      continue;
    }
    const op = OPERATORS.find((o) => line.startsWith(o, i));
    if (op) {
      tokens.push({ start: i, end: i + op.length, kind: 'operator' });
      i += op.length;
      if (SEPARATORS.has(op)) {
        expectCommand = true;
        afterWrapper = false;
        shape = undefined;
      }
      continue;
    }
    // A word: up to unquoted whitespace or operator.
    const start = i;
    while (i < n) {
      const ch = line[i] ?? '';
      if (ch === ' ' || ch === '\t' || ch === '\n') break;
      if (ch === esc) {
        // A line continuation ends the word.
        if (line[i + 1] === '\n') break;
        i += 2;
        continue;
      }
      if (ch === '"' || (ch === "'" && dialect !== 'cmd')) {
        const close = line.indexOf(ch, i + 1);
        i = close < 0 ? n : close + 1;
        continue;
      }
      if (ch === '$' && line[i + 1] === '(' && dialect !== 'cmd') {
        // Command substitution: colour its inside as a nested line.
        let depth = 0;
        let j = i + 1;
        for (; j < n; j++) {
          if (line[j] === '(') depth++;
          else if (line[j] === ')' && --depth === 0) break;
        }
        i = Math.min(n, j + 1);
        continue;
      }
      if (OPERATORS.some((o) => line.startsWith(o, i))) break;
      i++;
    }
    const w: Word = {
      start,
      end: Math.max(i, start + 1),
      text: line.slice(start, Math.max(i, start + 1)),
    };
    i = w.end;

    if (w.text.startsWith('$(')) {
      // Command substitution: its inside is a command line of its own.
      tokens.push({ start: w.start, end: w.start + 2, kind: 'operator' });
      const closed = w.text.endsWith(')') && w.text.length > 2;
      const inner = line.slice(w.start + 2, closed ? w.end - 1 : w.end);
      const nested = { shapes: options.shapes };
      for (const t of tokenizeLine(inner, known, cursor - w.start - 2, dialect, nested)) {
        tokens.push({ ...t, start: t.start + w.start + 2, end: t.end + w.start + 2 });
      }
      if (closed) tokens.push({ start: w.end - 1, end: w.end, kind: 'operator' });
      expectCommand = false;
      continue;
    }

    if (expectCommand && windows) {
      const lower = w.text.toLowerCase();
      if (dialect === 'powerShell' && PS_KEYWORDS.has(lower)) {
        tokens.push({ start: w.start, end: w.end, kind: 'keyword' });
        expectCommand = PS_COMMAND_AFTER.has(lower);
        continue;
      }
      // `$x = …` in PowerShell, `set X=…` is a command in cmd.
      if (dialect === 'powerShell' && w.text.startsWith('$')) {
        tokens.push(...wordTokens(line, w, 'argument', dialect));
        expectCommand = false;
        continue;
      }
      let kind: TokenKind = 'command';
      if (!/["'$`%]/.test(w.text)) {
        const k = known(w.text);
        if (k === false && w.end !== cursor) kind = 'unknownCommand';
      }
      tokens.push(...wordTokens(line, w, kind, dialect));
      expectCommand = false;
      startCommand(w.text);
      continue;
    }

    if (expectCommand) {
      if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(w.text)) {
        const eq = w.text.indexOf('=');
        tokens.push({ start: w.start, end: w.start + eq + 1, kind: 'assignment' });
        tokens.push(...wordTokens(line, { ...w, start: w.start + eq + 1 }, 'argument'));
        continue;
      }
      if (afterWrapper && w.text.startsWith('-')) {
        tokens.push(...wordTokens(line, w, 'option'));
        continue;
      }
      if (KEYWORDS.has(w.text) && !afterWrapper) {
        tokens.push({ start: w.start, end: w.end, kind: 'keyword' });
        expectCommand = COMMAND_AFTER.has(w.text);
        continue;
      }
      const name = w.text.replace(/^\\/, '');
      let kind: TokenKind = 'command';
      if (/["'$`]/.test(name)) kind = 'command';
      else if (!name.includes('/')) {
        const k = known(name);
        if (k === false && w.end !== cursor) kind = 'unknownCommand';
      }
      tokens.push(...wordTokens(line, w, kind));
      expectCommand = false;
      afterWrapper = WRAPPERS.has(name);
      if (afterWrapper) expectCommand = true;
      else startCommand(name);
      continue;
    }

    // `git -C dir commit`: `dir` is the option's value, `commit` still a subcommand.
    if (optionValue) {
      optionValue = false;
      tokens.push(...wordTokens(line, w, 'argument', dialect));
      continue;
    }
    if (shape && !w.text.startsWith('-')) {
      const next = Object.hasOwn(shape.subcommands, w.text) ? shape.subcommands[w.text] : undefined;
      if (next) {
        tokens.push({ start: w.start, end: w.end, kind: 'subcommand' });
        shape = next;
        continue;
      }
    }
    if (shape && w.text.startsWith('-')) {
      // `--message=x` carries its value; `--message x` takes the next word.
      if (!w.text.includes('=') && shape.valueOptions.includes(w.text)) optionValue = true;
    } else if (shape && w.end !== cursor) {
      // The first argument ends the subcommands.
      shape = undefined;
    }

    let base: TokenKind = 'argument';
    if (w.text.startsWith('-') && w.text.length > 1) base = 'option';
    else if (dialect === 'cmd' && /^\/[A-Za-z?]/.test(w.text)) base = 'option';
    else if (windows && WIN_PATH.test(w.text)) base = 'path';
    else if (/^(~|\.{1,2})?\//.test(w.text) || /^\.{1,2}$/.test(w.text) || w.text.startsWith('~'))
      base = 'path';
    if (base === 'option' && w.text.includes('=') && !windows) {
      const eq = w.text.indexOf('=');
      tokens.push({ start: w.start, end: w.start + eq + 1, kind: 'option' });
      tokens.push(...wordTokens(line, { ...w, start: w.start + eq + 1 }, 'argument'));
    } else {
      tokens.push(...wordTokens(line, w, base, dialect));
    }
  }
  return tokens.filter((t) => t.end > t.start);
}

/** A theme colour, by its ANSI palette name. */
export type AnsiColor = 'green' | 'blue' | 'magenta' | 'cyan' | 'red' | 'brightBlack';

export interface TokenStyle {
  /** Text colour from the theme; `null` leaves the terminal's own colour. */
  color: AnsiColor | null;
  /** A dashed red underline: the command does not exist. */
  error?: boolean;
}

/**
 * How each kind is drawn: only the parts that give a command its
 * meaning are coloured (the command, its subcommands and options, and variables), everything
 * else keeps the normal text colour, and a command that does not exist is underlined in red
 * instead of recoloured. All colours come from the terminal theme's ANSI palette.
 */
export const TOKEN_STYLE: Record<TokenKind, TokenStyle> = {
  command: { color: 'green' },
  keyword: { color: 'green' },
  unknownCommand: { color: null, error: true },
  subcommand: { color: 'blue' },
  option: { color: 'magenta' },
  variable: { color: 'cyan' },
  assignment: { color: 'cyan' },
  comment: { color: 'brightBlack' },
  aiMarker: { color: 'magenta' },
  aiPrompt: { color: null },
  string: { color: null },
  operator: { color: null },
  path: { color: null },
  argument: { color: null },
};
