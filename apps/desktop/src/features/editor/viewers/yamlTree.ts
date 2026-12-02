// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * YAML for the data view (with the `yaml` library, loaded with the first YAML tree): the
 * documents of a file as a tree of `DataNode`s with their places in the text, and sorting the
 * keys of every mapping while keeping comments.
 */
import {
  isAlias,
  isMap,
  isNode,
  isScalar,
  isSeq,
  parseAllDocuments,
  type Document,
  type Node as YamlNode,
} from 'yaml';

import { DataParseError, type DataNode } from './dataTree';

const OPTIONS = { prettyErrors: false, uniqueKeys: false } as const;

function keyText(key: unknown): string {
  if (isScalar(key)) return String(key.value);
  if (key && typeof key === 'object' && 'toJSON' in key) {
    try {
      return JSON.stringify((key as { toJSON: () => unknown }).toJSON());
    } catch {
      // Fall through.
    }
  }
  return String(key);
}

function convert(node: unknown, key: string | number | null, fallback: number): DataNode {
  const [start, end] = (node as YamlNode | null)?.range ?? [fallback, fallback];
  if (isMap(node)) {
    const children = node.items.map((pair) => {
      const k = pair.key as YamlNode | null;
      const keyStart = k?.range?.[0] ?? start;
      const child = convert(pair.value, keyText(pair.key), k?.range?.[1] ?? keyStart);
      child.keyStart = keyStart;
      return child;
    });
    return { kind: 'object', key, children, start, end };
  }
  if (isSeq(node)) {
    const children = node.items.map((item, i) => convert(item, i, start));
    return { kind: 'array', key, children, start, end };
  }
  if (isAlias(node)) return { kind: 'alias', key, value: node.source, start, end };
  if (isScalar(node)) {
    const v = node.value;
    if (v === null || v === undefined) return { kind: 'null', key, value: null, start, end };
    if (typeof v === 'boolean') return { kind: 'boolean', key, value: v, start, end };
    if (typeof v === 'number' || typeof v === 'bigint') {
      const text = node.source ?? String(v);
      return { kind: 'number', key, value: text, start, end };
    }
    return {
      kind: 'string',
      key,
      value:
        typeof v === 'string'
          ? v
          : v instanceof Date
            ? v.toISOString()
            : (node.source ?? JSON.stringify(v)),
      start,
      end,
    };
  }
  return { kind: 'null', key, value: null, start: fallback, end: fallback };
}

function documents(text: string): Document.Parsed[] {
  const docs = parseAllDocuments(text, OPTIONS);
  // A stream of empty documents only (e.g. `---`): an empty list.
  if (!Array.isArray(docs)) return [];
  for (const d of docs) {
    const e = d.errors[0];
    if (e) throw new DataParseError(e.message, text, e.pos[0]);
  }
  return docs;
}

/** Parses YAML: one document as its value, several as a list of documents. */
export function parseYaml(text: string): DataNode {
  const docs = documents(text);
  if (docs.length === 1 && docs[0]) return convert(docs[0].contents, null, 0);
  const children = docs.map((d, i) => convert(d.contents, i, d.range[0]));
  return { kind: 'array', key: null, children, start: 0, end: text.length };
}

/** `text` with the keys of every mapping sorted (comments stay with their entries). */
export function sortYamlKeys(text: string): string {
  const docs = documents(text);
  const sort = (node: unknown) => {
    if (isMap(node)) {
      node.items.sort((a, b) => {
        const x = keyText(a.key);
        const y = keyText(b.key);
        return x < y ? -1 : x > y ? 1 : 0;
      });
      for (const p of node.items) sort(p.value);
    } else if (isSeq(node)) {
      for (const item of node.items) sort(item);
    }
  };
  for (const d of docs) {
    // Comments above the first key are the file's header (up to the last blank line, or all of
    // them if there is none): they stay on top instead of moving with that key.
    const first = isMap(d.contents) ? d.contents.items[0]?.key : null;
    if (isNode(first) && first.commentBefore) {
      const lines = first.commentBefore.split('\n');
      const blank = lines.lastIndexOf('');
      const header = blank === -1 ? lines : lines.slice(0, blank);
      const own = blank === -1 ? [] : lines.slice(blank + 1);
      d.commentBefore = [d.commentBefore, header.join('\n')].filter(Boolean).join('\n');
      first.commentBefore = own.length > 0 ? own.join('\n') : undefined;
    }
    sort(d.contents);
  }
  return docs.map((d) => String(d)).join('');
}
