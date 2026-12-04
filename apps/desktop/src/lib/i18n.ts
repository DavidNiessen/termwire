// SPDX-License-Identifier: GPL-3.0-or-later
import i18n, { type BackendModule, type ResourceKey } from 'i18next';
import { initReactI18next } from 'react-i18next';

import en from '../locales/en.json';

export const LANGUAGES = ['en', 'de'] as const;

/**
 * The translations other than English, each loaded the first time its language is used.
 * English is the fallback for every missing string, so it is part of the main bundle.
 */
const LAZY: Record<string, () => Promise<{ default: ResourceKey }>> = {
  de: () => import('../locales/de.json'),
};

/** Loads a lazily loaded translation when i18next asks for it (start, language change). */
const lazyLocales: BackendModule = {
  type: 'backend',
  init: () => undefined,
  read(language, _namespace, callback) {
    const load = LAZY[language];
    if (!load) {
      callback(null, {});
      return;
    }
    load().then(
      (m) => callback(null, m.default),
      (e: unknown) => callback(e instanceof Error ? e : new Error(String(e)), null),
    );
  },
};

function detect(): string {
  try {
    const saved = localStorage.getItem('termwire:lang');
    if (saved && (LANGUAGES as readonly string[]).includes(saved)) return saved;
  } catch {
    // storage may be unavailable
  }
  const nav = navigator.language.slice(0, 2).toLowerCase();
  return (LANGUAGES as readonly string[]).includes(nav) ? nav : 'en';
}

export async function initI18n(): Promise<void> {
  await i18n
    .use(lazyLocales)
    .use(initReactI18next)
    .init({
      resources: { en: { translation: en } },
      // English is bundled; the other languages come from `lazyLocales`.
      partialBundledLanguages: true,
      lng: detect(),
      fallbackLng: 'en',
      interpolation: { escapeValue: false },
      returnNull: false,
    });
  i18n.on('languageChanged', (lng) => {
    document.documentElement.lang = lng;
    try {
      localStorage.setItem('termwire:lang', lng);
    } catch {
      // ignore
    }
  });
  document.documentElement.lang = i18n.language;
}

export default i18n;
