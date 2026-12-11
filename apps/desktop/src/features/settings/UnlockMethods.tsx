// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Settings → Security: the vault's unlock methods on this device (key slots). Each method
 * wraps the same vault key; at least one method that does not delete itself (everything but
 * the PIN) must remain, which the core enforces.
 */
import { writeText } from '@tauri-apps/plugin-clipboard-manager';
import {
  Copy,
  Download,
  Fingerprint,
  Hash,
  LifeBuoy,
  Plus,
  ShieldCheck,
  Trash2,
  TriangleAlert,
  Usb,
} from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';

import { askConfirm } from '@/components/ask';
import { Button } from '@/components/ui/button';
import { Switch } from '@/components/ui/controls';
import { Field, Input, PasswordInput } from '@/components/ui/input';
import { Card, Row } from '@/components/ui/misc';
import { Dialog } from '@/components/ui/overlay';
import { commands, errorMessage, type UnlockRequest, type VaultStatus } from '@/lib/ipc';

import { DeleteVaultDialog } from '../vault-lock/DeleteVaultDialog';
import { deviceLabelKey, deviceUnavailableKey } from '../vault-lock/methods';
import { ProofDialog } from '../vault-lock/Proof';

type Run = (fn: () => Promise<VaultStatus>, ok: string) => Promise<boolean>;

/** Changes that add a way into the vault, and so need proof first. */
type Adding =
  'device' | 'pin' | 'passkey' | 'autoUnlock' | 'twoFactorKey' | 'twoFactorOff' | 'sessionOff';

function useRun(onStatus: (s: VaultStatus) => void): [Run, boolean] {
  const [busy, setBusy] = useState(false);
  const run: Run = async (fn, ok) => {
    setBusy(true);
    try {
      onStatus(await fn());
      toast.success(ok);
      return true;
    } catch (e) {
      toast.error(errorMessage(e));
      return false;
    } finally {
      setBusy(false);
    }
  };
  return [run, busy];
}

/** Security key PIN field, only where the app asks for it (elsewhere the OS does). */
function KeyPin({
  status,
  value,
  onChange,
}: {
  status: VaultStatus;
  value: string;
  onChange: (v: string) => void;
}) {
  const { t } = useTranslation();
  if (!status.capabilities.passkeyNeedsPin) return null;
  return (
    <Field label={t('unlock.keyPin')} hint={t('unlock.keyPinHint')}>
      {(id) => <PasswordInput id={id} value={value} onChange={(e) => onChange(e.target.value)} />}
    </Field>
  );
}

export function UnlockMethods({
  status,
  onStatus,
}: {
  status: VaultStatus;
  onStatus: (s: VaultStatus) => void;
}) {
  const { t } = useTranslation();
  const [run, busy] = useRun(onStatus);
  const m = status.methods;
  const caps = status.capabilities;
  const deviceName = t(deviceLabelKey(caps.device));
  const [pin, setPin] = useState('');
  const [pin2, setPin2] = useState('');
  const [keyLabel, setKeyLabel] = useState('');
  const [keyPin, setKeyPin] = useState('');
  const [tfPassword, setTfPassword] = useState('');
  const [tfPassword2, setTfPassword2] = useState('');
  const [deleting, setDeleting] = useState(false);
  const [adding, setAdding] = useState<Adding | null>(null);
  const passkeys = m.passkeys.filter((p) => !p.twoFactor);
  const twoFactorKeys = m.passkeys.filter((p) => p.twoFactor);
  const pinOk = pin.length >= 4 && pin === pin2;

  const steps: Record<
    Adding,
    {
      title: string;
      confirm: string;
      ok: string;
      apply: (proof: UnlockRequest) => Promise<VaultStatus>;
      done?: () => void;
    }
  > = {
    device: {
      title: t('unlock.unlockWith', { method: deviceName }),
      confirm: t('unlock.turnOn'),
      ok: t('settings.saved'),
      apply: (proof) => commands.vaultSetDeviceUnlock(true, proof),
    },
    pin: {
      title: m.pin ? t('unlock.changePin') : t('unlock.setPin'),
      confirm: m.pin ? t('unlock.changePin') : t('unlock.setPin'),
      ok: t('settings.saved'),
      apply: (proof) => commands.vaultSetPin(pin, proof),
      done: () => {
        setPin('');
        setPin2('');
      },
    },
    passkey: {
      title: t('unlock.addPasskey'),
      confirm: t('unlock.addPasskey'),
      ok: t('unlock.keyAdded'),
      apply: (proof) => commands.vaultAddPasskey(keyLabel, keyPin || null, proof),
      done: () => {
        setKeyLabel('');
        setKeyPin('');
      },
    },
    autoUnlock: {
      title: t('unlock.autoUnlock'),
      confirm: t('unlock.turnOn'),
      ok: t('settings.saved'),
      apply: (proof) => commands.vaultSetAutoUnlock(true, proof),
    },
    twoFactorKey: {
      title: t('unlock.addTwoFactorKey'),
      confirm: t('unlock.addTwoFactorKey'),
      ok: t('unlock.twoFactorOn'),
      apply: (proof) =>
        commands.vaultSetTwoFactor(true, tfPassword, keyLabel, keyPin || null, proof),
      done: () => {
        setTfPassword('');
        setTfPassword2('');
        setKeyPin('');
      },
    },
    twoFactorOff: {
      title: t('unlock.disableTwoFactor'),
      confirm: t('unlock.disableTwoFactor'),
      ok: t('unlock.twoFactorOff'),
      apply: (proof) => commands.vaultSetTwoFactor(false, tfPassword, '', null, proof),
      done: () => {
        setTfPassword('');
        setTfPassword2('');
      },
    },
    sessionOff: {
      title: t('unlock.sessionBound'),
      confirm: t('unlock.turnOff'),
      ok: t('settings.saved'),
      apply: (proof) => commands.vaultSetSessionUnlock(false, proof),
    },
  };
  const step = adding ? steps[adding] : null;

  return (
    <>
      {status.integrityIssues.length > 0 ? (
        <Card title={t('unlock.integrityTitle')}>
          <p className="text-warning text-[13px]" role="alert">
            {t('unlock.integrityWarning')}
          </p>
          <ul className="text-muted mt-2 list-disc pl-5 text-[13px]">
            {status.integrityIssues.map((issue) => (
              <li key={issue}>{issue}</li>
            ))}
          </ul>
        </Card>
      ) : null}

      <Card title={t('unlock.methodsTitle')}>
        <p className="text-muted mb-2 text-xs">{t('unlock.methodsIntro')}</p>
        <Row
          label={
            <span className="flex items-center gap-2">
              <Fingerprint className="size-4" />
              {t('unlock.unlockWith', { method: deviceName })}
            </span>
          }
          description={
            caps.deviceAvailable || m.device
              ? t(`unlock.deviceHint.${caps.device}`)
              : t(deviceUnavailableKey(caps.deviceUnavailable), { method: deviceName })
          }
        >
          <Switch
            label={t('unlock.unlockWith', { method: deviceName })}
            checked={m.device}
            disabled={busy || (!m.device && !caps.deviceAvailable)}
            onCheckedChange={(v) => {
              // Turning it on needs proof; turning it off does not.
              if (v) setAdding('device');
              else void run(() => commands.vaultSetDeviceUnlock(false, null), t('settings.saved'));
            }}
          />
        </Row>

        <Row
          label={t('unlock.sessionBound')}
          description={t('unlock.sessionBoundHint', { device: deviceName })}
        >
          <Switch
            label={t('unlock.sessionBound')}
            checked={m.sessionBound}
            disabled={busy}
            onCheckedChange={(v) =>
              void (async () => {
                // The PIN is stored differently in the two modes, so switching removes it.
                if (
                  m.pin &&
                  !(await askConfirm({
                    title: t('unlock.sessionBound'),
                    description: t('unlock.sessionBoundRemovesPin'),
                    confirm: t('common.ok'),
                    danger: true,
                  }))
                ) {
                  return;
                }
                // Turning it off widens what opens the vault: that needs proof.
                if (v)
                  await run(() => commands.vaultSetSessionUnlock(true, null), t('settings.saved'));
                else setAdding('sessionOff');
              })()
            }
          />
        </Row>

        <div className="border-border mt-2 border-t pt-3">
          <div className="flex items-center gap-2 text-[13px] font-semibold">
            <Hash className="size-4" />
            {t('unlock.pinTitle')}
            {m.pin ? <span className="text-success text-xs">{t('unlock.on')}</span> : null}
          </div>
          <p className="text-muted mt-0.5 mb-2 text-xs">
            {t(m.sessionBound ? 'unlock.sessionPinHint' : 'unlock.pinHint')}
          </p>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label={m.pin ? t('unlock.newPin') : t('unlock.pin')}>
              {(id) => (
                <PasswordInput
                  id={id}
                  inputMode="numeric"
                  value={pin}
                  onChange={(e) => setPin(e.target.value)}
                />
              )}
            </Field>
            <Field
              label={t('unlock.confirmPin')}
              error={pin2 && pin !== pin2 ? t('unlock.pinMismatch') : undefined}
            >
              {(id) => (
                <PasswordInput
                  id={id}
                  inputMode="numeric"
                  value={pin2}
                  onChange={(e) => setPin2(e.target.value)}
                />
              )}
            </Field>
          </div>
          <div className="mt-3 flex gap-2">
            <Button variant="primary" disabled={!pinOk || busy} onClick={() => setAdding('pin')}>
              {m.pin ? t('unlock.changePin') : t('unlock.setPin')}
            </Button>
            {m.pin ? (
              <Button
                variant="ghost"
                className="text-danger"
                disabled={busy}
                onClick={() =>
                  void run(() => commands.vaultSetPin(null, null), t('settings.saved'))
                }
              >
                {t('unlock.removePin')}
              </Button>
            ) : null}
          </div>
        </div>
      </Card>

      <Card title={t('unlock.passkeysTitle')}>
        <p className="text-muted mb-2 text-xs">{t('unlock.passkeysHint')}</p>
        {caps.passkeyUnavailable ? (
          <p className="text-warning text-xs" role="note">
            {caps.passkeyUnavailable}
          </p>
        ) : null}
        <ul className="mb-3 flex flex-col gap-1">
          {passkeys.map((p) => (
            <li key={p.id} className="flex items-center gap-2 text-[13.5px]">
              <Usb className="text-muted size-4" />
              <span className="flex-1 font-medium">{p.label || t('unlock.securityKey')}</span>
              <Button
                size="icon-sm"
                variant="ghost"
                aria-label={t('unlock.removeKey', { label: p.label })}
                disabled={busy}
                onClick={() =>
                  void run(() => commands.vaultRemoveUnlockMethod(p.id), t('settings.saved'))
                }
              >
                <Trash2 className="size-4" />
              </Button>
            </li>
          ))}
        </ul>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label={t('unlock.keyName')}>
            {(id) => (
              <Input
                id={id}
                value={keyLabel}
                placeholder={t('unlock.securityKey')}
                onChange={(e) => setKeyLabel(e.target.value)}
              />
            )}
          </Field>
          <KeyPin status={status} value={keyPin} onChange={setKeyPin} />
        </div>
        <Button
          className="mt-3"
          variant="primary"
          loading={busy}
          disabled={Boolean(caps.passkeyUnavailable)}
          onClick={() => setAdding('passkey')}
        >
          <Plus className="size-4" />
          {t('unlock.addPasskey')}
        </Button>
      </Card>

      <Card
        title={
          <span className="flex items-center gap-2">
            <ShieldCheck className="size-4" />
            {t('unlock.twoFactorTitle')}
          </span>
        }
      >
        <p className="text-muted mb-2 text-xs">{t('unlock.twoFactorHintLong')}</p>
        {twoFactorKeys.length > 0 ? (
          <ul className="mb-3 flex flex-col gap-1">
            {twoFactorKeys.map((p) => (
              <li key={p.id} className="flex items-center gap-2 text-[13.5px]">
                <Usb className="text-muted size-4" />
                <span className="flex-1 font-medium">{p.label || t('unlock.securityKey')}</span>
                {twoFactorKeys.length > 1 ? (
                  <Button
                    size="icon-sm"
                    variant="ghost"
                    aria-label={t('unlock.removeKey', { label: p.label })}
                    disabled={busy}
                    onClick={() =>
                      void run(() => commands.vaultRemoveUnlockMethod(p.id), t('settings.saved'))
                    }
                  >
                    <Trash2 className="size-4" />
                  </Button>
                ) : null}
              </li>
            ))}
          </ul>
        ) : null}
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label={t('lock.masterPassword')}>
            {(id) => (
              <PasswordInput
                id={id}
                value={tfPassword}
                onChange={(e) => setTfPassword(e.target.value)}
              />
            )}
          </Field>
          <Field
            label={t('lock.confirmPassword')}
            error={tfPassword2 && tfPassword !== tfPassword2 ? t('lock.mismatch') : undefined}
          >
            {(id) => (
              <PasswordInput
                id={id}
                value={tfPassword2}
                onChange={(e) => setTfPassword2(e.target.value)}
              />
            )}
          </Field>
          <KeyPin status={status} value={keyPin} onChange={setKeyPin} />
        </div>
        <div className="mt-3 flex flex-wrap gap-2">
          <Button
            variant="primary"
            loading={busy}
            disabled={
              tfPassword.length < 8 ||
              tfPassword !== tfPassword2 ||
              Boolean(caps.passkeyUnavailable) ||
              (!m.password && !m.twoFactor)
            }
            onClick={() => {
              // With two-factor unlock on, there is no password-only slot to check the
              // password against: another key needs proof first.
              if (m.twoFactor && !m.password) {
                setAdding('twoFactorKey');
                return;
              }
              void run(
                () => commands.vaultSetTwoFactor(true, tfPassword, keyLabel, keyPin || null, null),
                t('unlock.twoFactorOn'),
              ).then((ok) => {
                if (ok) {
                  setTfPassword('');
                  setTfPassword2('');
                  setKeyPin('');
                }
              });
            }}
          >
            {m.twoFactor ? t('unlock.addTwoFactorKey') : t('unlock.enableTwoFactor')}
          </Button>
          {m.twoFactor ? (
            <Button
              variant="ghost"
              className="text-danger"
              disabled={busy || tfPassword.length < 8 || tfPassword !== tfPassword2}
              onClick={() => setAdding('twoFactorOff')}
            >
              {t('unlock.disableTwoFactor')}
            </Button>
          ) : null}
        </div>
      </Card>

      <RecoveryCodes status={status} onStatus={onStatus} />

      <VaultKey status={status} onStatus={onStatus} />

      <Card title={t('vaults.deleteCard')}>
        <Row label={t('vaults.deleteMenu')} description={t('vaults.deleteCardHint')}>
          <Button variant="ghost" className="text-danger" onClick={() => setDeleting(true)}>
            <Trash2 className="size-4" />
            {t('vaults.delete')}
          </Button>
        </Row>
        {deleting ? (
          <DeleteVaultDialog
            status={status}
            onStatus={onStatus}
            onClose={() => setDeleting(false)}
          />
        ) : null}
      </Card>

      <Card title={t('unlock.autoUnlockTitle')}>
        <Row label={t('unlock.autoUnlock')} description={t('unlock.autoUnlockHint')}>
          <Switch
            label={t('unlock.autoUnlock')}
            checked={m.autoUnlock}
            disabled={busy}
            onCheckedChange={(v) => {
              // Turning it on needs proof; turning it off does not.
              if (v) setAdding('autoUnlock');
              else void run(() => commands.vaultSetAutoUnlock(false, null), t('settings.saved'));
            }}
          />
        </Row>
        <p className="text-warning mt-1 flex gap-2 text-xs" role="note">
          <TriangleAlert className="size-4 shrink-0" />
          {t(
            caps.device === 'windowsHello'
              ? 'unlock.autoUnlockWarningWindows'
              : 'unlock.autoUnlockWarning',
          )}
        </p>
      </Card>

      {adding && step ? (
        <ProofDialog
          status={status}
          title={step.title}
          description={
            adding === 'passkey'
              ? `${t('unlock.proveDescription')} ${t('unlock.touchKeyTwice')}`
              : t('unlock.proveDescription')
          }
          confirm={step.confirm}
          onConfirm={async (proof) => {
            onStatus(await step.apply(proof));
            toast.success(step.ok);
            step.done?.();
          }}
          onClose={() => setAdding(null)}
        />
      ) : null}
    </>
  );
}

/**
 * Recovery codes: single-use codes that open the vault without the password or a security
 * key. A new set replaces the old one and is shown exactly once.
 */
function RecoveryCodes({
  status,
  onStatus,
}: {
  status: VaultStatus;
  onStatus: (s: VaultStatus) => void;
}) {
  const { t } = useTranslation();
  const [run, busy] = useRun(onStatus);
  const [codes, setCodes] = useState<string[] | null>(null);
  const [proving, setProving] = useState(false);
  const count = status.methods.recoveryCodes;

  const create = async (proof: UnlockRequest) => {
    const next = await commands.vaultNewRecoveryCodes(proof);
    setCodes(next);
    onStatus(await commands.vaultStatus());
  };

  return (
    <Card title={t('unlock.recoveryTitle')}>
      <p className="text-muted text-[13px]">{t('unlock.recoveryHint')}</p>
      <Row label={count > 0 ? t('unlock.recoveryLeft', { count }) : t('unlock.recoveryNone')}>
        <div className="flex gap-2">
          <Button variant="secondary" disabled={busy} onClick={() => setProving(true)}>
            <LifeBuoy className="size-4" />
            {count > 0 ? t('unlock.recoveryRenew') : t('unlock.recoveryCreate')}
          </Button>
          {count > 0 ? (
            <Button
              variant="ghost"
              className="text-danger"
              disabled={busy}
              onClick={() =>
                void askConfirm({
                  title: t('unlock.recoveryRemoveTitle'),
                  description: t('unlock.recoveryRemoveConfirm'),
                  confirm: t('unlock.recoveryRemove'),
                  danger: true,
                }).then((ok) => {
                  if (ok)
                    void run(
                      () => commands.vaultRemoveRecoveryCodes(),
                      t('unlock.recoveryRemoved'),
                    );
                })
              }
            >
              {t('unlock.recoveryRemove')}
            </Button>
          ) : null}
        </div>
      </Row>
      {proving ? (
        <ProofDialog
          status={status}
          title={count > 0 ? t('unlock.recoveryRenew') : t('unlock.recoveryCreate')}
          description={
            count > 0 ? t('unlock.recoveryReplaceConfirm') : t('unlock.proveDescription')
          }
          confirm={count > 0 ? t('unlock.recoveryRenew') : t('unlock.recoveryCreate')}
          onConfirm={create}
          onClose={() => setProving(false)}
        />
      ) : null}
      {codes ? <CodesDialog codes={codes} onClose={() => setCodes(null)} /> : null}
    </Card>
  );
}

/** Shows a new set of recovery codes once; closing needs the confirmation that they were saved. */
function CodesDialog({ codes, onClose }: { codes: string[]; onClose: () => void }) {
  const { t } = useTranslation();
  const [saved, setSaved] = useState(false);

  // The core asks for the file in the system save dialog.
  const saveCodes = async (list: string[]) => {
    try {
      if (await commands.vaultSaveRecoveryCodes(list)) toast.success(t('unlock.recoveryFileSaved'));
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };

  return (
    <Dialog
      open
      // The codes are shown once: closing needs the confirmation.
      onOpenChange={(open) => {
        if (!open && saved) onClose();
      }}
      title={t('unlock.recoveryDialogTitle')}
      description={t('unlock.recoveryDialogHint')}
      footer={
        <>
          <Button
            variant="secondary"
            onClick={() =>
              void writeText(codes.join('\n')).then(
                () => toast.success(t('unlock.recoveryCopied')),
                (e: unknown) => toast.error(errorMessage(e)),
              )
            }
          >
            <Copy className="size-4" />
            {t('unlock.recoveryCopy')}
          </Button>
          <Button variant="secondary" onClick={() => void saveCodes(codes)}>
            <Download className="size-4" />
            {t('unlock.recoverySave')}
          </Button>
          <Button variant="primary" disabled={!saved} onClick={onClose}>
            {t('common.done')}
          </Button>
        </>
      }
    >
      <ol
        className="bg-surface-2 selectable grid gap-1.5 rounded-[var(--radius-card)] px-4 py-3 font-mono text-[13px]"
        data-testid="recovery-codes"
      >
        {codes.map((c, i) => (
          <li key={c} className="flex gap-3">
            <span className="text-subtle w-4 text-right">{i + 1}</span>
            <span className="tracking-wide whitespace-nowrap">{c}</span>
          </li>
        ))}
      </ol>
      <label className="mt-4 flex items-start gap-2.5 text-[13px]">
        <input
          type="checkbox"
          className="mt-0.5 size-4 accent-[var(--accent)]"
          checked={saved}
          onChange={(e) => setSaved(e.target.checked)}
        />
        <span>{t('unlock.recoverySaved')}</span>
      </label>
    </Dialog>
  );
}

/**
 * The vault key: rotating it re-encrypts the vault under a new key, so that nothing that held
 * the old one (a removed password or security key, a used recovery code, a former paired
 * device) can read it any more.
 */
function VaultKey({
  status,
  onStatus,
}: {
  status: VaultStatus;
  onStatus: (s: VaultStatus) => void;
}) {
  const { t } = useTranslation();
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [codes, setCodes] = useState<string[] | null>(null);
  const canRotate = status.methods.password;

  const rotate = async () => {
    const ok = await askConfirm({
      title: t('unlock.rotateTitle'),
      description: t('unlock.rotateConsequences'),
      confirm: t('unlock.rotateButton'),
      danger: true,
    });
    if (!ok) return;
    setBusy(true);
    try {
      const result = await commands.vaultRotateKey(password);
      setPassword('');
      onStatus(result.status);
      toast.success(t('unlock.rotateDone'));
      if (result.logsLost > 0)
        toast.warning(t('unlock.rotateLogsLost', { count: result.logsLost }));
      if (result.recoveryCodes.length > 0) setCodes(result.recoveryCodes);
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card title={t('unlock.rotateTitle')}>
      <p className="text-muted text-[13px]">{t('unlock.rotateHint')}</p>
      {status.rotationSuggested ? (
        <p className="text-warning mt-2 flex items-start gap-2 text-[13px]" role="note">
          <TriangleAlert className="mt-0.5 size-4 shrink-0" />
          {t('unlock.rotateSuggested')}
        </p>
      ) : null}
      {canRotate ? (
        <form
          className="mt-3 flex flex-wrap items-end gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            void rotate();
          }}
        >
          <div className="min-w-56 flex-1">
            <Field label={t('lock.masterPassword')}>
              {(id) => (
                <PasswordInput
                  id={id}
                  autoComplete="current-password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                />
              )}
            </Field>
          </div>
          <Button type="submit" variant="secondary" loading={busy} disabled={!password || busy}>
            {t('unlock.rotateButton')}
          </Button>
        </form>
      ) : (
        <p className="text-subtle mt-2 text-xs">{t('unlock.rotateNeedsPassword')}</p>
      )}
      {codes ? <CodesDialog codes={codes} onClose={() => setCodes(null)} /> : null}
    </Card>
  );
}
