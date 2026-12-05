// SPDX-License-Identifier: GPL-3.0-or-later
/** Settings → Security: unlocking, locking and what is logged. */
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';

import { Button } from '@/components/ui/button';
import { Select, Switch } from '@/components/ui/controls';
import { Field, NumberInput, PasswordInput } from '@/components/ui/input';
import { Card, Row } from '@/components/ui/misc';
import { commands, errorMessage, type VaultStatus } from '@/lib/ipc';
import { usePlatform } from '@/lib/platform';
import { useSettings } from '@/lib/queries';
import { ProofDialog } from '@/features/vault-lock/Proof';
import {
  DEFAULT_LOGGING_SETTINGS,
  KEEP_COUNT_RANGE,
  MAX_SIZE_MB_RANGE,
  type LoggingSettings,
} from '@/features/settings/logging';
import { DEFAULT_SECURITY_SETTINGS, type SecuritySettings } from '@/features/settings/security';
import { UnlockMethods } from '@/features/settings/UnlockMethods';

export function SecuritySection({
  status,
  onStatus,
}: {
  status: VaultStatus;
  onStatus: (s: VaultStatus) => void;
}) {
  const { t } = useTranslation();
  const platform = usePlatform();
  const { settings, update } = useSettings<SecuritySettings>('security', DEFAULT_SECURITY_SETTINGS);
  const logging = useSettings<LoggingSettings>('logging', DEFAULT_LOGGING_SETTINGS);
  const [pw, setPw] = useState('');
  const [pw2, setPw2] = useState('');
  const [proving, setProving] = useState(false);
  const run = async (fn: () => Promise<VaultStatus>, ok: string) => {
    try {
      onStatus(await fn());
      toast.success(ok);
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };
  return (
    <>
      <Card title={t('settings.vaultSecurity')}>
        <Row
          label={t('settings.autoLock')}
          description={t(
            status.methods.autoUnlock ? 'settings.autoLockHintAutoUnlock' : 'settings.autoLockHint',
          )}
        >
          <Select
            aria-label={t('settings.autoLock')}
            className="w-36"
            value={String(settings.autoLockMinutes)}
            onChange={(e) => update({ autoLockMinutes: Number(e.target.value) })}
          >
            {[1, 5, 15, 30, 60, 240, 0].map((m) => (
              <option key={m} value={m}>
                {m === 0 ? t('settings.never') : t('settings.minutes', { count: m })}
              </option>
            ))}
          </Select>
        </Row>
        {!platform.mobile ? (
          <Row label={t('settings.lockOnSleep')} description={t('settings.lockOnSleepHint')}>
            <Switch
              label={t('settings.lockOnSleep')}
              checked={settings.lockOnSleep}
              onCheckedChange={(v) => update({ lockOnSleep: v })}
            />
          </Row>
        ) : null}
        {!platform.mobile ? (
          <Row
            label={t('settings.lockOnScreenLock')}
            description={t('settings.lockOnScreenLockHint')}
          >
            <Switch
              label={t('settings.lockOnScreenLock')}
              checked={settings.lockOnScreenLock}
              onCheckedChange={(v) => update({ lockOnScreenLock: v })}
            />
          </Row>
        ) : null}
        <Row
          label={t('settings.lockOnBackground')}
          description={t('settings.lockOnBackgroundHint')}
        >
          <Switch
            label={t('settings.lockOnBackground')}
            checked={settings.lockOnBackground}
            onCheckedChange={(v) => update({ lockOnBackground: v })}
          />
        </Row>
      </Card>
      <UnlockMethods status={status} onStatus={onStatus} />
      <Card title={t('settings.sessionLogs')}>
        <Row label={t('settings.recordSessions')} description={t('settings.recordSessionsHint')}>
          <Switch
            label={t('settings.recordSessions')}
            checked={logging.settings.enabled}
            onCheckedChange={(v) => logging.update({ enabled: v })}
          />
        </Row>
        <Row label={t('settings.keepLogs')} description={t('settings.keepLogsHint')}>
          <NumberInput
            aria-label={t('settings.keepLogs')}
            className="w-28"
            {...KEEP_COUNT_RANGE}
            value={logging.settings.keepCount}
            onValue={(keepCount) => logging.update({ keepCount })}
          />
        </Row>
        <Row label={t('settings.logsMaxSize')} description={t('settings.logsMaxSizeHint')}>
          <NumberInput
            aria-label={t('settings.logsMaxSize')}
            className="w-28"
            {...MAX_SIZE_MB_RANGE}
            value={logging.settings.maxSizeMb}
            onValue={(maxSizeMb) => logging.update({ maxSizeMb })}
          />
        </Row>
      </Card>
      <Card
        title={
          status.methods.password || status.methods.twoFactor
            ? t('settings.changePassword')
            : t('settings.setPassword')
        }
      >
        {status.methods.twoFactor ? (
          <p className="text-muted mb-2 text-xs">{t('unlock.passwordWithTwoFactor')}</p>
        ) : null}
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label={t('lock.masterPassword')}>
            {(id) => <PasswordInput id={id} value={pw} onChange={(e) => setPw(e.target.value)} />}
          </Field>
          <Field
            label={t('lock.confirmPassword')}
            error={pw2 && pw !== pw2 ? t('lock.mismatch') : undefined}
          >
            {(id) => <PasswordInput id={id} value={pw2} onChange={(e) => setPw2(e.target.value)} />}
          </Field>
        </div>
        <div className="mt-3 flex gap-2">
          <Button
            variant="primary"
            disabled={pw.length < 8 || pw !== pw2 || status.methods.twoFactor}
            onClick={() => setProving(true)}
          >
            {t('common.save')}
          </Button>
          {status.methods.canRemovePassword ? (
            <Button
              variant="ghost"
              className="text-danger"
              onClick={() => void run(() => commands.vaultRemovePassword(), t('settings.saved'))}
            >
              {t('settings.removePassword')}
            </Button>
          ) : null}
        </div>
        {proving ? (
          <ProofDialog
            status={status}
            title={
              status.methods.password || status.methods.twoFactor
                ? t('settings.changePassword')
                : t('settings.setPassword')
            }
            description={t('unlock.proveDescription')}
            confirm={t('common.save')}
            onConfirm={async (proof) => {
              onStatus(await commands.vaultSetPassword(pw, proof));
              toast.success(t('settings.passwordChanged'));
              setPw('');
              setPw2('');
            }}
            onClose={() => setProving(false)}
          />
        ) : null}
      </Card>
    </>
  );
}
