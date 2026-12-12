// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Settings → Terminal → Quick terminal: switch it on and choose the screen it appears on. Its
 * system-wide shortcut is recorded in Settings → Shortcuts (`QuickHotkey.tsx`); this card shows
 * it and leads there. Where on that screen, and how large, the user sets on the window itself
 * (its grab bar and edges); this card can only forget that again. The settings are the core's
 * (device-local, outside the vault: the shortcut works before unlocking); see
 * `src-tauri/src/quick`.
 */
import { useQueryClient } from '@tanstack/react-query';
import { openUrl } from '@tauri-apps/plugin-opener';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';

import { Button } from '@/components/ui/button';
import { Select, Switch } from '@/components/ui/controls';
import { Card, Row } from '@/components/ui/misc';
import { commands, errorMessage } from '@/lib/ipc';
import type { QuickTerminalScreen } from '@/lib/ipc/bindings';
import { usePlatform } from '@/lib/platform';

import { openSettings } from '../settings/open';
import { updateProfiles, useProfiles, visibleProfiles } from '../terminal/profiles';
import {
  HotkeyKeys,
  QUICK_HOTKEY_CARD,
  QuickHotkeyEditor,
  desktopKind,
  useHotkeyProblem,
  useQuickSave,
  type DesktopKind,
} from './QuickHotkey';
import {
  QUICK_STATUS_KEY,
  useQuickAvailable,
  useQuickTerminal,
  type QuickTerminalSettings,
  type QuickTerminalStatus,
} from './status';

const GUIDE_URL = 'https://termwire.niessen.dev/guide/quick-terminal';
const SCREENS: QuickTerminalScreen[] = ['last', 'cursor', 'primary'];

export function QuickTerminalCard() {
  const { t } = useTranslation();
  const platform = usePlatform();
  const available = useQuickAvailable();
  const status = useQuickTerminal(available);
  const { save } = useQuickSave(status.data);
  if (!available || !status.data?.supported) return null;
  const data = status.data;
  const settings = data.settings;

  return (
    <Card
      id="quick-terminal"
      title={t('quickTerminal.title')}
      actions={
        <Button size="sm" variant="ghost" onClick={() => void openUrl(GUIDE_URL)}>
          {t('quickTerminal.learnMore')}
        </Button>
      }
    >
      <p className="text-muted mb-2 text-[13px]">{t('quickTerminal.intro')}</p>
      <EnableRow enabled={settings.enabled} save={save} />
      {settings.enabled ? (
        <>
          <ShortcutSummaryRow data={data} kind={desktopKind(platform.kind)} />
          <Row
            label={t('quickTerminal.screen')}
            description={data.compositorPlaces ? t('quickTerminal.screenWayland') : undefined}
          >
            {data.compositorPlaces ? null : (
              <Select
                aria-label={t('quickTerminal.screen')}
                value={settings.screen}
                onChange={(e) => save({ screen: e.target.value as QuickTerminalScreen })}
                className="w-64"
              >
                {SCREENS.map((s) => (
                  <option key={s} value={s}>
                    {t(`quickTerminal.screens.${s}`)}
                  </option>
                ))}
              </Select>
            )}
          </Row>
          <PlaceRow placed={data.placed} wayland={data.compositorPlaces} />
          <Row
            label={t('quickTerminal.hideOnBlur')}
            description={t('quickTerminal.hideOnBlurHint')}
          >
            <Switch
              label={t('quickTerminal.hideOnBlur')}
              checked={settings.hideOnBlur}
              onCheckedChange={(hideOnBlur) => save({ hideOnBlur })}
            />
          </Row>
          <Row
            label={t('quickTerminal.hideOnEscape')}
            description={t('quickTerminal.hideOnEscapeHint')}
          >
            <Switch
              label={t('quickTerminal.hideOnEscape')}
              checked={settings.hideOnEscape}
              onCheckedChange={(hideOnEscape) => save({ hideOnEscape })}
            />
          </Row>
          <ProfileRow />
        </>
      ) : null}
    </Card>
  );
}

/**
 * Turning the quick terminal on and giving it a shortcut, right in the guide's quick terminal
 * chapter: the switch, then the shortcut's own rows from Settings → Shortcuts.
 */
export function QuickTerminalSetup() {
  const platform = usePlatform();
  const available = useQuickAvailable();
  const status = useQuickTerminal(available);
  const { save, rejected } = useQuickSave(status.data);
  if (!available || !status.data?.supported) return null;
  const data = status.data;
  return (
    <>
      <EnableRow enabled={data.settings.enabled} save={save} />
      {data.settings.enabled ? (
        <QuickHotkeyEditor
          data={data}
          kind={desktopKind(platform.kind)}
          save={save}
          rejected={rejected}
        />
      ) : null}
    </>
  );
}

/** The switch that turns the quick terminal on. */
function EnableRow({
  enabled,
  save,
}: {
  enabled: boolean;
  save: (patch: Partial<QuickTerminalSettings>) => void;
}) {
  const { t } = useTranslation();
  return (
    <Row label={t('quickTerminal.enable')} description={t('quickTerminal.enableHint')}>
      <Switch
        label={t('quickTerminal.enable')}
        checked={enabled}
        onCheckedChange={(on) => save({ enabled: on })}
      />
    </Row>
  );
}

/** The shortcut as it is, and the way to Settings → Shortcuts, where it is changed. */
function ShortcutSummaryRow({ data, kind }: { data: QuickTerminalStatus; kind: DesktopKind }) {
  const { t } = useTranslation();
  const problem = useHotkeyProblem(data, kind);
  const wayland = data.hotkeys === 'wayland';
  return (
    <>
      <Row
        label={t('quickTerminal.hotkey')}
        description={wayland ? t('quickTerminal.hotkeyWayland') : t('quickTerminal.hotkeyWhere')}
      >
        <span className="flex flex-wrap items-center justify-end gap-1.5">
          {wayland ? null : <HotkeyKeys hotkey={data.hotkey} kind={kind} />}
          <Button
            size="sm"
            variant="secondary"
            data-quick-open-shortcuts
            onClick={() => openSettings('shortcuts', QUICK_HOTKEY_CARD)}
          >
            {t('quickTerminal.openShortcuts')}
          </Button>
        </span>
      </Row>
      {problem && !wayland ? (
        <p role="alert" className="text-danger mb-2 text-[13px]">
          {problem}
        </p>
      ) : null}
    </>
  );
}

/** Moving and resizing happen on the window; this only says so, and can start over. */
function PlaceRow({ placed, wayland }: { placed: boolean; wayland: boolean }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  return (
    <Row
      label={t('quickTerminal.place')}
      description={wayland ? t('quickTerminal.placeHintWayland') : t('quickTerminal.placeHint')}
    >
      <Button
        size="sm"
        variant="ghost"
        disabled={!placed}
        onClick={() => {
          commands
            .quickTerminalResetPlacement()
            .then(() => qc.invalidateQueries({ queryKey: QUICK_STATUS_KEY }))
            .catch((e: unknown) =>
              toast.error(t('quickTerminal.failed', { error: errorMessage(e) })),
            );
        }}
      >
        {t('quickTerminal.resetPlace')}
      </Button>
    </Row>
  );
}

/**
 * The terminal profile the quick terminal's shell starts with: a choice of the vault, kept with
 * its profiles (see `ProfilesDoc.quickProfile`).
 */
function ProfileRow() {
  const { t } = useTranslation();
  const doc = useProfiles();
  const profiles = visibleProfiles(doc);
  const profileId = doc.quickProfile;
  const known = profileId !== null && profiles.some((p) => p.id === profileId);
  const onChange = (quickProfile: string | null) =>
    void updateProfiles((d) => ({ ...d, quickProfile })).catch(() => undefined);
  return (
    <Row label={t('quickTerminal.profile')} description={t('quickTerminal.profileHint')}>
      <Select
        aria-label={t('quickTerminal.profile')}
        value={known ? profileId : ''}
        onChange={(e) => onChange(e.target.value || null)}
        className="w-64"
      >
        <option value="">{t('quickTerminal.defaultProfile')}</option>
        {profiles.map((p) => (
          <option key={p.id} value={p.id}>
            {p.name}
          </option>
        ))}
      </Select>
    </Row>
  );
}
