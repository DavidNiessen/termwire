// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Structured data (JSON, JSON Lines, YAML) as a tree for the data view: a JSON parser that
 * records where each value is in the text (so a node can be revealed in the editor), paths to a
 * node in JSONPath (`$.a.b[3]`) and jq (`.a.b[3]`) notation, the filter, the rows the view shows,
 * and writing a tree back as JSON (format, minify, sort keys).
 *
 * JSON is read leniently: comments and trailing commas are accepted everywhere (JSONC); JSON5
 * files also allow single-quoted strings, unquoted keys, hexadecimal numbers, `Infinity` and
 * `NaN`. Numbers keep the text they were written as, so large integers stay exact.
 */

export type DataKind = 'object' | 'array' | 'string' | 'number' | 'boolean' | 'null' | 'alias';

export interface DataNode {
  kind: DataKind;
  /** The member name (objects) or index (arrays) in the parent; `null` for the root. */
  key: string | number | null;
  /** Scalars: strings decoded, numbers as written, YAML aliases as their anchor name. */
  value?: string | boolean | null;
  children?: DataNode[];
  /** Where the value is in the text: `[start, end)` offsets. */
  start: number;
  end: number;
  /** Where the member's key starts (objects and YAML mappings). */
  keyStart?: number;
}

/** A syntax error at `offset` (`line` and `column` are 1-based). */
export class DataParseError extends Error {
  readonly offset: number;
  readonly line: number;
  readonly column: number;
  constructor(message: string, text: string, offset: number) {
    super(message);
    this.offset = offset;
    const { line, column } = lineColumn(text, offset);
    this.line = line;
    this.column = column;
  }
}

/** 1-based line and column of `offset` in `text`. */
export function lineColumn(text: string, offset: number): { line: number; column: number } {
  let line = 1;
  let lineStart = 0;
  const end = Math.min(offset, text.length);
  for (let i = text.indexOf('\n'); i !== -1 && i < end; i = text.indexOf('\n', i + 1)) {
    line++;
    lineStart = i + 1;
  }
  return { line, column: end - lineStart + 1 };
}

const MAX_DEPTH = 2000;
const STRICT_NUMBER = /-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/y;
const JSON5_NUMBER =
  /[+-]?(?:Infinity|NaN|0[xX][0-9a-fA-F]+|(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?)/y;
const IDENTIFIER = /[A-Za-z_$][\w$]*/y;

class JsonParser {
  i: number;
  constructor(
    readonly text: string,
    readonly json5: boolean,
    start: number,
    readonly end: number,
  ) {
    this.i = start;
  }

  fail(message: string, at = this.i): never {
    throw new DataParseError(message, this.text, at);
  }

  /** Skips whitespace and comments. */
  space(): void {
    const t = this.text;
    while (this.i < this.end) {
      const c = t.charCodeAt(this.i);
      if (c === 32 || c === 10 || c === 13 || c === 9 || c === 0xfeff) {
        this.i++;
      } else if (c === 47 /* / */ && t.charCodeAt(this.i + 1) === 47) {
        const nl = t.indexOf('\n', this.i);
        this.i = nl === -1 || nl > this.end ? this.end : nl;
      } else if (c === 47 && t.charCodeAt(this.i + 1) === 42 /* * */) {
        const close = t.indexOf('*/', this.i + 2);
        if (close === -1 || close + 2 > this.end) this.fail('Unterminated comment');
        this.i = close + 2;
      } else if (
        this.json5 &&
        (c === 0xa0 || c === 0x2028 || c === 0x2029 || c === 11 || c === 12)
      ) {
        this.i++;
      } else {
        return;
      }
    }
  }

  value(key: string | number | null, depth: number): DataNode {
    if (depth > MAX_DEPTH) this.fail('Nested too deeply');
    this.space();
    if (this.i >= this.end) this.fail('Unexpected end of input, expected a value');
    const t = this.text;
    const c = t[this.i];
    const start = this.i;
    if (c === '{') return this.object(key, depth);
    if (c === '[') return this.array(key, depth);
    if (c === '"' || (c === "'" && this.json5))
      return { kind: 'string', key, value: this.string(), start, end: this.i };
    for (const [word, kind, value] of LITERALS) {
      if (t.startsWith(word, this.i) && !/[\w$]/.test(t[this.i + word.length] ?? '')) {
        this.i += word.length;
        return { kind, key, value, start, end: this.i };
      }
    }
    const re = this.json5 ? JSON5_NUMBER : STRICT_NUMBER;
    re.lastIndex = this.i;
    const m = re.exec(t);
    if (m && m[0].length > 0) {
      this.i += m[0].length;
      return { kind: 'number', key, value: m[0], start, end: this.i };
    }
    return this.fail(`Unexpected ${describe(t, this.i)}, expected a value`);
  }

  object(key: string | number | null, depth: number): DataNode {
    const start = this.i++;
    const children: DataNode[] = [];
    this.space();
    if (this.text[this.i] === '}') {
      this.i++;
      return { kind: 'object', key, children, start, end: this.i };
    }
    for (;;) {
      this.space();
      const keyStart = this.i;
      const c = this.text[this.i];
      let name: string;
      if (c === '"' || (c === "'" && this.json5)) {
        name = this.string();
      } else if (this.json5 && c !== undefined) {
        IDENTIFIER.lastIndex = this.i;
        const m = IDENTIFIER.exec(this.text);
        if (!m) this.fail(`Unexpected ${describe(this.text, this.i)}, expected a property name`);
        name = m[0];
        this.i += name.length;
      } else {
        this.fail(
          this.i >= this.end
            ? 'Unexpected end of input, expected a property name'
            : `Unexpected ${describe(this.text, this.i)}, expected a property name in double quotes`,
        );
      }
      this.space();
      if (this.text[this.i] !== ':') this.fail(`Expected ':' after property name`);
      this.i++;
      const child = this.value(name, depth + 1);
      child.keyStart = keyStart;
      children.push(child);
      this.space();
      const sep = this.text[this.i];
      if (sep === ',') {
        this.i++;
        this.space();
        // A trailing comma.
        if (this.text[this.i] === '}') {
          this.i++;
          break;
        }
      } else if (sep === '}') {
        this.i++;
        break;
      } else {
        this.fail(
          this.i >= this.end
            ? `Unexpected end of input, expected ',' or '}'`
            : `Expected ',' or '}' after property value`,
        );
      }
    }
    return { kind: 'object', key, children, start, end: this.i };
  }

  array(key: string | number | null, depth: number): DataNode {
    const start = this.i++;
    const children: DataNode[] = [];
    this.space();
    if (this.text[this.i] === ']') {
      this.i++;
      return { kind: 'array', key, children, start, end: this.i };
    }
    for (;;) {
      children.push(this.value(children.length, depth + 1));
      this.space();
      const sep = this.text[this.i];
      if (sep === ',') {
        this.i++;
        this.space();
        if (this.text[this.i] === ']') {
          this.i++;
          break;
        }
      } else if (sep === ']') {
        this.i++;
        break;
      } else {
        this.fail(
          this.i >= this.end
            ? `Unexpected end of input, expected ',' or ']'`
            : `Expected ',' or ']' after array element`,
        );
      }
    }
    return { kind: 'array', key, children, start, end: this.i };
  }

  /** A quoted string at the cursor, decoded. */
  string(): string {
    const t = this.text;
    const quote = t.charCodeAt(this.i);
    const start = ++this.i;
    // Fast path: no escapes.
    let j = start;
    while (j < this.end) {
      const c = t.charCodeAt(j);
      if (c === quote || c === 92 /* \ */ || c < 32) break;
      j++;
    }
    if (j < this.end && t.charCodeAt(j) === quote) {
      this.i = j + 1;
      return t.slice(start, j);
    }
    let out = t.slice(start, j);
    this.i = j;
    while (this.i < this.end) {
      const c = t.charCodeAt(this.i);
      if (c === quote) {
        this.i++;
        return out;
      }
      if (c < 32 && !(this.json5 && c === 9)) this.fail('Control character in string');
      if (c !== 92) {
        out += t.charAt(this.i++);
        continue;
      }
      const e = t[this.i + 1];
      this.i += 2;
      switch (e) {
        case '"':
        case '\\':
        case '/':
          out += e;
          break;
        case 'b':
          out += '\b';
          break;
        case 'f':
          out += '\f';
          break;
        case 'n':
          out += '\n';
          break;
        case 'r':
          out += '\r';
          break;
        case 't':
          out += '\t';
          break;
        case 'u': {
          const hex = t.slice(this.i, this.i + 4);
          if (!/^[0-9a-fA-F]{4}$/.test(hex)) this.fail('Invalid unicode escape', this.i - 2);
          out += String.fromCharCode(parseInt(hex, 16));
          this.i += 4;
          break;
        }
        default:
          if (!this.json5 || e === undefined) this.fail('Invalid escape in string', this.i - 2);
          if (e === 'x') {
            const hex = t.slice(this.i, this.i + 2);
            if (!/^[0-9a-fA-F]{2}$/.test(hex)) this.fail('Invalid escape in string', this.i - 2);
            out += String.fromCharCode(parseInt(hex, 16));
            this.i += 2;
          } else if (e === '\n' || e === ' ' || e === ' ') {
            // A line continuation.
          } else if (e === '\r') {
            if (t[this.i] === '\n') this.i++;
          } else {
            out += e === 'v' ? '\v' : e === '0' ? '\0' : e;
          }
      }
    }
    return this.fail('Unterminated string', start - 1);
  }
}

const LITERALS: [string, DataKind, boolean | null | string][] = [
  ['true', 'boolean', true],
  ['false', 'boolean', false],
  ['null', 'null', null],
];

/** A short description of what is at `i` for error messages. */
function describe(text: string, i: number): string {
  const c = text[i];
  if (c === undefined) return 'end of input';
  const word = /^[\w$]+/.exec(text.slice(i, i + 24))?.[0];
  return word ? `'${word}'` : `'${c}'`;
}

/** Parses JSON (with comments and trailing commas; JSON5 if `json5`). */
export function parseJson(text: string, json5 = false): DataNode {
  const p = new JsonParser(text, json5, 0, text.length);
  const root = p.value(null, 0);
  p.space();
  if (p.i < text.length) p.fail(`Unexpected ${describe(text, p.i)} after the end of the value`);
  return root;
}

/** Parses JSON Lines: each non-empty line a value, shown as a list of records. */
export function parseJsonLines(text: string): DataNode {
  const children: DataNode[] = [];
  let start = 0;
  while (start <= text.length) {
    const nl = text.indexOf('\n', start);
    const end = nl === -1 ? text.length : nl;
    if (text.slice(start, end).trim() !== '') {
      const p = new JsonParser(text, false, start, end);
      const record = p.value(children.length, 1);
      p.space();
      if (p.i < end && text[p.i] !== '\r')
        p.fail(`Unexpected ${describe(text, p.i)} after the record (one value per line)`);
      children.push(record);
    }
    if (nl === -1) break;
    start = nl + 1;
  }
  return { kind: 'array', key: null, children, start: 0, end: text.length };
}

/** Whether JSON `text` has comments (which writing it back would lose). */
export function hasJsonComments(text: string): boolean {
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '"' || c === "'") {
      for (i++; i < text.length && text[i] !== c && text[i] !== '\n'; i++)
        if (text[i] === '\\') i++;
    } else if (c === '/' && (text[i + 1] === '/' || text[i + 1] === '*')) {
      return true;
    }
  }
  return false;
}

// --- Paths -------------------------------------------------------------------------------------

const PLAIN_KEY = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** A JSONPath expression for `keys` (from the root): `$.a.b[3]`, `$['a b']`. */
export function jsonPath(keys: (string | number)[]): string {
  let out = '$';
  for (const k of keys) {
    if (typeof k === 'number') out += `[${String(k)}]`;
    else if (PLAIN_KEY.test(k)) out += `.${k}`;
    else out += `['${k.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}']`;
  }
  return out;
}

/** A jq filter for `keys` (from the root): `.a.b[3]`, `.["a b"]`, `.` for the root. */
export function jqPath(keys: (string | number)[]): string {
  let out = '';
  for (const k of keys) {
    if (typeof k === 'number') out += out === '' ? `.[${String(k)}]` : `[${String(k)}]`;
    else if (PLAIN_KEY.test(k)) out += `.${k}`;
    else out += out === '' ? `.[${JSON.stringify(k)}]` : `[${JSON.stringify(k)}]`;
  }
  return out || '.';
}

// --- Writing JSON ------------------------------------------------------------------------------

export interface WriteOptions {
  /** One level of indentation (`''` for compact output). */
  indent: string;
  sortKeys?: boolean;
}

const VALID_NUMBER = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$/;

/** A number's text as valid JSON (JSON5 hex or `Infinity` converted; not finite: `null`). */
function jsonNumber(raw: string): string {
  if (VALID_NUMBER.test(raw)) return raw;
  const n = Number(raw);
  return Number.isFinite(n) ? String(n) : 'null';
}

function compareKeys(a: DataNode, b: DataNode): number {
  const x = String(a.key);
  const y = String(b.key);
  return x < y ? -1 : x > y ? 1 : 0;
}

/** Writes `node` as JSON (comments are not kept). */
export function writeJson(node: DataNode, opts: WriteOptions, level = 0): string {
  switch (node.kind) {
    case 'string':
    case 'alias':
      return JSON.stringify(node.value ?? '');
    case 'number':
      return jsonNumber(String(node.value));
    case 'boolean':
      return node.value ? 'true' : 'false';
    case 'null':
      return 'null';
    case 'array':
    case 'object': {
      const object = node.kind === 'object';
      let items = node.children ?? [];
      if (items.length === 0) return object ? '{}' : '[]';
      if (object && opts.sortKeys) items = [...items].sort(compareKeys);
      const inner = opts.indent.repeat(level + 1);
      const parts = items.map((c) => {
        const v = writeJson(c, opts, level + 1);
        if (!object) return v;
        return `${JSON.stringify(String(c.key))}:${opts.indent ? ' ' : ''}${v}`;
      });
      const [open, close] = object ? ['{', '}'] : ['[', ']'];
      if (!opts.indent) return `${open}${parts.join(',')}${close}`;
      const outer = opts.indent.repeat(level);
      return `${open}\n${inner}${parts.join(`,\n${inner}`)}\n${outer}${close}`;
    }
  }
}

/** Writes JSON Lines: each record compact on its own line. */
export function writeJsonLines(root: DataNode, sortKeys: boolean, trailingNewline: boolean) {
  const lines = (root.children ?? []).map((c) => writeJson(c, { indent: '', sortKeys }));
  return lines.join('\n') + (trailingNewline && lines.length > 0 ? '\n' : '');
}

/** The text "Copy value" puts on the clipboard: a string itself, anything else as JSON. */
export function copyValueText(node: DataNode): string {
  if (node.kind === 'string') return String(node.value ?? '');
  if (node.kind === 'alias') return `*${String(node.value)}`;
  if (node.kind === 'number') return String(node.value);
  return writeJson(node, { indent: '  ' });
}

// --- Filter and rows ---------------------------------------------------------------------------

/** The text of a scalar as shown and matched by the filter. */
export function scalarText(node: DataNode): string {
  if (node.kind === 'null') return 'null';
  if (node.kind === 'alias') return `*${String(node.value)}`;
  return String(node.value);
}

export interface Match {
  /** Nodes whose key or value matches. */
  hits: Set<DataNode>;
  /** Nodes with a hit at or below them. */
  onPath: Set<DataNode>;
}

/** The nodes whose key or (scalar) value contains `query` (case-insensitive). */
export function findMatches(root: DataNode, query: string): Match {
  const q = query.toLowerCase();
  const hits = new Set<DataNode>();
  const onPath = new Set<DataNode>();
  const walk = (n: DataNode): boolean => {
    let found = false;
    if (n.key !== null && String(n.key).toLowerCase().includes(q)) found = true;
    if (!n.children && scalarText(n).toLowerCase().includes(q)) found = true;
    if (found) hits.add(n);
    for (const c of n.children ?? []) if (walk(c)) found = true;
    if (found) onPath.add(n);
    return found;
  };
  walk(root);
  return { hits, onPath };
}

export interface Row {
  node: DataNode;
  depth: number;
  /** Stable across re-parses: the keys from the root. */
  id: string;
  parent: Row | null;
  open: boolean;
}

/** Which nodes are open: a base rule and the nodes toggled against it. */
export interface Expansion {
  base: 'default' | 'all' | 'none';
  toggled: ReadonlySet<string>;
}

/** Whether the node `id` at `depth` is open (`defaultDepth`: levels open by default). */
export function isOpen(e: Expansion, id: string, depth: number, defaultDepth: number): boolean {
  const base = e.base === 'all' ? true : e.base === 'none' ? depth === 0 : depth < defaultDepth;
  return e.toggled.has(id) ? !base : base;
}

/** How many levels are open at first: two for small documents, the root for large ones. */
export function defaultDepth(root: DataNode): number {
  let count = 0;
  for (const c of root.children ?? []) count += 1 + (c.children?.length ?? 0);
  return count <= 400 ? 2 : 1;
}

/** The id of the child `key` of the node `parentId`. */
export function childId(parentId: string, key: string | number | null): string {
  return parentId === '' && key === null ? '' : `${parentId}\u0001${String(key)}`;
}

/** The keys from the root to the node of `row`. */
export function keysOf(row: Row): (string | number)[] {
  const keys: (string | number)[] = [];
  for (let r: Row | null = row; r; r = r.parent) if (r.node.key !== null) keys.push(r.node.key);
  return keys.reverse();
}

/**
 * The rows shown: open containers' children, depth-first. With a filter, only the paths to
 * matches (opened), and below a match everything as usual.
 */
export function flatten(
  root: DataNode,
  open: (id: string, depth: number) => boolean,
  match: Match | null,
): Row[] {
  const rows: Row[] = [];
  const visit = (node: DataNode, depth: number, parent: Row | null, inHit: boolean) => {
    const id = parent ? childId(parent.id, node.key) : '';
    const filtered = Boolean(match) && !inHit;
    const hit = match?.hits.has(node) ?? false;
    const forced = filtered && !hit && Boolean(node.children?.length);
    const row: Row = { node, depth, id, parent, open: false };
    row.open = Boolean(node.children) && (forced || open(id, depth));
    rows.push(row);
    if (!row.open) return;
    for (const c of node.children ?? []) {
      if (filtered && !hit && !match?.onPath.has(c)) continue;
      visit(c, depth + 1, row, inHit || hit);
    }
  };
  if (!match || match.onPath.has(root)) visit(root, 0, null, false);
  return rows;
}
