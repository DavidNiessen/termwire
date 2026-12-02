// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, it } from 'vitest';

import { transformData } from './data';
import {
  copyValueText,
  DataParseError,
  findMatches,
  flatten,
  hasJsonComments,
  isOpen,
  jqPath,
  jsonPath,
  keysOf,
  lineColumn,
  parseJson,
  parseJsonLines,
  writeJson,
  type DataNode,
} from './dataTree';

function child(node: DataNode, ...keys: (string | number)[]): DataNode {
  let n: DataNode | undefined = node;
  for (const k of keys) n = n?.children?.find((c) => c.key === k);
  if (!n) throw new Error(`no ${keys.join('.')}`);
  return n;
}

function errorOf(fn: () => unknown): DataParseError {
  try {
    fn();
  } catch (e) {
    if (e instanceof DataParseError) return e;
    throw e;
  }
  throw new Error('no error');
}

describe('parseJson', () => {
  const text = '{\n  "name": "api",\n  "ports": [80, 443],\n  "tls": true,\n  "x": null\n}';

  it('builds the tree with kinds and values', () => {
    const root = parseJson(text);
    expect(root.kind).toBe('object');
    expect(root.children?.map((c) => c.key)).toEqual(['name', 'ports', 'tls', 'x']);
    expect(child(root, 'name').value).toBe('api');
    expect(child(root, 'ports').kind).toBe('array');
    expect(child(root, 'ports', 1)).toMatchObject({ kind: 'number', value: '443' });
    expect(child(root, 'tls')).toMatchObject({ kind: 'boolean', value: true });
    expect(child(root, 'x').kind).toBe('null');
  });

  it('records where each value and key is', () => {
    const root = parseJson(text);
    const ports = child(root, 'ports');
    expect(text.slice(ports.start, ports.end)).toBe('[80, 443]');
    expect(text.slice(ports.keyStart, ports.keyStart! + 7)).toBe('"ports"');
    const port = child(root, 'ports', 1);
    expect(text.slice(port.start, port.end)).toBe('443');
    expect(lineColumn(text, port.start)).toEqual({ line: 3, column: 17 });
  });

  it('decodes escapes and keeps numbers as written', () => {
    const root = parseJson('{"s": "a\\n\\u00e9\\"", "big": 12345678901234567890, "f": 1.50}');
    expect(child(root, 's').value).toBe('a\né"');
    expect(child(root, 'big').value).toBe('12345678901234567890');
    expect(child(root, 'f').value).toBe('1.50');
  });

  it('accepts comments and trailing commas', () => {
    const root = parseJson('// head\n{\n  "a": 1, /* inline */\n  "b": [1, 2,],\n}\n');
    expect(root.children?.map((c) => c.key)).toEqual(['a', 'b']);
    expect(child(root, 'b').children).toHaveLength(2);
  });

  it('reads JSON5 extras only for JSON5', () => {
    const src = "{unquoted: 'single', hex: 0x1F, inf: -Infinity, half: .5}";
    const root = parseJson(src, true);
    expect(child(root, 'unquoted').value).toBe('single');
    expect(child(root, 'hex').value).toBe('0x1F');
    expect(() => parseJson(src)).toThrow(DataParseError);
  });

  it('reports errors with line and column', () => {
    const e = errorOf(() => parseJson('{\n  "a": 1\n  "b": 2\n}'));
    expect(e.message).toMatch(/Expected ',' or '}'/);
    expect([e.line, e.column]).toEqual([3, 3]);
    expect(errorOf(() => parseJson('[1, 2')).message).toMatch(/end of input/);
    expect(errorOf(() => parseJson('{"a": tru}')).message).toMatch(/'tru'/);
    expect(errorOf(() => parseJson('"open')).message).toMatch(/Unterminated string/);
    expect(errorOf(() => parseJson('{} {}')).message).toMatch(/after the end/);
  });

  it('parses a large document quickly', () => {
    const items = Array.from({ length: 50_000 }, (_, i) => ({ id: i, name: `n${String(i)}` }));
    const big = JSON.stringify({ items });
    const t0 = performance.now();
    const root = parseJson(big);
    expect(child(root, 'items').children).toHaveLength(50_000);
    expect(performance.now() - t0).toBeLessThan(2000);
  });
});

describe('parseJsonLines', () => {
  it('reads one record per line, skipping blank lines', () => {
    const text = '{"a": 1}\n\n{"a": 2}\r\n[3]\n';
    const root = parseJsonLines(text);
    expect(root.kind).toBe('array');
    expect(root.children?.map((c) => c.key)).toEqual([0, 1, 2]);
    const second = child(root, 1);
    expect(text.slice(second.start, second.end)).toBe('{"a": 2}');
  });

  it('reports the line of a broken record', () => {
    const e = errorOf(() => parseJsonLines('{"a": 1}\n{"a": }\n'));
    expect(e.line).toBe(2);
    expect(errorOf(() => parseJsonLines('{"a": 1} {"b": 2}')).message).toMatch(/one value/);
  });
});

describe('paths', () => {
  it('writes JSONPath', () => {
    expect(jsonPath([])).toBe('$');
    expect(jsonPath(['a', 'b', 3])).toBe('$.a.b[3]');
    expect(jsonPath(['a b', "it's"])).toBe("$['a b']['it\\'s']");
    expect(jsonPath([0, 'x-y'])).toBe("$[0]['x-y']");
  });

  it('writes jq filters', () => {
    expect(jqPath([])).toBe('.');
    expect(jqPath(['a', 'b', 3])).toBe('.a.b[3]');
    expect(jqPath([3, 'a'])).toBe('.[3].a');
    expect(jqPath(['a b'])).toBe('.["a b"]');
    expect(jqPath(['a', 'x-y', 0])).toBe('.a["x-y"][0]');
  });
});

describe('writeJson', () => {
  const root = parseJson('{"b": [1, {"d": 2, "c": null}], "a": "x", "e": {}}');

  it('formats and minifies', () => {
    expect(writeJson(root, { indent: '' })).toBe('{"b":[1,{"d":2,"c":null}],"a":"x","e":{}}');
    expect(writeJson(root, { indent: '  ' })).toBe(
      '{\n  "b": [\n    1,\n    {\n      "d": 2,\n      "c": null\n    }\n  ],\n  "a": "x",\n  "e": {}\n}',
    );
  });

  it('sorts keys at every level', () => {
    expect(writeJson(root, { indent: '', sortKeys: true })).toBe(
      '{"a":"x","b":[1,{"c":null,"d":2}],"e":{}}',
    );
  });

  it('writes JSON5 numbers as valid JSON', () => {
    const r = parseJson('[0x10, +1, Infinity, 1e3]', true);
    expect(writeJson(r, { indent: '' })).toBe('[16,1,null,1e3]');
  });

  it('copies values', () => {
    expect(copyValueText(child(root, 'a'))).toBe('x');
    expect(copyValueText(child(root, 'b', 1))).toBe('{\n  "d": 2,\n  "c": null\n}');
    expect(copyValueText(child(root, 'b', 0))).toBe('1');
  });
});

describe('transformData', () => {
  it('formats, minifies and sorts JSON keeping a final newline', async () => {
    const text = '{"b":1,"a":[1,2]}\n';
    expect(await transformData(text, 'json', 'format', '  ')).toBe(
      '{\n  "b": 1,\n  "a": [\n    1,\n    2\n  ]\n}\n',
    );
    expect(await transformData(text, 'json', 'sortKeys', '\t')).toBe(
      '{\n\t"a": [\n\t\t1,\n\t\t2\n\t],\n\t"b": 1\n}\n',
    );
    expect(await transformData('{ "a" : 1 }', 'json', 'minify', '  ')).toBe('{"a":1}');
  });

  it('rewrites JSON Lines record by record', async () => {
    expect(await transformData('{"b": 1, "a": 2}\n{ "c": 3 }\n', 'jsonl', 'sortKeys', '  ')).toBe(
      '{"a":2,"b":1}\n{"c":3}\n',
    );
  });

  it('fails on text that does not parse', async () => {
    await expect(transformData('{"a": }', 'json', 'format', '  ')).rejects.toThrow(DataParseError);
  });
});

describe('hasJsonComments', () => {
  it('finds comments outside strings', () => {
    expect(hasJsonComments('{"url": "http://x/*y*/"}')).toBe(false);
    expect(hasJsonComments('{"a": 1 // why\n}')).toBe(true);
    expect(hasJsonComments('/* head */ {}')).toBe(true);
  });
});

describe('rows', () => {
  const root = parseJson('{"server": {"port": 8080, "host": "db"}, "tags": ["a", "prod"]}');
  const all = (id: string, depth: number) =>
    isOpen({ base: 'all', toggled: new Set() }, id, depth, 1);

  it('lists open nodes depth-first with ids and paths', () => {
    const rows = flatten(root, all, null);
    expect(rows.map((r) => r.node.key)).toEqual([null, 'server', 'port', 'host', 'tags', 0, 1]);
    const host = rows[3];
    expect(host && keysOf(host)).toEqual(['server', 'host']);
    expect(rows[5]?.depth).toBe(2);
  });

  it('opens by depth, toggles and collapses all', () => {
    const toggled = new Set<string>();
    const byDefault = flatten(
      root,
      (id, d) => isOpen({ base: 'default', toggled }, id, d, 1),
      null,
    );
    expect(byDefault.map((r) => r.node.key)).toEqual([null, 'server', 'tags']);
    const server = byDefault[1]?.id ?? '';
    toggled.add(server);
    const opened = flatten(root, (id, d) => isOpen({ base: 'default', toggled }, id, d, 1), null);
    expect(opened.map((r) => r.node.key)).toEqual([null, 'server', 'port', 'host', 'tags']);
    const none = flatten(
      root,
      (id, d) => isOpen({ base: 'none', toggled: new Set() }, id, d, 1),
      null,
    );
    expect(none.map((r) => r.node.key)).toEqual([null, 'server', 'tags']);
  });

  it('filters by key and value, showing the paths to matches', () => {
    const closed = (id: string, d: number) =>
      isOpen({ base: 'none', toggled: new Set() }, id, d, 1);
    const byValue = findMatches(root, 'prod');
    expect(byValue.hits.size).toBe(1);
    expect(flatten(root, closed, byValue).map((r) => r.node.key)).toEqual([null, 'tags', 1]);
    const byKey = findMatches(root, 'serv');
    // A matching container shows as usual below it (here closed).
    expect(flatten(root, closed, byKey).map((r) => r.node.key)).toEqual([null, 'server']);
    expect(flatten(root, closed, findMatches(root, 'nothing'))).toEqual([]);
  });
});
