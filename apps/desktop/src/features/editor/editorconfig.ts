// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * EditorConfig (https://editorconfig.org): `.editorconfig` files in a file's folder and the
 * folders above it (up to one with `root = true`) set its indentation, line endings, trailing
 * whitespace and final newline. Read on the file's own machine, so remote projects work too.
 */
import { commands, type FsSource } from '@/lib/ipc';

import { sourceKey } from './store';

/** The properties the editor applies (lower-cased values). */
export interface EditorConfig {
  indentStyle?: 'space' | 'tab';
  indentSize?: number;
  tabWidth?: number;
  endOfLine?: 'lf' | 'crlf';
  trimTrailingWhitespace?: boolean;
  insertFinalNewline?: boolean;
}

interface Section {
  glob: string;
  props: Record<string, string>;
}

export interface ParsedConfig {
  root: boolean;
  sections: Section[];
}

/** Reads the INI-like text of an `.editorconfig` file. */
export function parseEditorConfig(text: string): ParsedConfig {
  const out: ParsedConfig = { root: false, sections: [] };
  let current: Section | null = null;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (line === '' || line.startsWith('#') || line.startsWith(';')) continue;
    const head = /^\[(.*)\]$/.exec(line);
    if (head) {
      current = { glob: head[1] ?? '', props: {} };
      out.sections.push(current);
      continue;
    }
    const eq = line.indexOf('=');
    if (eq < 0) continue;
    const key = line.slice(0, eq).trim().toLowerCase();
    const value = line
      .slice(eq + 1)
      .replace(/\s[#;].*$/, '')
      .trim()
      .toLowerCase();
    if (current) current.props[key] = value;
    else if (key === 'root') out.root = value === 'true';
  }
  return out;
}

function escape(c: string): string {
  return /[.+^$()|\\/]/.test(c) ? `\\${c}` : c;
}

/**
 * A regular expression for an EditorConfig glob, matched against paths relative to the
 * folder of the `.editorconfig` (with `/`). Globs without a `/` match the file name anywhere.
 */
export function globToRegExp(glob: string): RegExp {
  let g = glob;
  if (!g.includes('/')) g = `**/${g}`;
  else if (g.startsWith('/')) g = g.slice(1);
  let re = '';
  let braces = 0;
  for (let i = 0; i < g.length; i++) {
    const c = g.charAt(i);
    if (c === '\\' && i + 1 < g.length) {
      re += escape(g.charAt(++i));
    } else if (c === '*') {
      if (g[i + 1] === '*') {
        i++;
        // `**/` also matches no folder at all.
        if (g[i + 1] === '/') {
          i++;
          re += '(?:.*/)?';
        } else re += '.*';
      } else re += '[^/]*';
    } else if (c === '?') {
      re += '[^/]';
    } else if (c === '[') {
      const end = g.indexOf(']', i + 1);
      if (end < 0) {
        re += '\\[';
        continue;
      }
      let cls = g.slice(i + 1, end);
      if (cls.startsWith('!')) cls = `^${cls.slice(1)}`;
      re += `[${cls.replace(/\\/g, '\\\\')}]`;
      i = end;
    } else if (c === '{') {
      const end = g.indexOf('}', i + 1);
      const inner = end > 0 ? g.slice(i + 1, end) : '';
      const range = /^(-?\d+)\.\.(-?\d+)$/.exec(inner);
      if (range) {
        const [a, b] = [Number(range[1]), Number(range[2])].sort((x, y) => x - y);
        const nums: string[] = [];
        for (let n = a ?? 0; n <= (b ?? 0) && nums.length < 1000; n++) nums.push(String(n));
        re += `(?:${nums.join('|')})`;
        i = end;
      } else if (end > 0 && inner.includes(',')) {
        re += '(?:';
        braces++;
      } else {
        re += '\\{';
      }
    } else if (c === ',' && braces > 0) {
      re += '|';
    } else if (c === '}' && braces > 0) {
      re += ')';
      braces--;
    } else {
      re += escape(c);
    }
  }
  return new RegExp(`^${re}$`);
}

function toConfig(props: Record<string, string>): EditorConfig {
  const out: EditorConfig = {};
  if (props.indent_style === 'space' || props.indent_style === 'tab')
    out.indentStyle = props.indent_style;
  const num = (v: string | undefined) => {
    const n = Number(v);
    return Number.isInteger(n) && n > 0 && n <= 32 ? n : undefined;
  };
  const tabWidth = num(props.tab_width);
  if (tabWidth) out.tabWidth = tabWidth;
  const size = props.indent_size === 'tab' ? (tabWidth ?? 0) || undefined : num(props.indent_size);
  if (size) out.indentSize = size;
  if (props.end_of_line === 'lf' || props.end_of_line === 'crlf') out.endOfLine = props.end_of_line;
  if (props.trim_trailing_whitespace === 'true') out.trimTrailingWhitespace = true;
  if (props.trim_trailing_whitespace === 'false') out.trimTrailingWhitespace = false;
  if (props.insert_final_newline === 'true') out.insertFinalNewline = true;
  if (props.insert_final_newline === 'false') out.insertFinalNewline = false;
  return out;
}

/**
 * The settings for file `path` from `configs`: each a parsed `.editorconfig` with the folder
 * it is in, from the outermost to the nearest (nearer ones and later sections win).
 */
export function resolveEditorConfig(
  path: string,
  configs: { dir: string; config: ParsedConfig }[],
): EditorConfig {
  const props: Record<string, string> = {};
  for (const { dir, config } of configs) {
    const base = dir.replace(/[\\/]+$/, '');
    const rel = path.slice(base.length).replace(/\\/g, '/').replace(/^\/+/, '');
    for (const s of config.sections) {
      let re: RegExp;
      try {
        re = globToRegExp(s.glob);
      } catch {
        continue;
      }
      if (re.test(rel)) Object.assign(props, s.props);
    }
  }
  return toConfig(props);
}

/** Parsed `.editorconfig` files by machine and folder (`null`: none there), for a while. */
const cache = new Map<string, { at: number; value: Promise<ParsedConfig | null> }>();
const TTL = 30_000;
const MAX_DEPTH = 32;

function readConfig(source: FsSource, dir: string): Promise<ParsedConfig | null> {
  const key = `${sourceKey(source)}\n${dir}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < TTL) return hit.value;
  const sep = dir.includes('\\') && !dir.includes('/') ? '\\' : '/';
  const file = `${dir.replace(/[\\/]+$/, '')}${sep}.editorconfig`;
  const value = commands
    .fsReadText(source, file, 256 * 1024)
    .then((f) => (f.text === null ? null : parseEditorConfig(f.text)))
    .catch(() => null);
  cache.set(key, { at: Date.now(), value });
  return value;
}

/** The EditorConfig settings of file `path` on `source` (empty when there are none). */
export async function editorConfigFor(source: FsSource, path: string): Promise<EditorConfig> {
  const found: { dir: string; config: ParsedConfig }[] = [];
  let dir = path.replace(/[\\/][^\\/]*$/, '');
  for (let depth = 0; depth < MAX_DEPTH; depth++) {
    const config = await readConfig(source, dir || '/');
    if (config) {
      found.unshift({ dir: dir || '/', config });
      if (config.root) break;
    }
    const up = dir.replace(/[\\/][^\\/]*$/, '');
    if (up === dir || dir === '' || /^[A-Za-z]:$/.test(dir)) break;
    dir = up;
  }
  return resolveEditorConfig(path, found);
}

/** Forgets what was read (the files may have changed). */
export function clearEditorConfigCache(): void {
  cache.clear();
}
