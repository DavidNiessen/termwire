// SPDX-License-Identifier: GPL-3.0-or-later
/** Display names of editor languages. */
import { monacoIfLoaded } from './monaco/loader';

const NAMES: Record<string, string> = {
  plaintext: 'Plain Text',
  typescript: 'TypeScript',
  javascript: 'JavaScript',
  json: 'JSON',
  html: 'HTML',
  css: 'CSS',
  scss: 'SCSS',
  less: 'Less',
  markdown: 'Markdown',
  mdx: 'MDX',
  python: 'Python',
  rust: 'Rust',
  go: 'Go',
  java: 'Java',
  kotlin: 'Kotlin',
  c: 'C',
  cpp: 'C++',
  csharp: 'C#',
  fsharp: 'F#',
  php: 'PHP',
  ruby: 'Ruby',
  shell: 'Shell',
  powershell: 'PowerShell',
  bat: 'Batch',
  sql: 'SQL',
  yaml: 'YAML',
  toml: 'TOML',
  ini: 'INI',
  xml: 'XML',
  dockerfile: 'Dockerfile',
  makefile: 'Makefile',
  diff: 'Diff',
  log: 'Log',
  dotenv: '.env',
  nginx: 'nginx',
  ignore: 'Ignore',
  hcl: 'HCL',
  graphql: 'GraphQL',
  'objective-c': 'Objective-C',
};

/** The display name of language `id`. */
export function languageName(id: string): string {
  const known = NAMES[id];
  if (known) return known;
  const alias = monacoIfLoaded()
    ?.languages.getLanguages()
    .find((l) => l.id === id)?.aliases?.[0];
  return alias ?? id;
}
