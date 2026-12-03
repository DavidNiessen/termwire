// SPDX-License-Identifier: GPL-3.0-or-later
/** Appearance → Colors: every colour of the theme, a palette from one colour, and surfaces. */
import { Sparkles } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { Button } from '@/components/ui/button';
import { Segmented, Switch } from '@/components/ui/controls';
import { Card, Row } from '@/components/ui/misc';

import { themeFrom, useThemeEditor } from '../edit';
import type { SurfaceStyle, ThemeColors } from '../model';
import { useAppearance } from '../store';
import { ColorInput, ColorRow, SliderRow, Subhead, percent } from './controls';

type Key = Exclude<keyof ThemeColors, 'glow'>;

export function ColorsTab() {
  const { t } = useTranslation();
  const { theme, change } = useThemeEditor();
  const dim = useAppearance((s) => s.prefs.dimInactivePanes);
  const setPrefs = useAppearance((s) => s.setPrefs);
  const [seed, setSeed] = useState(theme.colors.accent);
  const c = theme.colors;
  const set = (key: Key) => (hex: string) =>
    change((th) => ({ ...th, colors: { ...th.colors, [key]: hex } }));
  const row = (key: Key, against?: string, min?: number, description?: string) => (
    <ColorRow
      key={key}
      label={t(`appearance.color.${key}`)}
      description={description}
      value={c[key]}
      onChange={set(key)}
      against={against}
      {...(min ? { min } : {})}
    />
  );
  const surfaces = theme.surfaces;
  const setSurfaces = (patch: Partial<typeof surfaces>) =>
    change((th) => ({ ...th, surfaces: { ...th.surfaces, ...patch } }));
  return (
    <>
      <Card title={t('appearance.fromOne')}>
        <Row label={t('appearance.fromOneLabel')} description={t('appearance.fromOneHint')}>
          <span className="flex items-center gap-2">
            <ColorInput label={t('appearance.fromOneLabel')} value={seed} onChange={setSeed} />
            <Button size="sm" onClick={() => change((th) => themeFrom(seed, th))}>
              <Sparkles />
              {t('appearance.generate')}
            </Button>
          </span>
        </Row>
      </Card>
      <Card title={t('appearance.colors')}>
        <Subhead>{t('appearance.base')}</Subhead>
        {row('bg')}
        {row('panel')}
        {row('text', c.bg, 7)}
        {row('textMuted', c.bg, 4.5)}
        {row('textSubtle', c.bg, 3.5)}
        <Subhead>{t('appearance.accent')}</Subhead>
        {row('accent')}
        {row('accentHover')}
        {row('accentFg', c.accent, 4.5)}
        {row('accentText', c.bg, 4.5, t('appearance.color.accentTextHint'))}
        {row('primary')}
        {row('primaryHover')}
        {row('primaryFg', c.primary, 4.5)}
        <Subhead>{t('appearance.status')}</Subhead>
        {row('success', c.bg, 3)}
        {row('warning', c.bg, 3)}
        {row('danger', c.bg, 3)}
        {row('info', c.bg, 3)}
        <Subhead>{t('appearance.glow')}</Subhead>
        {([0, 1] as const).map((i) => (
          <ColorRow
            key={i}
            label={t('appearance.glowColor', { n: i + 1 })}
            value={c.glow[i]}
            onChange={(hex) =>
              change((th) => {
                const glow: [string, string] = [...th.colors.glow];
                glow[i] = hex;
                return { ...th, colors: { ...th.colors, glow } };
              })
            }
          />
        ))}
      </Card>
      <Card title={t('appearance.surfaces')}>
        <Row label={t('appearance.surfaceStyle')} description={t('appearance.surfaceStyleHint')}>
          <Segmented<SurfaceStyle>
            ariaLabel={t('appearance.surfaceStyle')}
            value={surfaces.style}
            onChange={(style) => setSurfaces({ style })}
            options={[
              { value: 'glass', label: t('appearance.glass') },
              { value: 'solid', label: t('appearance.solid') },
            ]}
          />
        </Row>
        {surfaces.style === 'glass' ? (
          <>
            <SliderRow
              label={t('appearance.translucency')}
              value={surfaces.translucency}
              min={0}
              max={1}
              format={percent}
              onChange={(translucency) => setSurfaces({ translucency })}
            />
            <SliderRow
              label={t('appearance.blur')}
              value={surfaces.blur}
              min={0}
              max={60}
              step={1}
              format={(v) => `${String(v)}px`}
              onChange={(blur) => setSurfaces({ blur })}
            />
          </>
        ) : null}
        <SliderRow
          label={t('appearance.borders')}
          value={surfaces.borders}
          min={0}
          max={3}
          step={0.1}
          format={(v) => `${v.toFixed(1)}×`}
          onChange={(borders) => setSurfaces({ borders })}
        />
        <Row label={t('appearance.shadows')}>
          <Switch
            label={t('appearance.shadows')}
            checked={surfaces.shadows}
            onCheckedChange={(shadows) => setSurfaces({ shadows })}
          />
        </Row>
        <Row
          label={t('settings.dimInactivePanes')}
          description={t('settings.dimInactivePanesHint')}
        >
          <Switch
            label={t('settings.dimInactivePanes')}
            checked={dim}
            onCheckedChange={(dimInactivePanes) => setPrefs({ dimInactivePanes })}
          />
        </Row>
      </Card>
    </>
  );
}
