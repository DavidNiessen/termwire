// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Settings → Appearance: a preview of the active theme over tabs for choosing a theme and for
 * each part of it (colours and surfaces, background, terminal, editor, fonts). Changes apply
 * at once; a built-in theme is copied on its first change (appearance/edit.ts). While the
 * settings are searched, every tab is shown so its rows can match.
 */
import * as Tabs from '@radix-ui/react-tabs';
import { Download, RotateCcw } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';

import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/controls';
import { Input } from '@/components/ui/input';
import { Card, Heading, useSettingsMatch } from '@/components/ui/misc';
import { ScrollStrip } from '@/components/ui/ScrollStrip';
import { cn } from '@/lib/cn';
import { errorMessage } from '@/lib/ipc';
import { useSettings } from '@/lib/queries';
import { DEFAULT_TERMINAL_SETTINGS, type TerminalSettings } from '@/features/terminal/settings';

import { resetTo, useThemeEditor } from '../edit';
import { useTerminalFont } from '../fonts';
import { isAnimated, isFlat } from '../model';
import { BackgroundTab } from './BackgroundTab';
import { ColorsTab } from './ColorsTab';
import { EditorTab } from './EditorTab';
import { exportTheme, useExportActions } from './Exchange';
import { FontsTab } from './FontsTab';
import { MiniWindow } from './MiniWindow';
import { TerminalTab } from './TerminalTab';
import { ThemesTab } from './ThemesTab';
import { useAppearanceTab, type AppearanceTab } from './tab';

/** The name of a custom theme, edited in place. */
function ThemeName() {
  const { t } = useTranslation();
  const { theme, builtin, change } = useThemeEditor();
  const [draft, setDraft] = useState<string | null>(null);
  if (builtin) {
    return (
      <Heading className="font-display max-w-full truncate text-[16px] font-semibold">
        {theme.name}
      </Heading>
    );
  }
  const commit = () => {
    const name = draft?.trim();
    if (name && name !== theme.name) change((th) => ({ ...th, name: name.slice(0, 60) }));
    setDraft(null);
  };
  return (
    <Input
      aria-label={t('appearance.themeName')}
      className="font-display h-8 w-full max-w-72 px-2 text-[15px] font-semibold"
      value={draft ?? theme.name}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === 'Enter') commit();
        if (e.key === 'Escape') setDraft(null);
      }}
    />
  );
}

function Preview({ actions }: { actions?: ReactNode }) {
  const { t } = useTranslation();
  const { theme, builtin, original, change } = useThemeEditor();
  const { settings } = useSettings<TerminalSettings>('terminal', DEFAULT_TERMINAL_SETTINGS);
  const terminalFont = useTerminalFont();
  return (
    <Card className="flex flex-col gap-3 p-3">
      <MiniWindow
        detailed
        theme={theme}
        palette={settings.theme}
        terminalFont={terminalFont}
        className="min-h-52 rounded-[calc(var(--radius-card)-6px)]"
      />
      <div className="flex flex-wrap items-center gap-2 px-1">
        {/* Narrow: the badges go under the name, and the actions under both, before the name
            is cut short. */}
        <div className="flex min-w-0 flex-[1_1_12rem] flex-wrap items-center gap-x-2 gap-y-1">
          <ThemeName />
          <Badge tone={builtin ? 'neutral' : 'accent'}>
            {builtin ? t('appearance.builtin') : t('appearance.custom')}
          </Badge>
          {isAnimated(theme) ? <Badge>{t('appearance.filterAnimated')}</Badge> : null}
          {isFlat(theme) ? <Badge>{t('appearance.filterFlat')}</Badge> : null}
        </div>
        <span className="flex flex-wrap gap-1.5">
          {original && !builtin ? (
            <Button
              size="sm"
              variant="ghost"
              onClick={() => {
                const before = theme;
                change((th) => resetTo(th, original));
                toast(t('appearance.wasReset', { name: original.name }), {
                  action: {
                    label: t('appearance.undo'),
                    onClick: () => change(() => before),
                  },
                });
              }}
            >
              <RotateCcw />
              {t('appearance.reset')}
            </Button>
          ) : null}
          {actions}
        </span>
      </div>
      {builtin ? <p className="text-subtle px-1 text-xs">{t('appearance.builtinHint')}</p> : null}
    </Card>
  );
}

/** Saves the active theme as a file. */
function ExportButton() {
  const { t } = useTranslation();
  const { theme } = useThemeEditor();
  return (
    <Button
      size="sm"
      variant="ghost"
      onClick={() => void exportTheme(theme).catch((e: unknown) => toast.error(errorMessage(e)))}
    >
      <Download />
      {t('appearance.export')}
    </Button>
  );
}

const TABS: AppearanceTab[] = ['themes', 'colors', 'background', 'terminal', 'editor', 'fonts'];

function tabContent(tab: AppearanceTab, extra: Parameters<typeof ThemesTab>[0]) {
  switch (tab) {
    case 'themes':
      return <ThemesTab {...extra} />;
    case 'colors':
      return <ColorsTab />;
    case 'background':
      return <BackgroundTab />;
    case 'terminal':
      return <TerminalTab />;
    case 'editor':
      return <EditorTab />;
    case 'fonts':
      return <FontsTab />;
  }
}

export function AppearanceSettings() {
  const { t } = useTranslation();
  const tab = useAppearanceTab((s) => s.tab);
  const searching = !useSettingsMatch();
  const exportActions = useExportActions();
  const extra = { extraActions: exportActions };
  if (searching) {
    return (
      <>
        {TABS.map((id) => (
          <div key={id} className="contents">
            {tabContent(id, extra)}
          </div>
        ))}
      </>
    );
  }
  return (
    <>
      <Preview actions={<ExportButton />} />
      <Tabs.Root
        value={tab}
        onValueChange={(v) => useAppearanceTab.setState({ tab: v as AppearanceTab })}
        className="flex flex-col gap-3"
      >
        <Tabs.List aria-label={t('settings.appearance')} asChild>
          <ScrollStrip className="bg-text/[0.06] flex max-w-full gap-0.5 self-start rounded-[var(--radius-control)] p-0.5">
            {TABS.map((id) => (
              <Tabs.Trigger
                key={id}
                value={id}
                className={cn(
                  'text-muted hover:text-text h-7 shrink-0 rounded-[6px] px-3 text-[12.5px] font-medium whitespace-nowrap transition-colors',
                  'data-[state=active]:bg-accent data-[state=active]:text-accent-fg pointer-coarse:h-10',
                )}
              >
                {t(`appearance.tab.${id}`)}
              </Tabs.Trigger>
            ))}
          </ScrollStrip>
        </Tabs.List>
        {TABS.map((id) => (
          <Tabs.Content key={id} value={id} className="flex flex-col gap-3 focus:outline-none">
            {tab === id ? tabContent(id, extra) : null}
          </Tabs.Content>
        ))}
      </Tabs.Root>
    </>
  );
}
