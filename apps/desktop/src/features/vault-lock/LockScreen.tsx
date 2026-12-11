// SPDX-License-Identifier: GPL-3.0-or-later
/** First-run vault creation and unlock screen. */
import {
  CloudOff,
  Fingerprint,
  Hash,
  KeyRound,
  LifeBuoy,
  Lock,
  LockOpen,
  RefreshCw,
  ShieldCheck,
  Usb,
} from 'lucide-react';
import { useState, type ReactNode, type SubmitEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';

import { Logo } from '@/components/Logo';
import { Button } from '@/components/ui/button';
import { Select, Switch } from '@/components/ui/controls';
import { Field, Input, PasswordInput } from '@/components/ui/input';
import { JoinStatus, joinErrorMessage, pairingChannel } from '@/features/sync/pairing';
import {
  commands,
  errorMessage,
  type PairingEvent,
  type UnlockRequest,
  type VaultStatus,
} from '@/lib/ipc';

import {
  availableMethods,
  deviceLabelKey,
  deviceUnavailableKey,
  type LockMethod,
  quickUnlockWaiting,
} from './methods';

/** Rough password strength estimate (0-4) for user feedback only. */
export function passwordStrength(pw: string): number {
  if (pw.length < 8) return 0;
  let score = 0;
  if (pw.length >= 12) score++;
  if (pw.length >= 16) score++;
  if (/[a-z]/.test(pw) && /[A-Z]/.test(pw)) score++;
  if (/\d/.test(pw)) score++;
  if (/[^A-Za-z0-9]/.test(pw)) score++;
  return Math.min(4, score);
}

function Brand() {
  const { t } = useTranslation();
  return (
    <div className="mb-8 flex flex-col items-center text-center lg:items-start lg:text-left">
      <Logo className="mb-5 size-12" />
      {/* The name, then what it is, in one block of two tones. */}
      <h1 className="font-display text-[30px] leading-[1.15] sm:text-[34px]">Termwire</h1>
      <p className="font-display text-muted text-[30px] leading-[1.15] sm:text-[34px]">
        {t('lock.tagline')}
      </p>
    </div>
  );
}

/** Why the vault is safe, shown next to the unlock form on large screens. */
function Promises() {
  const { t } = useTranslation();
  const items = [
    {
      icon: <ShieldCheck />,
      title: t('lock.promiseEncryptedTitle'),
      body: t('lock.promiseEncrypted'),
    },
    {
      icon: <CloudOff />,
      title: t('lock.promiseServerlessTitle'),
      body: t('lock.promiseServerless'),
    },
    { icon: <RefreshCw />, title: t('lock.promiseSyncTitle'), body: t('lock.promiseSync') },
  ];
  return (
    <ul className="hidden flex-col gap-5 lg:flex">
      {items.map((i) => (
        <li key={i.title} className="flex gap-3.5">
          <span className="bg-text/[0.07] text-accent-text flex size-9 shrink-0 items-center justify-center rounded-[var(--radius-control)] [&>svg]:size-4">
            {i.icon}
          </span>
          <span>
            <span className="block text-[13.5px] font-semibold">{i.title}</span>
            <span className="text-muted mt-0.5 block text-[13px] leading-relaxed">{i.body}</span>
          </span>
        </li>
      ))}
    </ul>
  );
}

const panel =
  'bg-surface-1 glass border-glass-border flex flex-col gap-4 rounded-[14px] border p-5 shadow-[var(--shadow)] sm:p-6';

function RestoreOrPair({
  mode,
  onDone,
  onBack,
}: {
  mode: 'restore' | 'pair';
  onDone: (s: VaultStatus) => void;
  onBack: () => void;
}) {
  const { t } = useTranslation();
  const [name, setName] = useState(mode === 'pair' ? 'personal' : 'restored');
  const [secret, setSecret] = useState('');
  const [payload, setPayload] = useState('');
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pairing, setPairing] = useState<PairingEvent | null>(null);
  const run = async () => {
    setBusy(true);
    setError(null);
    setPairing(null);
    let last: PairingEvent | null = null;
    try {
      if (mode === 'restore') {
        const { open } = await import('@tauri-apps/plugin-dialog');
        const path = await open({
          filters: [{ name: 'Termwire vault', extensions: ['termwire'] }],
        });
        if (typeof path !== 'string') return;
        await commands.syncImportFile(path, secret, name);
      } else {
        await commands.syncAcceptPairing(
          payload,
          code,
          name,
          secret,
          pairingChannel((e) => {
            last = e;
            setPairing(e);
          }),
        );
      }
      setSecret('');
      onDone(await commands.vaultStatus());
    } catch (e) {
      setError(mode === 'pair' ? joinErrorMessage(e, t, last) : errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className={panel}>
      <h2 className="text-[16px] font-semibold">
        {mode === 'restore' ? t('lock.restoreTitle') : t('lock.pairTitle')}
      </h2>
      <p className="text-muted text-[13px]">
        {mode === 'restore' ? t('lock.restoreDescription') : t('lock.pairDescription')}
      </p>
      <Field label={t('lock.vaultName')}>
        {(id) => <Input id={id} value={name} onChange={(e) => setName(e.target.value)} />}
      </Field>
      {mode === 'pair' ? (
        <>
          <Field label={t('lock.pairPayload')} hint={t('lock.pairPayloadHint')}>
            {(id) => (
              <Input
                id={id}
                value={payload}
                onChange={(e) => setPayload(e.target.value)}
                placeholder="termwire-pair:2:…"
              />
            )}
          </Field>
          <Field label={t('sync.pairCode')}>
            {(id) => (
              <Input
                id={id}
                value={code}
                onChange={(e) => setCode(e.target.value.toUpperCase())}
                placeholder="XXXX-XXXX"
              />
            )}
          </Field>
        </>
      ) : null}
      <Field
        label={mode === 'restore' ? t('sync.filePassphrase') : t('lock.masterPassword')}
        error={error}
      >
        {(id) => (
          <PasswordInput id={id} value={secret} onChange={(e) => setSecret(e.target.value)} />
        )}
      </Field>
      {mode === 'pair' && busy ? <JoinStatus event={pairing} /> : null}
      <div className="flex gap-2">
        <Button variant="ghost" onClick={onBack}>
          {t('common.back')}
        </Button>
        <Button
          variant="accent"
          className="flex-1"
          loading={busy}
          disabled={!secret || !name || (mode === 'pair' && (!payload || !code))}
          onClick={() => void run()}
        >
          {mode === 'restore' ? t('lock.chooseBackup') : t('lock.pair')}
        </Button>
      </div>
    </div>
  );
}

/** The pre-unlock screens a caller can open directly (e.g. from the vault switcher). */
export type LockScreenStart = 'create' | 'restore' | 'pair';

const methodIcon: Record<LockMethod, ReactNode> = {
  autoUnlock: <LockOpen className="size-4" />,
  device: <Fingerprint className="size-4" />,
  pin: <Hash className="size-4" />,
  passkey: <Usb className="size-4" />,
  twoFactor: <ShieldCheck className="size-4" />,
  password: <KeyRound className="size-4" />,
  recoveryCode: <LifeBuoy className="size-4" />,
};

/** Unlocks the selected vault with the methods it has on this device. */
function UnlockForm({
  status,
  onChange,
}: {
  status: VaultStatus;
  onChange: (s: VaultStatus) => void;
}) {
  const { t } = useTranslation();
  const methods = availableMethods(status.methods);
  const caps = status.capabilities;
  const name = status.active ?? status.vaults[0] ?? '';
  const [chosen, setChosen] = useState<LockMethod | null>(null);
  const method = chosen && methods.includes(chosen) ? chosen : (methods[0] ?? null);
  const [password, setPassword] = useState('');
  const [pin, setPin] = useState('');
  const [keyPin, setKeyPin] = useState('');
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const label = (m: LockMethod) =>
    m === 'device'
      ? t('unlock.unlockWith', { method: t(deviceLabelKey(caps.device)) })
      : t(`unlock.method.${m}`);

  const unlock = async (request: UnlockRequest) => {
    setBusy(true);
    setError(null);
    try {
      const next = await commands.vaultUnlock(name, request);
      setPassword('');
      setPin('');
      setKeyPin('');
      setCode('');
      // Details are listed in Settings → Security.
      if (next.integrityIssues.length > 0) toast.warning(t('unlock.integrityWarning'));
      onChange(next);
    } catch (err) {
      setError(errorMessage(err));
      // A wiped PIN or a used attempt changes what the screen offers.
      await commands.vaultStatus().then(onChange, () => undefined);
    } finally {
      setBusy(false);
    }
  };

  const select = async (next: string) => {
    setError(null);
    setChosen(null);
    try {
      onChange(await commands.vaultSelect(next));
    } catch (err) {
      setError(errorMessage(err));
    }
  };

  const submit = (e: SubmitEvent) => {
    e.preventDefault();
    if (busy || !method) return;
    const keyPinOrNull = caps.passkeyNeedsPin && keyPin ? keyPin : null;
    switch (method) {
      case 'autoUnlock':
        void unlock({ method: 'autoUnlock' });
        break;
      case 'device':
        void unlock({ method: 'device' });
        break;
      case 'pin':
        void unlock({ method: 'pin', pin });
        break;
      case 'passkey':
        void unlock({ method: 'passkey', pin: keyPinOrNull });
        break;
      case 'twoFactor':
        void unlock({ method: 'twoFactor', password, pin: keyPinOrNull });
        break;
      case 'password':
        void unlock({ method: 'password', password });
        break;
      case 'recoveryCode':
        void unlock({ method: 'recoveryCode', code });
        break;
    }
  };

  const attemptsHint =
    status.methods.pinReady && status.methods.pinAttemptsLeft < 5
      ? t(status.methods.sessionPin ? 'unlock.sessionPinAttemptsLeft' : 'unlock.pinAttemptsLeft', {
          count: status.methods.pinAttemptsLeft,
        })
      : undefined;

  const keyPinField =
    caps.passkeyNeedsPin && (method === 'passkey' || method === 'twoFactor') ? (
      <Field label={t('unlock.keyPin')} hint={t('unlock.keyPinHint')}>
        {(id) => (
          <PasswordInput id={id} value={keyPin} onChange={(e) => setKeyPin(e.target.value)} />
        )}
      </Field>
    ) : null;

  const canSubmit =
    method === 'password' || method === 'twoFactor'
      ? password.length > 0
      : method === 'pin'
        ? pin.length >= 4
        : method === 'recoveryCode'
          ? code.replace(/[\s-]/g, '').length >= 20
          : method !== null;

  return (
    <form onSubmit={submit} className={panel}>
      <div className="flex items-center gap-3">
        <span className="bg-accent-soft text-accent-text flex size-9 items-center justify-center rounded-[var(--radius-control)]">
          <Lock className="size-[18px]" />
        </span>
        <div>
          <h2 className="text-[16px] leading-tight font-semibold">{t('lock.unlockTitle')}</h2>
          <p className="text-accent-text mt-0.5 font-mono text-[12px]">{name}</p>
        </div>
      </div>

      {status.vaults.length > 1 ? (
        <Field label={t('lock.vault')}>
          {(id) => (
            <Select id={id} value={name} onChange={(e) => void select(e.target.value)}>
              {status.vaults.map((v) => (
                <option key={v} value={v}>
                  {v}
                </option>
              ))}
            </Select>
          )}
        </Field>
      ) : null}

      {method === null ? (
        <p className="text-muted text-[13px]" role="alert">
          {error ?? t('unlock.noMethods')}
        </p>
      ) : null}

      {quickUnlockWaiting(status.methods) ? (
        <p className="text-subtle text-xs" role="note">
          {t('unlock.quickAfterUnlock', { device: t(deviceLabelKey(caps.device)) })}
        </p>
      ) : null}

      {method === 'password' || method === 'twoFactor' ? (
        <Field
          label={t('lock.masterPassword')}
          error={error}
          hint={method === 'twoFactor' ? t('unlock.twoFactorHint') : undefined}
        >
          {(id) => (
            <PasswordInput
              id={id}
              autoFocus
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              aria-invalid={Boolean(error)}
            />
          )}
        </Field>
      ) : null}

      {method === 'pin' ? (
        <Field
          label={t('unlock.pin')}
          error={error ? [error, attemptsHint].filter(Boolean).join(' · ') : undefined}
          hint={attemptsHint}
        >
          {(id) => (
            <PasswordInput
              id={id}
              autoFocus
              inputMode="numeric"
              value={pin}
              onChange={(e) => setPin(e.target.value)}
              aria-invalid={Boolean(error)}
            />
          )}
        </Field>
      ) : null}

      {method === 'recoveryCode' ? (
        <Field
          label={t('unlock.recoveryCode')}
          error={error}
          hint={t('unlock.recoveryCodeHint', { count: status.methods.recoveryCodes })}
        >
          {(id) => (
            <Input
              id={id}
              autoFocus
              className="font-mono uppercase"
              spellCheck={false}
              autoCapitalize="characters"
              autoComplete="off"
              placeholder="XXXX-XXXX-XXXX-XXXX-XXXX"
              value={code}
              onChange={(e) => setCode(e.target.value)}
              aria-invalid={Boolean(error)}
            />
          )}
        </Field>
      ) : null}

      {keyPinField}

      {(method === 'device' || method === 'passkey' || method === 'autoUnlock') && error ? (
        <p className="text-danger text-xs" role="alert">
          {error}
        </p>
      ) : null}

      {method !== null ? (
        <Button
          type="submit"
          variant="accent"
          size="lg"
          loading={busy}
          disabled={!canSubmit}
          autoFocus={method === 'device' || method === 'passkey' || method === 'autoUnlock'}
        >
          {methodIcon[method]}
          {method === 'password' || method === 'pin' || method === 'recoveryCode'
            ? t('lock.unlock')
            : label(method)}
        </Button>
      ) : null}

      {busy && (method === 'passkey' || method === 'twoFactor') ? (
        <p className="text-muted text-center text-xs" role="status">
          {t('unlock.touchKey')}
        </p>
      ) : null}

      {methods.filter((m) => m !== 'recoveryCode').length > 1 ||
      (method === 'recoveryCode' && methods.length > 1) ? (
        <div className="flex flex-col gap-1">
          <span className="text-subtle text-xs font-medium">{t('unlock.otherMethods')}</span>
          <div className="flex flex-wrap gap-1.5">
            {methods
              .filter((m) => m !== method && m !== 'recoveryCode')
              .map((m) => (
                <Button
                  key={m}
                  type="button"
                  size="sm"
                  variant="secondary"
                  onClick={() => {
                    setChosen(m);
                    setError(null);
                  }}
                >
                  {methodIcon[m]}
                  {m === 'device' ? t(deviceLabelKey(caps.device)) : t(`unlock.short.${m}`)}
                </Button>
              ))}
          </div>
        </div>
      ) : null}

      {methods.includes('recoveryCode') && method !== 'recoveryCode' ? (
        <button
          type="button"
          className="text-muted hover:text-text self-center text-[12.5px] font-semibold transition-colors"
          onClick={() => {
            setChosen('recoveryCode');
            setError(null);
          }}
        >
          {t('unlock.useRecoveryCode')}
        </button>
      ) : null}
    </form>
  );
}

/**
 * After unlocking with a recovery code: a new master password before anything else. With
 * two-factor unlock on, the new password replaces it (the security key may be lost).
 */
export function NewPasswordScreen({
  status,
  onChange,
}: {
  status: VaultStatus;
  onChange: (s: VaultStatus) => void;
}) {
  const { t } = useTranslation();
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const strength = passwordStrength(password);
  const ok = password.length >= 8 && password === confirm;

  const submit = async (e: SubmitEvent) => {
    e.preventDefault();
    if (!ok || busy) return;
    setBusy(true);
    setError(null);
    try {
      // Right after a recovery code: the code was the proof.
      const next = await commands.vaultSetPassword(password, null);
      setPassword('');
      setConfirm('');
      onChange(next);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="safe-top safe-bottom relative flex min-h-full items-center justify-center overflow-y-auto px-4 py-10">
      <form
        onSubmit={(e) => void submit(e)}
        className={`${panel} w-full max-w-sm`}
        aria-labelledby="new-password-title"
      >
        <div className="flex items-center gap-3">
          <span className="bg-accent-soft text-accent-text flex size-9 items-center justify-center rounded-[var(--radius-control)]">
            <LifeBuoy className="size-[18px]" />
          </span>
          <div>
            <h2 id="new-password-title" className="text-[16px] leading-tight font-semibold">
              {t('unlock.newPasswordTitle')}
            </h2>
            <p className="text-accent-text mt-0.5 font-mono text-[12px]">{status.active}</p>
          </div>
        </div>
        <p className="text-muted text-[13px]">
          {t('unlock.newPasswordDescription', { count: status.methods.recoveryCodes })}
        </p>
        {status.methods.twoFactor ? (
          <p className="text-warning text-[13px]">{t('unlock.newPasswordTwoFactor')}</p>
        ) : null}
        <Field label={t('lock.masterPassword')} hint={t('lock.passwordHint')}>
          {(id) => (
            <PasswordInput
              id={id}
              autoFocus
              autoComplete="new-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
          )}
        </Field>
        {password.length > 0 ? (
          <div className="flex gap-1" aria-label={t('lock.strength', { score: strength })}>
            {[0, 1, 2, 3].map((i) => (
              <div
                key={i}
                className={`h-1 flex-1 rounded-full ${i < strength ? (strength < 2 ? 'bg-danger' : strength < 3 ? 'bg-warning' : 'bg-success') : 'bg-surface-4'}`}
              />
            ))}
          </div>
        ) : null}
        <Field
          label={t('lock.confirmPassword')}
          error={
            error ?? (confirm.length > 0 && confirm !== password ? t('lock.mismatch') : undefined)
          }
        >
          {(id) => (
            <PasswordInput
              id={id}
              autoComplete="new-password"
              value={confirm}
              onChange={(e) => setConfirm(e.target.value)}
            />
          )}
        </Field>
        <Button type="submit" variant="accent" size="lg" loading={busy} disabled={!ok}>
          <KeyRound className="size-4" />
          {t('unlock.setNewPassword')}
        </Button>
      </form>
    </div>
  );
}

/** Creates a new vault: master password and/or device unlock. */
function CreateForm({
  status,
  onChange,
}: {
  status: VaultStatus;
  onChange: (s: VaultStatus) => void;
}) {
  const { t } = useTranslation();
  const caps = status.capabilities;
  const [name, setName] = useState(status.vaults.length === 0 ? 'personal' : '');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [device, setDevice] = useState(caps.deviceAvailable);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const strength = passwordStrength(password);
  const taken = status.vaults.includes(name);
  const canCreate =
    /^[A-Za-z0-9_-]{1,64}$/.test(name) &&
    !taken &&
    (password.length === 0
      ? // A key-store device key alone would leave the vault on one prompt-less entry.
        device && caps.device !== 'keyStore'
      : password.length >= 8 && password === confirm);

  const submit = async (e: SubmitEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const next = await commands.vaultCreate({
        name,
        password: password || null,
        deviceUnlock: device,
      });
      setPassword('');
      setConfirm('');
      onChange(next);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const deviceName = t(deviceLabelKey(caps.device));
  return (
    <form onSubmit={(e) => void submit(e)} className={panel}>
      <div className="flex items-center gap-3">
        <span className="bg-accent-soft text-accent-text flex size-9 items-center justify-center rounded-[var(--radius-control)]">
          <ShieldCheck className="size-[18px]" />
        </span>
        <h2 className="text-[16px] leading-tight font-semibold">{t('lock.createTitle')}</h2>
      </div>
      <p className="text-muted text-[13px]">{t('lock.createDescription')}</p>
      <Field
        label={t('lock.vaultName')}
        hint={t('lock.vaultNameHint')}
        error={taken ? t('vaults.nameTaken') : undefined}
      >
        {(id) => <Input id={id} value={name} onChange={(e) => setName(e.target.value)} />}
      </Field>
      <Field label={t('lock.masterPassword')} error={error} hint={t('lock.passwordHint')}>
        {(id) => (
          <PasswordInput
            id={id}
            autoFocus
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            aria-invalid={Boolean(error)}
          />
        )}
      </Field>
      {password.length > 0 ? (
        <>
          <div className="flex gap-1" aria-label={t('lock.strength', { score: strength })}>
            {[0, 1, 2, 3].map((i) => (
              <div
                key={i}
                className={`h-1 flex-1 rounded-full ${i < strength ? (strength < 2 ? 'bg-danger' : strength < 3 ? 'bg-warning' : 'bg-success') : 'bg-surface-4'}`}
              />
            ))}
          </div>
          <Field
            label={t('lock.confirmPassword')}
            error={confirm && confirm !== password ? t('lock.mismatch') : undefined}
          >
            {(id) => (
              <PasswordInput id={id} value={confirm} onChange={(e) => setConfirm(e.target.value)} />
            )}
          </Field>
        </>
      ) : null}
      <div className="flex items-start justify-between gap-3">
        <span>
          <span className="block text-[13px]">
            {t('unlock.unlockWith', { method: deviceName })}
          </span>
          <span className="text-subtle block text-xs">
            {caps.deviceAvailable
              ? t(`unlock.deviceHint.${caps.device}`)
              : t(deviceUnavailableKey(caps.deviceUnavailable), { method: deviceName })}
          </span>
        </span>
        <Switch
          checked={device}
          disabled={!caps.deviceAvailable}
          onCheckedChange={setDevice}
          label={t('unlock.unlockWith', { method: deviceName })}
        />
      </div>
      <Button type="submit" variant="accent" size="lg" loading={busy} disabled={!canCreate}>
        <KeyRound className="size-4" />
        {t('lock.create')}
      </Button>
    </form>
  );
}

export function LockScreen({
  status,
  onChange,
  start,
}: {
  status: VaultStatus;
  onChange: (s: VaultStatus) => void;
  /** Open the create, restore or pairing screen first. */
  start?: LockScreenStart | null;
}) {
  const { t } = useTranslation();
  const creating = status.vaults.length === 0;
  const [mode, setMode] = useState<'unlock' | 'create'>(
    creating || start === 'create' ? 'create' : 'unlock',
  );
  const [extra, setExtra] = useState<'restore' | 'pair' | null>(
    start === 'restore' || start === 'pair' ? start : null,
  );

  return (
    <div className="safe-top safe-bottom relative flex min-h-full items-center justify-center overflow-y-auto px-4 py-10">
      <div className="relative grid w-full max-w-sm items-center gap-14 lg:max-w-[920px] lg:grid-cols-[1fr_400px]">
        {/* What lies straight on the background (not on the form's panel) gets its halo. */}
        <div className="on-backdrop">
          <Brand />
          <Promises />
        </div>
        <div>
          {extra ? (
            <RestoreOrPair mode={extra} onDone={onChange} onBack={() => setExtra(null)} />
          ) : mode === 'create' ? (
            <>
              <CreateForm status={status} onChange={onChange} />
              {creating ? (
                // A second device needs the same vault, not a new one: two vaults never merge.
                <p className="text-muted on-backdrop mt-4 text-center text-[13px] text-pretty">
                  {t('lock.otherDeviceHint')}{' '}
                  <button
                    type="button"
                    className="text-accent-text font-medium hover:underline"
                    onClick={() => setExtra('pair')}
                  >
                    {t('lock.otherDevicePair')}
                  </button>
                </p>
              ) : null}
            </>
          ) : (
            <UnlockForm status={status} onChange={onChange} />
          )}
          <div className="on-backdrop mt-5 text-center">
            <button
              type="button"
              className="text-accent-text text-[13px] font-medium hover:underline"
              onClick={() => {
                setExtra(null);
                setMode(mode === 'create' ? 'unlock' : 'create');
              }}
              hidden={creating}
            >
              {mode === 'create' ? t('lock.haveVault') : t('lock.newVault')}
            </button>
            <div className="text-muted mt-3 flex items-center justify-center gap-3 text-[13px]">
              <button
                type="button"
                className="hover:text-text transition-colors"
                onClick={() => setExtra('restore')}
              >
                {t('lock.restore')}
              </button>
              <span className="text-subtle" aria-hidden>
                ·
              </span>
              <button
                type="button"
                className="hover:text-text transition-colors"
                onClick={() => setExtra('pair')}
              >
                {t('lock.pairDevice')}
              </button>
            </div>
          </div>
          {/* Muted, not faint: on a background picture only body, muted and accent text are
              kept readable (appearance/model.ts, readableTexts). */}
          <p className="text-muted on-backdrop mt-6 text-center text-xs text-pretty lg:hidden">
            {t('lock.serverless')}
          </p>
        </div>
      </div>
    </div>
  );
}
