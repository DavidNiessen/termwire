// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Which folder the names in a command's output are in. A listing of another folder (`ls src`,
 * `dir C:\x`, `Get-ChildItem -Path src`) prints names relative to that folder, a recursive or
 * multi-folder listing (`ls -R`, `ls a b`) prints a header above each folder's names (`src:`,
 * `Directory: C:\x`). File names in the output are found by the entries of these folders (see
 * `fileLinks.ts`).
 *
 * Folders are given as written: relative to the folder the command ran in, `~/…`, or absolute.
 * [`CWD`] is the folder the command ran in.
 */

/** The folder the command ran in. */
export const CWD = '.';

/** Commands that list folders: `ls` and its relatives, and PowerShell's `Get-ChildItem`. */
const LISTERS = new Set([
  'ls',
  'dir',
  'vdir',
  'gls',
  'll',
  'la',
  'l',
  'exa',
  'eza',
  'lsd',
  'gci',
  'get-childitem',
]);

/** Words that run the command after them (`sudo ls src`). */
const WRAPPERS = new Set(['sudo', 'doas', 'command', 'builtin', 'time', 'nocorrect', 'noglob']);

/** Commands a listing can be piped into that still print its lines as they are. */
const FILTERS = new Set([
  'head',
  'tail',
  'grep',
  'egrep',
  'fgrep',
  'rg',
  'sort',
  'uniq',
  'less',
  'more',
  'cat',
  'column',
  'fzf',
  'select-object',
  'select',
  'where-object',
  'where',
  '?',
  'sort-object',
  'out-host',
  'oh',
  'out-string',
  'format-table',
  'ft',
  'format-wide',
  'fw',
  'format-list',
  'fl',
]);

/** Options of the listers that take the next word as their value (when not written `--x=v`). */
const VALUE_OPTIONS: Record<'gnu' | 'eza' | 'lsd', Set<string>> = {
  gnu: new Set([
    '-I',
    '-T',
    '-w',
    '--ignore',
    '--hide',
    '--format',
    '--sort',
    '--time',
    '--time-style',
    '--width',
    '--tabsize',
    '--block-size',
    '--quoting-style',
    '--indicator-style',
  ]),
  eza: new Set([
    '-L',
    '-s',
    '-t',
    '-I',
    '-w',
    '--level',
    '--sort',
    '--time',
    '--time-style',
    '--ignore-glob',
    '--width',
    '--color',
    '--colour',
  ]),
  lsd: new Set(['-I', '--depth', '--sort', '--date', '--blocks', '--ignore-glob', '--config-file']),
};

/** PowerShell parameters (any case) whose value is a folder to list. */
const PS_PATH = new Set(['-path', '-literalpath', '-lp', '-pspath']);
/** PowerShell parameters (any case) with a value that is not a folder. */
const PS_VALUE = new Set(['-filter', '-include', '-exclude', '-depth', '-attributes']);
/** PowerShell switches (any case), told apart from clusters of short options (`-Hidden`). */
const PS_SWITCHES = new Set([
  '-recurse',
  '-force',
  '-name',
  '-file',
  '-directory',
  '-hidden',
  '-readonly',
  '-system',
  '-followsymlink',
]);

/** What a listing command lists. */
export interface ListCommand {
  /** The folders (or files) named, as written. */
  folders: string[];
  /**
   * Whether it names something that cannot be known from the command line alone: a glob, a
   * variable or a command substitution the shell expands.
   */
  expanded: boolean;
  /** `ls -d`: folders named are listed themselves, not their contents. */
  itself: boolean;
}

/**
 * The words of one command line, without quotes; `null` past a control operator that is not a
 * pipe (`;`, `&&`, `||`, `&`), as the output may then come from several commands. Pipes split
 * the words into stages. A word that held a quoted part is marked, as quotes keep globs and
 * variables from being expanded.
 */
function stages(line: string): { word: string; quoted: boolean }[][] | null {
  const out: { word: string; quoted: boolean }[][] = [[]];
  let word = '';
  let quoted = false;
  let inWord = false;
  const end = () => {
    if (inWord) out[out.length - 1]?.push({ word, quoted });
    word = '';
    quoted = false;
    inWord = false;
  };
  for (let i = 0; i < line.length; i++) {
    const c = line.charAt(i);
    if (c === "'" || c === '"') {
      const close = line.indexOf(c, i + 1);
      if (close < 0) return null;
      word += line.slice(i + 1, close);
      quoted = true;
      inWord = true;
      i = close;
    } else if (c === '\\' && /[\s'"\\|&;]/.test(line.charAt(i + 1))) {
      // `my\ dir` (a backslash before anything else is kept: `C:\x` in PowerShell).
      word += line.charAt(i + 1);
      inWord = true;
      i++;
    } else if (/\s/.test(c)) {
      end();
    } else if (c === '>' || c === '<' || (c === '&' && line.charAt(i + 1) === '>')) {
      // A redirection (`> out`, `2>/dev/null`, `2>&1`, `&> log`): neither the number before
      // it nor its target is a folder to list.
      if (inWord && /^\d+$/.test(word)) {
        word = '';
        inWord = false;
      } else end();
      while (/[<>&|]/.test(line.charAt(i + 1))) i++;
      if (line.charAt(i) === '&' && /[\d-]/.test(line.charAt(i + 1))) {
        while (/[\d-]/.test(line.charAt(i + 1))) i++;
      } else {
        while (/\s/.test(line.charAt(i + 1))) i++;
        i += (/^\S+/.exec(line.slice(i + 1))?.[0] ?? '').length;
      }
    } else if (c === '|' && line.charAt(i + 1) !== '|') {
      end();
      out.push([]);
    } else if (c === ';' || c === '&' || c === '|') {
      return null;
    } else {
      word += c;
      inWord = true;
    }
  }
  end();
  return out;
}

/** The name a command word runs (`/bin/ls` and `\ls` run `ls`), in lower case. */
function commandName(word: string): string {
  const base = word.replace(/^\\/, '').split(/[\\/]/).pop() ?? word;
  return base.replace(/\.exe$/i, '').toLowerCase();
}

/** Reads `command` as a command that lists folders; `null` if it is not one. */
export function parseListCommand(command: string): ListCommand | null {
  if (command.includes('\n')) return null;
  const parts = stages(command.trim());
  if (!parts) return null;
  const [first, ...rest] = parts;
  if (!first || rest.some((s) => !s[0] || !FILTERS.has(commandName(s[0].word)))) return null;
  let i = 0;
  // `FOO=1 sudo ls …`
  while (i < first.length) {
    const w = first[i]?.word ?? '';
    if (/^[A-Za-z_]\w*=/.test(w) || WRAPPERS.has(w) || w === 'env') i++;
    else break;
  }
  const name = commandName(first[i]?.word ?? '');
  if (!LISTERS.has(name)) return null;
  const family = name === 'eza' || name === 'exa' ? 'eza' : name === 'lsd' ? 'lsd' : 'gnu';
  const out: ListCommand = { folders: [], expanded: false, itself: false };
  const operand = (w: { word: string; quoted: boolean }) => {
    if (!w.quoted && /[*?[{$`]|^~[^/\\]/.test(w.word)) out.expanded = true;
    else if (w.quoted && /[$`]/.test(w.word)) out.expanded = true;
    else out.folders.push(w.word);
  };
  let options = true;
  for (i++; i < first.length; i++) {
    const w = first[i];
    if (!w) continue;
    const word = w.word;
    if (options && !w.quoted && word === '--') {
      options = false;
    } else if (options && !w.quoted && /^-./.test(word)) {
      const lower = word.toLowerCase();
      if (PS_PATH.has(lower)) {
        const v = first[++i];
        if (v) operand(v);
      } else if (PS_VALUE.has(lower) || VALUE_OPTIONS[family].has(word)) {
        i++;
      } else if (PS_SWITCHES.has(lower)) {
        // `-Directory` lists the folders in the folder it is given, not that folder.
      } else if (word === '--directory' || word === '--list-dirs' || /^-[^-]*d/.test(word)) {
        // `-d`, alone or among short options (`-ld`).
        out.itself = true;
      }
    } else if (options && !w.quoted && name === 'dir' && /^\/[A-Za-z?](?::\S*)?$/.test(word)) {
      // cmd's `dir /b /a:d`.
    } else {
      operand(w);
    }
  }
  return out;
}

/**
 * The folder a header line of a listing names: `src:` (`ls a b`, `ls -R`) or an absolute path
 * after a label (`Directory: C:\x` in PowerShell, ` Directory of C:\x` in cmd, in any language).
 * Only a line after an empty one (or the first) is a header.
 */
export function headerFolder(line: string): string | null {
  const text = line.trimEnd();
  const labelled = /^\s*\p{L}[\p{L} ]{0,40}?:?\s+((?:[A-Za-z]:[\\/]|\/).*)$/u.exec(text);
  if (labelled?.[1]) return labelled[1];
  const ls = /^(\S.*):$/.exec(text)?.[1];
  if (!ls) return null;
  // `ls` quotes names it would have to escape: `'my dir':`.
  const quoted = /^'(.*)'$|^"(.*)"$/.exec(ls);
  return quoted ? (quoted[1] ?? quoted[2] ?? ls) : ls;
}

/** `list` without repeats, in order. */
function unique(list: string[]): readonly string[] {
  return [...new Set(list)];
}

/**
 * For each of `lines` (the output of `command`, in order), the folders its names may be in,
 * nearest first: the folder of the header above it, the one folder the command lists, the
 * folder the command ran in ([`CWD`]).
 */
export function outputFolders(command: string, lines: readonly string[]): (readonly string[])[] {
  const cmd = parseListCommand(command);
  const only = [CWD] as const;
  if (!cmd) return lines.map(() => only);
  // One folder named: its contents (if it is a folder; a file is listed by its name).
  const one = cmd.folders[0];
  const base =
    !cmd.itself && !cmd.expanded && cmd.folders.length === 1 && one !== undefined
      ? unique([one, CWD])
      : only;
  let current = base;
  let afterBlank = true;
  return lines.map((line) => {
    const header = afterBlank ? headerFolder(line) : null;
    afterBlank = line.trim() === '';
    if (header === null) return current;
    current = unique([header, ...base]);
    // The header itself is a path written from where the command ran.
    return base;
  });
}
