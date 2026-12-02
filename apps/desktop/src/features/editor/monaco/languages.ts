// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Highlighting for file types Monaco has no grammar for but that are common on servers and in
 * projects: TOML, Makefiles, diffs and patches, log files, `.env` files, nginx configuration and
 * ignore files.
 */
import type { languages } from 'monaco-editor';

import type { MonacoApi } from './loader';

type Grammar = languages.IMonarchLanguage;

const toml: Grammar = {
  defaultToken: '',
  tokenizer: {
    root: [
      [/^\s*\[\[?[^\]]*\]\]?/, 'type'],
      [/#.*$/, 'comment'],
      [/[\w.-]+(?=\s*=)/, 'key'],
      [/"""/, 'string', '@mlstring'],
      [/'''/, 'string', '@mlliteral'],
      [/"([^"\\]|\\.)*"/, 'string'],
      [/'[^']*'/, 'string'],
      [/\b(true|false)\b/, 'keyword'],
      [/\d{4}-\d{2}-\d{2}([Tt ][\d:.]+)?([Zz]|[+-]\d{2}:\d{2})?/, 'number'],
      [
        /[+-]?(0x[\da-fA-F_]+|0o[0-7_]+|0b[01_]+|[\d_]+(\.[\d_]+)?([eE][+-]?\d+)?|inf|nan)/,
        'number',
      ],
      [/[{}[\],=]/, 'delimiter'],
    ],
    mlstring: [
      [/"""/, 'string', '@pop'],
      [/./, 'string'],
    ],
    mlliteral: [
      [/'''/, 'string', '@pop'],
      [/./, 'string'],
    ],
  },
};

const makefile: Grammar = {
  defaultToken: '',
  tokenizer: {
    root: [
      [/#.*$/, 'comment'],
      [/^\t/, '', '@recipe'],
      [
        /^(\s*)(ifeq|ifneq|ifdef|ifndef|else|endif|include|-include|define|endef|export|override)\b/,
        ['', 'keyword'],
      ],
      [/^[\w./%$(){}-]+(?=\s*::?=?)/, 'type'],
      [/^[\w.-]+(?=\s*(\?|\+|:|!)?=)/, 'variable'],
      [/\$[({][^)}]*[)}]|\$[@<^+?*%]/, 'variable'],
      [/"([^"\\]|\\.)*"|'[^']*'/, 'string'],
      [/[:=]/, 'delimiter'],
    ],
    recipe: [
      [/$/, '', '@pop'],
      [/\$[({][^)}]*[)}]|\$[@<^+?*%]/, 'variable'],
      [/#.*$/, 'comment'],
      [/"([^"\\]|\\.)*"|'[^']*'/, 'string'],
      [/./, ''],
    ],
  },
};

const diff: Grammar = {
  defaultToken: '',
  tokenizer: {
    root: [
      [/^(diff|index|similarity|rename|new file|deleted file|old mode|new mode)\b.*$/, 'keyword'],
      [/^(---|\+\+\+).*$/, 'type'],
      [/^@@.*@@.*$/, 'tag'],
      [/^\+.*$/, 'string'],
      [/^-.*$/, 'invalid'],
      [/^\\.*$/, 'comment'],
    ],
  },
};

const log: Grammar = {
  defaultToken: '',
  ignoreCase: true,
  tokenizer: {
    root: [
      [/\b(error|err|fatal|crit|critical|emerg|alert|panic|fail(ed|ure)?|exception)\b/, 'invalid'],
      [/\b(warn|warning)\b/, 'tag'],
      [/\b(info|notice)\b/, 'keyword'],
      [/\b(debug|trace|verbose)\b/, 'comment'],
      [/\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(:\d{2}([.,]\d+)?)?(Z|[+-]\d{2}:?\d{2})?/, 'number'],
      [/\b\d{2}:\d{2}:\d{2}([.,]\d+)?\b/, 'number'],
      [/\b(\d{1,3}\.){3}\d{1,3}(:\d+)?\b/, 'type'],
      [/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/, 'type'],
      [/https?:\/\/\S+/, 'string'],
      [/"([^"\\]|\\.)*"/, 'string'],
    ],
  },
};

const dotenv: Grammar = {
  defaultToken: '',
  tokenizer: {
    root: [
      [/#.*$/, 'comment'],
      [/^(\s*)(export)(\s+)/, ['', 'keyword', '']],
      [/[A-Za-z_][\w.]*(?==)/, 'key'],
      [/"([^"\\]|\\.)*"|'[^']*'/, 'string'],
      [/\$\{?\w+\}?/, 'variable'],
      [/=/, 'delimiter'],
    ],
  },
};

const nginx: Grammar = {
  defaultToken: '',
  tokenizer: {
    root: [
      [/#.*$/, 'comment'],
      [
        /\b(server|location|upstream|http|events|stream|map|if|include|return|rewrite|listen|server_name|root|index|proxy_pass|try_files|error_page|ssl_certificate|ssl_certificate_key|add_header|set|alias|deny|allow)\b/,
        'keyword',
      ],
      [/\$\w+/, 'variable'],
      [/"([^"\\]|\\.)*"|'[^']*'/, 'string'],
      [/\b\d+[kKmMgGsSdhy]?\b/, 'number'],
      [/[{};]/, 'delimiter'],
    ],
  },
};

const ignore: Grammar = {
  defaultToken: '',
  tokenizer: {
    root: [
      [/#.*$/, 'comment'],
      [/^!.*$/, 'string'],
      [/[*?[\]]/, 'keyword'],
    ],
  },
};

const EXTRA: [id: string, grammar: Grammar, comment: string | null][] = [
  ['toml', toml, '#'],
  ['makefile', makefile, '#'],
  ['diff', diff, null],
  ['log', log, null],
  ['dotenv', dotenv, '#'],
  ['nginx', nginx, '#'],
  ['ignore', ignore, '#'],
];

let registered = false;

/** Registers the extra languages (once). */
export function registerExtraLanguages(monaco: MonacoApi): void {
  if (registered) return;
  registered = true;
  const known = new Set(monaco.languages.getLanguages().map((l) => l.id));
  for (const [id, grammar, comment] of EXTRA) {
    if (known.has(id)) continue;
    monaco.languages.register({ id });
    monaco.languages.setMonarchTokensProvider(id, grammar);
    monaco.languages.setLanguageConfiguration(id, {
      ...(comment ? { comments: { lineComment: comment } } : {}),
      brackets: [
        ['{', '}'],
        ['[', ']'],
        ['(', ')'],
      ],
      autoClosingPairs: [
        { open: '{', close: '}' },
        { open: '[', close: ']' },
        { open: '(', close: ')' },
        { open: '"', close: '"' },
        { open: "'", close: "'" },
      ],
    });
  }
}
