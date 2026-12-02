// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, it } from 'vitest';

import { transformData } from './data';
import { DataParseError } from './dataTree';
import { parseYaml, sortYamlKeys } from './yamlTree';

const text = `# service
server:
  port: 8080
  host: db-primary
features:
  - metrics
  - audit-log
empty:
anchor: &name hi
ref: *name
`;

describe('parseYaml', () => {
  it('builds the tree with kinds and places', () => {
    const root = parseYaml(text);
    expect(root.kind).toBe('object');
    expect(root.children?.map((c) => c.key)).toEqual([
      'server',
      'features',
      'empty',
      'anchor',
      'ref',
    ]);
    const server = root.children?.[0];
    const port = server?.children?.[0];
    expect(port).toMatchObject({ kind: 'number', key: 'port', value: '8080' });
    expect(text.slice(port?.start, port?.end)).toBe('8080');
    expect(text.slice(port?.keyStart, (port?.keyStart ?? 0) + 4)).toBe('port');
    expect(root.children?.[1]?.children?.map((c) => c.value)).toEqual(['metrics', 'audit-log']);
    expect(root.children?.[2]?.kind).toBe('null');
    expect(root.children?.[4]).toMatchObject({ kind: 'alias', value: 'name' });
  });

  it('lists several documents', () => {
    const root = parseYaml('a: 1\n---\nb: true\n');
    expect(root.kind).toBe('array');
    expect(root.children?.[1]?.children?.[0]).toMatchObject({ kind: 'boolean', value: true });
  });

  it('reports errors with line and column', () => {
    try {
      parseYaml('a: 1\nb: [1, 2\nc: d');
      expect.unreachable();
    } catch (e) {
      expect(e).toBeInstanceOf(DataParseError);
      expect((e as DataParseError).line).toBeGreaterThanOrEqual(2);
    }
  });
});

describe('sortYamlKeys', () => {
  it('sorts every mapping and keeps comments', () => {
    // The file's own comment stays on top; an entry's comments move with it.
    const out = sortYamlKeys('# file\n\n# about z\nz: 1 # last\na:\n  y: 2\n  b: 3\n');
    expect(out).toBe('# file\n\na:\n  b: 3\n  y: 2\n# about z\nz: 1 # last\n');
  });

  it('is the YAML "Sort keys" command', async () => {
    expect(await transformData('b: 1\na: 2\n', 'yaml', 'sortKeys', '  ')).toBe('a: 2\nb: 1\n');
  });
});
