// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, it } from 'vitest';

import {
  dataFlavour,
  detectLanguage,
  extensionOf,
  fileName,
  hasSource,
  isTextual,
  languageFor,
  tableSeparator,
  viewerFor,
} from './fileTypes';

const KNOWN = new Set([
  'shell',
  'python',
  'javascript',
  'yaml',
  'json',
  'plaintext',
  'ini',
  'ruby',
]);

describe('file types', () => {
  it('splits names and extensions', () => {
    expect(fileName('/a/b/c.TXT')).toBe('c.TXT');
    expect(fileName('C:\\x\\y.rs')).toBe('y.rs');
    expect(extensionOf('/a/b/c.TXT')).toBe('txt');
    expect(extensionOf('.bashrc')).toBe('');
    expect(extensionOf('Makefile')).toBe('');
  });

  it('picks a viewer by type', () => {
    expect(viewerFor('photo.JPG')).toBe('image');
    expect(viewerFor('logo.svg')).toBe('image');
    expect(viewerFor('clip.mp4')).toBe('video');
    expect(viewerFor('song.flac')).toBe('audio');
    expect(viewerFor('report.pdf')).toBe('pdf');
    expect(viewerFor('data.csv')).toBe('table');
    expect(viewerFor('notes.md')).toBe('markdown');
    expect(viewerFor('README')).toBe('markdown');
    expect(viewerFor('app.wasm')).toBe('hex');
    expect(viewerFor('src.zip')).toBe('archive');
    expect(viewerFor('lib.JAR')).toBe('archive');
    expect(viewerFor('release.tar.gz')).toBe('archive');
    expect(viewerFor('syslog.2.gz')).toBe('archive');
    expect(viewerFor('backup.tar.zst')).toBe('hex');
    expect(viewerFor('main.rs')).toBe('text');
    expect(viewerFor('unknown')).toBe('text');
  });

  it('knows which viewers have a text source', () => {
    expect(hasSource('logo.svg', 'image')).toBe(true);
    expect(hasSource('photo.png', 'image')).toBe(false);
    expect(hasSource('data.csv', 'table')).toBe(true);
    expect(hasSource('src.zip', 'archive')).toBe(false);
  });

  it('maps names to languages', () => {
    expect(languageFor('a.ts')).toBe('typescript');
    expect(languageFor('Dockerfile')).toBe('dockerfile');
    expect(languageFor('Dockerfile.prod')).toBe('dockerfile');
    expect(languageFor('.bashrc')).toBe('shell');
    expect(languageFor('.env.local')).toBe('dotenv');
    expect(languageFor('Cargo.toml')).toBe('toml');
    expect(languageFor('nginx.conf')).toBe('nginx');
    expect(languageFor('x.unknown')).toBe('plaintext');
  });

  it('detects languages from shebangs and modelines', () => {
    expect(detectLanguage('deploy', '#!/usr/bin/env bash\necho hi', KNOWN)).toBe('shell');
    expect(detectLanguage('tool', '#!/usr/bin/python3\nprint(1)', KNOWN)).toBe('python');
    expect(detectLanguage('x', 'foo\n# vim: set ft=yaml:', KNOWN)).toBe('yaml');
    expect(detectLanguage('x', '# -*- mode: ruby -*-\n', KNOWN)).toBe('ruby');
    expect(detectLanguage('data', '{"a": [1, 2]}', KNOWN)).toBe('json');
    expect(detectLanguage('notes', 'just text', KNOWN)).toBe('plaintext');
    // A known extension wins over content.
    expect(detectLanguage('a.ts', '#!/bin/sh', KNOWN)).toBe('typescript');
  });

  it('guesses table separators', () => {
    expect(tableSeparator('a.tsv', 'a,b')).toBe('\t');
    expect(tableSeparator('a.csv', 'a;b;c')).toBe(';');
    expect(tableSeparator('a.csv', 'a,b,c')).toBe(',');
    expect(tableSeparator('a.csv', 'single')).toBe(',');
  });

  it('shows notebooks in their viewer, with JSON as their source', () => {
    expect(viewerFor('analysis.ipynb')).toBe('notebook');
    expect(languageFor('analysis.ipynb')).toBe('json');
    expect(hasSource('analysis.ipynb', 'notebook')).toBe(true);
    expect(isTextual('notebook')).toBe(true);
    expect(isTextual('hex')).toBe(false);
  });

  it('offers the data tree for JSON and YAML', () => {
    expect(dataFlavour('a.json', 'json')).toBe('json');
    expect(dataFlavour('tsconfig.json', 'json')).toBe('json');
    expect(dataFlavour('a.json5', 'json')).toBe('json5');
    expect(dataFlavour('events.jsonl', 'json')).toBe('jsonl');
    expect(dataFlavour('events.ndjson', 'json')).toBe('jsonl');
    expect(dataFlavour('compose.yml', 'yaml')).toBe('yaml');
    expect(dataFlavour('a.json', 'plaintext')).toBeNull();
    expect(dataFlavour('Cargo.toml', 'toml')).toBeNull();
  });
});
