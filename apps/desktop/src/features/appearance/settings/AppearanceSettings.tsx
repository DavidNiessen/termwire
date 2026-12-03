// SPDX-License-Identifier: GPL-3.0-or-later
/** Settings → Appearance. */
import { useTranslation } from 'react-i18next';

import { Segmented, Select, Switch } from '@/components/ui/controls';
import { Card, Row } from '@/components/ui/misc';
import { allThemes } from '@/features/appearance/resolve';
import { useAppearance, type ThemeMode } from '@/features/appearance/store';

export function AppearanceSettings() {
  const { t } = useTranslation();
  const prefs = useAppearance((s) => s.prefs);
  const setPrefs = useAppearance((s) => s.setPrefs);
  const library = useAppearance((s) => s.library);
  const themes = allThemes(library);
  const slot = (scheme: 'dark' | 'light') => (
    <Select
      aria-label={t(scheme === 'dark' ? 'settings.dark' : 'settings.light')}
      className="w-56"
      value={scheme === 'dark' ? prefs.themeDark : prefs.themeLight}
      onChange={(e) =>
        setPrefs(scheme === 'dark' ? { themeDark: e.target.value } : { themeLight: e.target.value })
      }
    >
      {themes
        .filter((th) => th.scheme === scheme)
        .map((th) => (
          <option key={th.id} value={th.id}>
            {th.name}
          </option>
        ))}
    </Select>
  );
  return (
    <Card title={t('settings.appearance')}>
      <Row label={t('settings.appTheme')}>
        <Segmented<ThemeMode>
          ariaLabel={t('settings.appTheme')}
          value={prefs.mode}
          onChange={(mode) => setPrefs({ mode })}
          options={[
            { value: 'system', label: t('settings.system') },
            { value: 'dark', label: t('settings.dark') },
            { value: 'light', label: t('settings.light') },
          ]}
        />
      </Row>
      <Row label={t('settings.dark')}>{slot('dark')}</Row>
      <Row label={t('settings.light')}>{slot('light')}</Row>
      <Row
        label={t('settings.animatedBackground')}
        description={t('settings.animatedBackgroundHint')}
      >
        <Switch
          checked={prefs.animate}
          onCheckedChange={(animate) => setPrefs({ animate })}
          label={t('settings.animatedBackground')}
        />
      </Row>
      <Row label={t('settings.dimInactivePanes')} description={t('settings.dimInactivePanesHint')}>
        <Switch
          checked={prefs.dimInactivePanes}
          onCheckedChange={(dimInactivePanes) => setPrefs({ dimInactivePanes })}
          label={t('settings.dimInactivePanes')}
        />
      </Row>
    </Card>
  );
}
