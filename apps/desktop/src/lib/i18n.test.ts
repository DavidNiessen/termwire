// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, it } from 'vitest';

import de from '../locales/de.json';
import en from '../locales/en.json';
import i18n, { initI18n } from './i18n';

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
