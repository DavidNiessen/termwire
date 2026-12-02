// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * A data document's text as a tree, by its flavour (JSON, JSON5, JSON Lines, YAML), and the
 * rewrites of "Format JSON", "Minify JSON" and "Sort keys". The YAML library is loaded with the
 * first YAML document.
 */
import type { DataFlavour } from '../fileTypes';
import { parseJson, parseJsonLines, writeJson, writeJsonLines, type DataNode } from './dataTree';

export type DataCommand = 'format' | 'minify' | 'sortKeys';

/** Parses `text` as `flavour` (throws `DataParseError`). */
export async function parseData(text: string, flavour: DataFlavour): Promise<DataNode> {
  if (flavour === 'yaml') {
    const { parseYaml } = await import('./yamlTree');
    return parseYaml(text);
  }
  if (flavour === 'jsonl') return parseJsonLines(text);
  return parseJson(text, flavour === 'json5');
}

/** The commands that apply to a flavour. */
export function dataCommandsFor(flavour: DataFlavour): DataCommand[] {
  if (flavour === 'yaml') return ['sortKeys'];
  if (flavour === 'jsonl') return ['minify', 'sortKeys'];
  return ['format', 'minify', 'sortKeys'];
}

/** `text` rewritten by `command` (`indent`: one level of formatted JSON). */
export async function transformData(
  text: string,
  flavour: DataFlavour,
  command: DataCommand,
  indent: string,
): Promise<string> {
  if (flavour === 'yaml') {
    const { sortYamlKeys } = await import('./yamlTree');
    return sortYamlKeys(text);
  }
  const trailing = text.endsWith('\n');
  const root = await parseData(text, flavour);
  const sortKeys = command === 'sortKeys';
  if (flavour === 'jsonl') return writeJsonLines(root, sortKeys, trailing);
  const out = writeJson(root, { indent: command === 'minify' ? '' : indent, sortKeys });
  return trailing ? `${out}\n` : out;
}
