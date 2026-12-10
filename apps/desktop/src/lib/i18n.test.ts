// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, it } from 'vitest';

import de from '../locales/de.json';
import deRaw from '../locales/de.json?raw';
import en from '../locales/en.json';
import enRaw from '../locales/en.json?raw';
import i18n, { initI18n } from './i18n';

/**
 * The keys that occur more than once in one object of the JSON text `raw`, by their path.
 * (`JSON.parse` keeps the last silently, which can turn a label into an object.)
 */
function duplicateKeys(raw: string): string[] {
  const out: string[] = [];
  // One entry per open object (its keys so far and its path) or array (null).
  const stack: ({ keys: Set<string>; path: string } | null)[] = [];
  let lastKey = '';
  for (let i = 0; i < raw.length; i++) {
    const c = raw[i];
    if (c === '"') {
      let j = i + 1;
      while (raw[j] !== '"') j += raw[j] === '\\' ? 2 : 1;
      const str = JSON.parse(raw.slice(i, j + 1)) as string;
      i = j;
      const top = stack[stack.length - 1];
      if (top && /^\s*:/.test(raw.slice(j + 1))) {
        const path = top.path ? `${top.path}.${str}` : str;
        if (top.keys.has(str)) out.push(path);
        top.keys.add(str);
        lastKey = path;
      }
    } else if (c === '{') {
      const parent = stack[stack.length - 1];
      stack.push({ keys: new Set(), path: parent ? lastKey : '' });
    } else if (c === '[') {
      stack.push(null);
    } else if (c === '}' || c === ']') {
      stack.pop();
    }
  }
  return out;
}

/** What `key` names in `bundle`: a string, a plural (`key_one`, `key_other`) or something else. */
function lookup(bundle: unknown, key: string): 'string' | 'plural' | 'other' {
  const parts = key.split('.');
  const leaf = parts.pop() ?? '';
  let node: unknown = bundle;
  for (const p of parts) {
    if (typeof node !== 'object' || node === null) return 'other';
    node = (node as Record<string, unknown>)[p];
  }
  if (typeof node !== 'object' || node === null) return 'other';
  const obj = node as Record<string, unknown>;
  if (typeof obj[leaf] === 'string') return 'string';
  if (typeof obj[`${leaf}_one`] === 'string' || typeof obj[`${leaf}_other`] === 'string') {
    return 'plural';
  }
  return 'other';
}

describe('translations', () => {
  it('loads German when it is chosen and falls back to English', async () => {
    localStorage.setItem('termwire:lang', 'en');
    await initI18n();
    expect(i18n.language).toBe('en');
    expect(i18n.hasResourceBundle('de', 'translation')).toBe(false);
    expect(i18n.t('common.cancel')).toBe(en.common.cancel);
    await i18n.changeLanguage('de');
    expect(i18n.t('common.cancel')).toBe(de.common.cancel);
    expect(document.documentElement.lang).toBe('de');
    expect(localStorage.getItem('termwire:lang')).toBe('de');
  });
});

describe('the translation files', () => {
  it('have no key twice in one object', () => {
    expect(duplicateKeys(enRaw)).toEqual([]);
    expect(duplicateKeys(deRaw)).toEqual([]);
  });

  it('finds keys that occur twice', () => {
    expect(duplicateKeys('{"a": {"b": "x", "c": ["{", "}"], "b": {"d": "y"}}, "e": "z"}')).toEqual([
      'a.b',
    ]);
  });

  it('have a text in every language for every key the app names as it is', () => {
    const sources = import.meta.glob<string>(['../**/*.{ts,tsx}', '!../**/*.test.{ts,tsx}'], {
      query: '?raw',
      import: 'default',
      eager: true,
    });
    const missing: string[] = [];
    for (const [file, text] of Object.entries(sources)) {
      for (const m of text.matchAll(/\bt\(\s*['"]([A-Za-z0-9_]+(?:\.[A-Za-z0-9_]+)+)['"]/g)) {
        const key = m[1] ?? '';
        for (const [lang, bundle] of [
          ['en', en],
          ['de', de],
        ] as const) {
          if (lookup(bundle, key) === 'other') missing.push(`${lang}: ${key} (${file})`);
        }
      }
    }
    expect(missing).toEqual([]);
  });
});
