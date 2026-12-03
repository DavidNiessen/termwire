// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Appearance → Terminal: the colour scheme (the theme's own, edited here, or a built-in one),
 * what is behind the text, and the terminal's font and cursor. The colour scheme and font are
 * terminal settings that hosts and profiles can override; the rest belongs to the theme.
 */
import { Palette, RotateCcw } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { Button } from '@/components/ui/button';
import { Segmented, Switch } from '@/components/ui/controls';
import { NumberInput } from '@/components/ui/input';
import { Card, Row } from '@/components/ui/misc';
import { cn } from '@/lib/cn';
import { useSettings } from '@/lib/queries';
import { DEFAULT_TERMINAL_SETTINGS, type TerminalSettings } from '@/features/terminal/settings';
import {
  TERMINAL_THEMES,
  findTheme,
  paletteOf,
  themeColors,
  themePreviewBackground,
} from '@/features/terminal/themes';

import { useThemeEditor } from '../edit';
import type { TerminalBackdrop, TerminalPalette, ThemeDef } from '../model';
import { ColorInput, ColorRow, FontPicker, SliderRow, Subhead, percent } from './controls';

const ANSI = ['black', 'red', 'green', 'yellow', 'blue', 'magenta', 'cyan', 'white'] as const;

function Swatches({ colors }: { colors: ReturnType<typeof themeColors> }) {
  return (
    <>
      <div className="flex gap-1">
        <span className="h-1.5 w-6 rounded-full" style={{ background: colors.green }} />
        <span className="h-1.5 w-10 rounded-full" style={{ background: colors.foreground }} />
      </div>
      <div className="flex gap-1">
        <span className="h-1.5 w-4 rounded-full" style={{ background: colors.blue }} />
        <span className="h-1.5 w-8 rounded-full" style={{ background: colors.yellow }} />
        <span className="h-1.5 w-3 rounded-full" style={{ background: colors.red }} />
      </div>
      <div className="flex gap-1">
        <span className="h-1.5 w-12 rounded-full" style={{ background: colors.magenta }} />
      </div>
    </>
  );
}

function PaletteCard({
  name,
  colors,
  background,
  active,
  onClick,
}: {
  name: string;
  colors: ReturnType<typeof themeColors>;
  background: string;
  active: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      className={cn(
        'flex flex-col gap-1.5 rounded-xl p-1.5 text-left ring-2 ring-transparent ring-inset',
        active && 'ring-accent',
      )}
    >
      <div
        className="border-border flex h-14 flex-col justify-center gap-1 rounded-lg border px-2.5"
        style={{ background }}
      >
        <Swatches colors={colors} />
      </div>
      <span className="truncate px-0.5 text-[12px]">{name}</span>
    </button>
  );
}

function PaletteEditor({
  palette,
  onChange,
}: {
  palette: TerminalPalette;
  onChange: (p: TerminalPalette) => void;
}) {
  const { t } = useTranslation();
  const set = (patch: Partial<TerminalPalette>) => onChange({ ...palette, ...patch });
  const row = (key: 'ansi' | 'bright') => (
    <div className="grid grid-cols-4 gap-2 sm:grid-cols-8">
      {ANSI.map((name, i) => (
        <label key={name} className="flex flex-col items-start gap-1">
          <span className="text-subtle text-[10.5px] font-bold">
            {t(`appearance.ansi.${name}`)}
          </span>
          <ColorInput
            className="[&_input[type=text]]:hidden"
            label={`${t(key === 'ansi' ? 'appearance.normal' : 'appearance.bright')} ${t(`appearance.ansi.${name}`)}`}
            value={palette[key][i] ?? '#000000'}
            onChange={(hex) => set({ [key]: palette[key].map((c, j) => (j === i ? hex : c)) })}
          />
        </label>
      ))}
    </div>
  );
  return (
    <>
      <Subhead>{t('appearance.paletteBasics')}</Subhead>
      <ColorRow
        label={t('appearance.termBackground')}
        description={t('appearance.termBackgroundHint')}
        value={palette.background}
        onChange={(background) => set({ background })}
      />
      <ColorRow
        label={t('appearance.termForeground')}
        value={palette.foreground}
        onChange={(foreground) => set({ foreground })}
      />
      <ColorRow
        label={t('appearance.termSelection')}
        value={palette.selection}
        onChange={(selection) => set({ selection })}
      />
      <Subhead>{t('appearance.normal')}</Subhead>
      {row('ansi')}
      <Subhead>{t('appearance.bright')}</Subhead>
      {row('bright')}
    </>
  );
}

/** The theme's own palette as one to edit. */
function ownPalette(theme: ThemeDef): TerminalPalette {
  return typeof theme.terminal.palette === 'string'
    ? paletteOf(themeColors(null, theme))
    : theme.terminal.palette;
}

export function TerminalTab() {
  const { t } = useTranslation();
  const { theme, original, change } = useThemeEditor();
  const { settings, update } = useSettings<TerminalSettings>('terminal', DEFAULT_TERMINAL_SETTINGS);
  const term = theme.terminal;
  const setTerm = (patch: Partial<ThemeDef['terminal']>) =>
    change((th) => ({ ...th, terminal: { ...th.terminal, ...patch } }));
  const custom = typeof term.palette !== 'string';
  return (
    <>
      <Card title={t('appearance.termColors')} id="appearance-terminal-colors">
        <div className="grid grid-cols-2 gap-1 sm:grid-cols-3 xl:grid-cols-4">
          <PaletteCard
            name={t('appearance.themePalette')}
            colors={themeColors(null, theme)}
            background={`color-mix(in oklab, ${theme.colors.bg} 82%, black)`}
            active={settings.theme === null}
            onClick={() => update({ theme: null })}
          />
          {TERMINAL_THEMES.map((th) => (
            <PaletteCard
              key={th.id}
              name={th.name}
              colors={findTheme(th.id, 'dark').colors}
              background={themePreviewBackground(th)}
              active={settings.theme === th.id}
              onClick={() => update({ theme: th.id })}
            />
          ))}
        </div>
        <p className="text-muted mt-2 text-xs">{t('appearance.termColorsHint')}</p>
        {settings.theme === null ? (
          <>
            <Row
              label={t('appearance.customPalette')}
              description={t('appearance.customPaletteHint')}
            >
              {custom ? (
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() =>
                    setTerm({
                      palette:
                        typeof original?.terminal.palette === 'string'
                          ? original.terminal.palette
                          : 'pulse',
                    })
                  }
                >
                  <RotateCcw />
                  {t('appearance.resetPalette')}
                </Button>
              ) : (
                <Button size="sm" onClick={() => setTerm({ palette: ownPalette(theme) })}>
                  <Palette />
                  {t('appearance.editPalette')}
                </Button>
              )}
            </Row>
            {custom ? (
              <PaletteEditor
                palette={ownPalette(theme)}
                onChange={(palette) => setTerm({ palette })}
              />
            ) : null}
          </>
        ) : null}
      </Card>
      <Card title={t('appearance.termSurface')}>
        <Row label={t('appearance.termBackdrop')} description={t('appearance.termBackdropHint')}>
          <Segmented<TerminalBackdrop>
            ariaLabel={t('appearance.termBackdrop')}
            value={term.backdrop}
            onChange={(backdrop) => setTerm({ backdrop })}
            options={[
              { value: 'transparent', label: t('appearance.transparent') },
              { value: 'tinted', label: t('appearance.tinted') },
              { value: 'solid', label: t('appearance.solid') },
            ]}
          />
        </Row>
        {term.backdrop === 'tinted' ? (
          <SliderRow
            label={t('appearance.opacity')}
            value={term.opacity}
            min={0}
            max={1}
            format={percent}
            onChange={(opacity) => setTerm({ opacity })}
          />
        ) : null}
        <Row label={t('appearance.cursorColor')} description={t('appearance.cursorColorHint')}>
          <span className="flex items-center gap-2">
            {term.cursor ? (
              <Button size="sm" variant="ghost" onClick={() => setTerm({ cursor: null })}>
                {t('appearance.paletteCursor')}
              </Button>
            ) : null}
            <ColorInput
              label={t('appearance.cursorColor')}
              value={term.cursor ?? themeColors(null, theme).cursor ?? theme.colors.accent}
              onChange={(cursor) => setTerm({ cursor })}
            />
          </span>
        </Row>
        <SliderRow
          label={t('appearance.minimumContrast')}
          description={t('appearance.minimumContrastHint')}
          value={term.minimumContrast}
          min={1}
          max={7}
          step={0.5}
          format={(v) => `${v.toFixed(1)}:1`}
          onChange={(minimumContrast) => setTerm({ minimumContrast })}
        />
      </Card>
      <Card title={t('settings.font')} id="appearance-terminal-font">
        <Row label={t('settings.fontFamily')}>
          <FontPicker
            kind="mono"
            label={t('settings.fontFamily')}
            inherit={t('appearance.themeFont')}
            value={settings.fontFamily}
            onChange={(fontFamily) => update({ fontFamily })}
          />
        </Row>
        <Row label={t('hosts.fontSize')}>
          <NumberInput
            aria-label={t('hosts.fontSize')}
            className="w-24"
            min={8}
            max={32}
            value={settings.fontSize}
            onValue={(fontSize) => update({ fontSize })}
          />
        </Row>
        <SliderRow
          label={t('appearance.lineHeight')}
          value={settings.lineHeight}
          min={1}
          max={2}
          step={0.05}
          format={(v) => v.toFixed(2)}
          onChange={(lineHeight) => update({ lineHeight })}
        />
        <SliderRow
          label={t('appearance.letterSpacing')}
          value={settings.letterSpacing}
          min={-1}
          max={4}
          step={0.5}
          format={(v) => `${v.toFixed(1)}px`}
          onChange={(letterSpacing) => update({ letterSpacing })}
        />
        <Row label={t('settings.cursor')}>
          <Segmented
            ariaLabel={t('settings.cursor')}
            value={settings.cursorStyle}
            onChange={(v) => update({ cursorStyle: v })}
            options={[
              { value: 'bar', label: '▏' },
              { value: 'block', label: '█' },
              { value: 'underline', label: '▁' },
            ]}
          />
        </Row>
        <Row label={t('settings.cursorBlink')}>
          <Switch
            label={t('settings.cursorBlink')}
            checked={settings.cursorBlink}
            onCheckedChange={(cursorBlink) => update({ cursorBlink })}
          />
        </Row>
        <Row label={t('settings.brightBold')}>
          <Switch
            label={t('settings.brightBold')}
            checked={settings.brightBold}
            onCheckedChange={(brightBold) => update({ brightBold })}
          />
        </Row>
      </Card>
    </>
  );
}
