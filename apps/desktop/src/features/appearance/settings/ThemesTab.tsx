// SPDX-License-Identifier: GPL-3.0-or-later
/** Appearance → Themes: light/dark mode, the theme of each, and the gallery of themes. */
import { Copy, Ellipsis, Pencil, Plus, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';

import { Button } from '@/components/ui/button';
import { Badge, Segmented, Select } from '@/components/ui/controls';
import { Card, Row } from '@/components/ui/misc';
import { DropdownMenu, type MenuItemDef } from '@/components/ui/overlay';
import { cn } from '@/lib/cn';
import i18n from '@/lib/i18n';

import { isBuiltin } from '../builtins';
import { blankTheme, copyTheme } from '../edit';
import { isAnimated, isFlat, type ThemeDef } from '../model';
import { allThemes, schemeOf, useScheme } from '../resolve';
import { useAppearance, type ThemeMode } from '../store';
import { ImportButtons } from './Exchange';
import { MiniWindow } from './MiniWindow';
import { useAppearanceTab } from './tab';

type Filter = 'all' | 'dark' | 'light' | 'animated' | 'flat' | 'custom';

const FILTERS: Record<Filter, (t: ThemeDef) => boolean> = {
  all: () => true,
  dark: (t) => t.scheme === 'dark',
  light: (t) => t.scheme === 'light',
  animated: (t) =>
    isAnimated(t) && !(t.background.kind === 'animated' && t.background.effect === 'glow'),
  flat: isFlat,
  custom: (t) => !isBuiltin(t.id),
};

/**
 * Makes `theme` the theme of its scheme (and its partner the other's), and shows it: if its
 * scheme is not the one showing (a light theme in dark mode, or with the system dark), switches
 * to the theme's mode, with a toast that can undo it.
 */
export function applyTheme(theme: ThemeDef): void {
  const { prefs, library, setPrefs } = useAppearance.getState();
  const pair = theme.pair ? allThemes(library).find((t) => t.id === theme.pair) : undefined;
  const slots =
    theme.scheme === 'dark'
      ? { themeDark: theme.id, ...(pair?.scheme === 'light' ? { themeLight: pair.id } : {}) }
      : { themeLight: theme.id, ...(pair?.scheme === 'dark' ? { themeDark: pair.id } : {}) };
  const hidden = schemeOf(prefs.mode) !== theme.scheme;
  setPrefs({ ...slots, ...(hidden ? { mode: theme.scheme } : {}) });
  if (hidden) {
    const before = { mode: prefs.mode, themeDark: prefs.themeDark, themeLight: prefs.themeLight };
    toast(i18n.t(theme.scheme === 'dark' ? 'appearance.nowDark' : 'appearance.nowLight'), {
      action: {
        label: i18n.t('appearance.undo'),
        onClick: () => useAppearance.getState().setPrefs(before),
      },
    });
  }
}

function ThemeCard({
  theme,
  active,
  actions,
}: {
  theme: ThemeDef;
  active: boolean;
  actions: MenuItemDef[];
}) {
  const { t } = useTranslation();
  return (
    <div
      data-theme-card={theme.id}
      className={cn(
        'group relative flex flex-col gap-1.5 rounded-[var(--radius-card)] p-1.5 ring-2 ring-transparent transition-colors ring-inset',
        active ? 'ring-accent' : 'hover:bg-text/[0.04]',
      )}
    >
      <button
        type="button"
        aria-pressed={active}
        aria-label={theme.name}
        onClick={() => applyTheme(theme)}
        className="block overflow-hidden rounded-[6px] text-left"
      >
        <MiniWindow theme={theme} className="aspect-[16/10] w-full" />
      </button>
      <div className="flex min-w-0 items-center gap-1 px-0.5">
        <span className="min-w-0 flex-1 truncate text-[12.5px] font-medium">{theme.name}</span>
        {isBuiltin(theme.id) ? null : <Badge tone="accent">{t('appearance.custom')}</Badge>}
        <DropdownMenu
          items={actions}
          trigger={
            <button
              type="button"
              aria-label={t('appearance.themeActions', { name: theme.name })}
              className="text-subtle hover:text-text hover:bg-text/[0.08] flex size-6 items-center justify-center rounded-md"
            >
              <Ellipsis className="size-4" />
            </button>
          }
        />
      </div>
    </div>
  );
}

export function ThemesTab({ extraActions }: { extraActions?: (theme: ThemeDef) => MenuItemDef[] }) {
  const { t } = useTranslation();
  const prefs = useAppearance((s) => s.prefs);
  const setPrefs = useAppearance((s) => s.setPrefs);
  const library = useAppearance((s) => s.library);
  const scheme = useScheme();
  const [filter, setFilter] = useState<Filter>('all');
  const themes = allThemes(library);
  const edit = (theme: ThemeDef) => {
    applyTheme(theme);
    useAppearanceTab.setState({ tab: 'colors' });
  };
  const duplicate = (theme: ThemeDef) => {
    const state = useAppearance.getState();
    const copy = copyTheme(theme, t('appearance.copyOf', { name: theme.name }), state.library);
    state.saveTheme(copy);
    applyTheme(copy);
    toast.success(t('appearance.duplicated', { name: copy.name }));
  };
  const remove = (theme: ThemeDef) => {
    useAppearance.getState().deleteTheme(theme.id);
    toast(t('appearance.deleted', { name: theme.name }), {
      action: {
        label: t('appearance.undo'),
        onClick: () => useAppearance.getState().saveTheme(theme),
      },
    });
  };
  const slot = (s: 'dark' | 'light') => (
    <Select
      aria-label={t(s === 'dark' ? 'appearance.darkTheme' : 'appearance.lightTheme')}
      className="w-56"
      value={s === 'dark' ? prefs.themeDark : prefs.themeLight}
      onChange={(e) =>
        setPrefs(s === 'dark' ? { themeDark: e.target.value } : { themeLight: e.target.value })
      }
    >
      {themes
        .filter((th) => th.scheme === s)
        .map((th) => (
          <option key={th.id} value={th.id}>
            {th.name}
          </option>
        ))}
    </Select>
  );
  const shown = themes.filter(FILTERS[filter]);
  const active = scheme === 'dark' ? prefs.themeDark : prefs.themeLight;
  return (
    <>
      <Card title={t('appearance.mode')}>
        <Row label={t('settings.appTheme')} description={t('appearance.modeHint')}>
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
        <Row label={t('appearance.darkTheme')}>{slot('dark')}</Row>
        <Row label={t('appearance.lightTheme')}>{slot('light')}</Row>
      </Card>
      <Card
        id="appearance-gallery"
        title={t('appearance.themes')}
        actions={
          <span className="flex flex-wrap gap-1">
            <ImportButtons />
            <Button
              size="sm"
              variant="ghost"
              onClick={() => {
                const state = useAppearance.getState();
                const theme = blankTheme(scheme, state.library);
                state.saveTheme(theme);
                edit(theme);
              }}
            >
              <Plus />
              {t('appearance.newTheme')}
            </Button>
          </span>
        }
      >
        <Segmented<Filter>
          ariaLabel={t('appearance.filter')}
          className="mb-3"
          value={filter}
          onChange={setFilter}
          options={[
            { value: 'all', label: t('appearance.filterAll') },
            { value: 'dark', label: t('settings.dark') },
            { value: 'light', label: t('settings.light') },
            { value: 'animated', label: t('appearance.filterAnimated') },
            { value: 'flat', label: t('appearance.filterFlat') },
            { value: 'custom', label: t('appearance.filterCustom') },
          ]}
        />
        {shown.length === 0 ? (
          <p className="text-muted py-6 text-center text-[13px]">{t('appearance.noThemes')}</p>
        ) : (
          <div className="grid grid-cols-2 gap-1 sm:grid-cols-3 xl:grid-cols-4">
            {shown.map((theme) => (
              <ThemeCard
                key={theme.id}
                theme={theme}
                active={theme.id === active}
                actions={[
                  { label: t('common.edit'), icon: <Pencil />, onSelect: () => edit(theme) },
                  {
                    label: t('common.duplicate'),
                    icon: <Copy />,
                    onSelect: () => duplicate(theme),
                  },
                  ...(extraActions?.(theme) ?? []),
                  ...(isBuiltin(theme.id)
                    ? []
                    : [
                        { separator: true } as const,
                        {
                          label: t('common.delete'),
                          icon: <Trash2 />,
                          danger: true,
                          onSelect: () => remove(theme),
                        },
                      ]),
                ]}
              />
            ))}
          </div>
        )}
      </Card>
    </>
  );
}
