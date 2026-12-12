// SPDX-License-Identifier: GPL-3.0-or-later
/** Settings → General: language, tabs (with program status) and notifications. */
import { useTranslation } from 'react-i18next';

import { Select, Switch } from '@/components/ui/controls';
import { NumberInput } from '@/components/ui/input';
import { Card, Row } from '@/components/ui/misc';
import { usePlatform } from '@/lib/platform';
import { useSettings } from '@/lib/queries';
import { BackgroundTerminals } from '@/features/terminal/BackgroundTerminals';
import {
  DEFAULT_TERMINAL_SETTINGS,
  type TabTitleMode,
  type TerminalSettings,
} from '@/features/terminal/settings';

export function GeneralSection() {
  const { t, i18n } = useTranslation();
  const { settings, update } = useSettings<TerminalSettings>('terminal', DEFAULT_TERMINAL_SETTINGS);
  // Local terminals run in the session host on desktops only.
  const platform = usePlatform();
  const hostTerminals = platform.localTerminal && !platform.mobile;
  return (
    <>
      <Card title={t('settings.general')}>
        <Row label={t('settings.language')}>
          <Select
            aria-label={t('settings.language')}
            value={i18n.resolvedLanguage}
            onChange={(e) => void i18n.changeLanguage(e.target.value)}
            className="w-40"
          >
            <option value="en">English</option>
            <option value="de">Deutsch</option>
          </Select>
        </Row>
        <Row label={t('settings.restoreTabs')} description={t('settings.restoreTabsHint')}>
          <Switch
            label={t('settings.restoreTabs')}
            checked={settings.restoreTabs}
            onCheckedChange={(restoreTabs) => update({ restoreTabs })}
          />
        </Row>
        {settings.restoreTabs ? (
          <>
            <Row label={t('settings.restoreOutput')} description={t('settings.restoreOutputHint')}>
              <Switch
                label={t('settings.restoreOutput')}
                checked={settings.restoreOutput}
                onCheckedChange={(restoreOutput) => update({ restoreOutput })}
              />
            </Row>
            <Row
              label={t('settings.resumePrograms')}
              description={t('settings.resumeProgramsHint')}
            >
              <Switch
                label={t('settings.resumePrograms')}
                checked={settings.resumePrograms}
                onCheckedChange={(resumePrograms) => update({ resumePrograms })}
              />
            </Row>
            {settings.resumePrograms ? (
              <Row label={t('settings.resumeAsk')} description={t('settings.resumeAskHint')}>
                <Switch
                  label={t('settings.resumeAsk')}
                  checked={settings.resumeAsk}
                  onCheckedChange={(resumeAsk) => update({ resumeAsk })}
                />
              </Row>
            ) : null}
            {hostTerminals ? (
              <Row label={t('settings.keepRunning')} description={t('settings.keepRunningHint')}>
                <Switch
                  label={t('settings.keepRunning')}
                  checked={settings.keepRunning}
                  onCheckedChange={(keepRunning) => update({ keepRunning })}
                />
              </Row>
            ) : null}
          </>
        ) : null}
        <Row label={t('settings.tabTitle')} description={t('settings.tabTitleHint')}>
          <Select
            aria-label={t('settings.tabTitle')}
            className="w-48"
            value={settings.tabTitle}
            onChange={(e) => update({ tabTitle: e.target.value as TabTitleMode })}
          >
            <option value="name">{t('settings.tabTitleName')}</option>
            <option value="cwd">{t('settings.tabTitleCwd')}</option>
            <option value="shell">{t('settings.tabTitleShell')}</option>
            <option value="program">{t('settings.tabTitleProgram')}</option>
          </Select>
        </Row>
        <Row label={t('settings.programStatus')} description={t('settings.programStatusHint')}>
          <Switch
            label={t('settings.programStatus')}
            checked={settings.programStatus}
            onCheckedChange={(programStatus) => update({ programStatus })}
          />
        </Row>
      </Card>
      {hostTerminals ? <BackgroundTerminals /> : null}
      <Card title={t('settings.notifications')}>
        <Row
          label={t('settings.programNotifications')}
          description={t('settings.programNotificationsHint')}
        >
          <Switch
            label={t('settings.programNotifications')}
            checked={settings.programNotifications}
            onCheckedChange={(programNotifications) => update({ programNotifications })}
          />
        </Row>
        <Row
          label={t('settings.notifyWhenBlocked')}
          description={t('settings.notifyWhenBlockedHint')}
        >
          <Switch
            label={t('settings.notifyWhenBlocked')}
            checked={settings.notifyWhenBlocked}
            onCheckedChange={(notifyWhenBlocked) => update({ notifyWhenBlocked })}
          />
        </Row>
        <Row label={t('settings.notifyWhenDone')} description={t('settings.notifyWhenDoneHint')}>
          <Switch
            label={t('settings.notifyWhenDone')}
            checked={settings.notifyWhenDone}
            onCheckedChange={(notifyWhenDone) => update({ notifyWhenDone })}
          />
        </Row>
        <Row label={t('settings.notifyAfter')} description={t('settings.notifyAfterHint')}>
          <span className="flex items-center gap-2">
            <NumberInput
              aria-label={t('settings.notifyAfter')}
              className="w-20"
              min={0}
              max={86_400}
              value={settings.notifyAfterSeconds}
              onValue={(notifyAfterSeconds) => update({ notifyAfterSeconds })}
            />
            <span className="text-subtle text-[13px]">{t('settings.seconds')}</span>
          </span>
        </Row>
        <Row label={t('settings.bell')}>
          <Select
            aria-label={t('settings.bell')}
            className="w-32"
            value={settings.bell}
            onChange={(e) => update({ bell: e.target.value as TerminalSettings['bell'] })}
          >
            <option value="visual">{t('settings.bellVisual')}</option>
            <option value="sound">{t('settings.bellSound')}</option>
            <option value="none">{t('settings.bellNone')}</option>
          </Select>
        </Row>
      </Card>
    </>
  );
}
