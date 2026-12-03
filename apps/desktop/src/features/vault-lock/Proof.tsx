// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Proof that the user can open the vault (any of its unlock methods), which the core checks
 * before it deletes the vault or changes how it is unlocked.
 */
import { type ReactNode, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { Button } from '@/components/ui/button';
import { Select } from '@/components/ui/controls';
import { Field, Input, PasswordInput } from '@/components/ui/input';
import { Dialog } from '@/components/ui/overlay';
import { errorMessage, type UnlockRequest, type VaultStatus } from '@/lib/ipc';

import { availableMethods, deviceLabelKey, type LockMethod } from './methods';

export type Proof = ReturnType<typeof useProof>;

/** The state of the proof fields and the request they make up (`null` while incomplete). */
export function useProof(status: VaultStatus) {
  const caps = status.capabilities;
  // Auto-unlock reopens a vault without asking anything, and so does device unlock through the
  // system key store: neither counts as proof.
  const methods = availableMethods(status.methods).filter(
    (m) => m !== 'autoUnlock' && !(m === 'device' && caps.device === 'keyStore'),
  );
  const [method, setMethod] = useState<LockMethod | undefined>(methods[0]);
  const [password, setPassword] = useState('');
  const [pin, setPin] = useState('');
  const [keyPin, setKeyPin] = useState('');
  const [code, setCode] = useState('');

  const keyPinOrNull = caps.passkeyNeedsPin && keyPin ? keyPin : null;
  const request: UnlockRequest | null = (() => {
    switch (method) {
      case 'password':
        return password ? { method: 'password', password } : null;
      case 'twoFactor':
        return password ? { method: 'twoFactor', password, pin: keyPinOrNull } : null;
      case 'device':
        return { method: 'device' };
      case 'passkey':
        return { method: 'passkey', pin: keyPinOrNull };
      case 'pin':
        return pin.length >= 4 ? { method: 'pin', pin } : null;
      case 'recoveryCode':
        return code.replace(/[\s-]/g, '').length >= 20 ? { method: 'recoveryCode', code } : null;
      default:
        return null;
    }
  })();

  return {
    status,
    methods,
    method,
    setMethod,
    password,
    setPassword,
    pin,
    setPin,
    keyPin,
    setKeyPin,
    code,
    setCode,
    request,
  };
}

/** The method picker and its inputs. */
export function ProofFields({
  proof,
  recoveryHint,
  prompted,
  autoFocus,
  onEdit,
}: {
  proof: Proof;
  /** Shown under the recovery code field. */
  recoveryHint: string;
  /** Shown for methods that prompt (Windows Hello, Touch ID, a security key). */
  prompted: string;
  autoFocus?: boolean;
  onEdit?: () => void;
}) {
  const { t } = useTranslation();
  const caps = proof.status.capabilities;
  const { method } = proof;
  const methodLabel = (m: LockMethod) =>
    m === 'device' ? t(deviceLabelKey(caps.device)) : t(`unlock.short.${m}`);

  return (
    <>
      {proof.methods.length > 1 ? (
        <Field label={t('vaults.deleteProve')}>
          {(id) => (
            <Select
              id={id}
              value={method}
              onChange={(e) => {
                proof.setMethod(e.target.value as LockMethod);
                onEdit?.();
              }}
            >
              {proof.methods.map((m) => (
                <option key={m} value={m}>
                  {methodLabel(m)}
                </option>
              ))}
            </Select>
          )}
        </Field>
      ) : null}
      {method === 'password' || method === 'twoFactor' ? (
        <Field label={t('lock.masterPassword')}>
          {(id) => (
            <PasswordInput
              id={id}
              autoFocus={autoFocus}
              autoComplete="current-password"
              value={proof.password}
              onChange={(e) => proof.setPassword(e.target.value)}
            />
          )}
        </Field>
      ) : null}
      {method === 'pin' ? (
        <Field label={t('unlock.pin')}>
          {(id) => (
            <PasswordInput
              id={id}
              autoFocus={autoFocus}
              inputMode="numeric"
              value={proof.pin}
              onChange={(e) => proof.setPin(e.target.value)}
            />
          )}
        </Field>
      ) : null}
      {method === 'recoveryCode' ? (
        <Field label={t('unlock.recoveryCode')} hint={recoveryHint}>
          {(id) => (
            <Input
              id={id}
              autoFocus={autoFocus}
              className="font-mono uppercase"
              autoComplete="off"
              spellCheck={false}
              value={proof.code}
              onChange={(e) => proof.setCode(e.target.value)}
            />
          )}
        </Field>
      ) : null}
      {caps.passkeyNeedsPin && (method === 'passkey' || method === 'twoFactor') ? (
        <Field label={t('unlock.keyPin')} hint={t('unlock.keyPinHint')}>
          {(id) => (
            <PasswordInput
              id={id}
              value={proof.keyPin}
              onChange={(e) => proof.setKeyPin(e.target.value)}
            />
          )}
        </Field>
      ) : null}
      {method === 'device' || method === 'passkey' ? (
        <p className="text-muted text-xs">{prompted}</p>
      ) : null}
    </>
  );
}

/**
 * Asks for proof before a change to the unlock methods, then runs `onConfirm` with it. Stays
 * open with the error if the core rejects the proof.
 */
export function ProofDialog({
  status,
  title,
  description,
  confirm,
  onConfirm,
  onClose,
}: {
  status: VaultStatus;
  title: string;
  description: ReactNode;
  confirm: string;
  onConfirm: (proof: UnlockRequest) => Promise<void>;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const proof = useProof(status);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const ready = proof.request !== null && !busy;

  const submit = async () => {
    if (!proof.request) return;
    setBusy(true);
    setError(null);
    try {
      await onConfirm(proof.request);
      onClose();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open
      onOpenChange={(o) => (o || busy ? undefined : onClose())}
      title={title}
      description={description}
      footer={
        <>
          <Button variant="ghost" disabled={busy} onClick={onClose}>
            {t('common.cancel')}
          </Button>
          <Button variant="primary" loading={busy} disabled={!ready} onClick={() => void submit()}>
            {confirm}
          </Button>
        </>
      }
    >
      <form
        className="grid gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          if (ready) void submit();
        }}
      >
        <ProofFields
          proof={proof}
          autoFocus
          recoveryHint={t('unlock.proveRecoveryHint')}
          prompted={t('unlock.provePrompted', { action: confirm })}
          onEdit={() => setError(null)}
        />
        {error ? (
          <p className="text-danger text-xs" role="alert">
            {error}
          </p>
        ) : null}
        <button type="submit" hidden />
      </form>
    </Dialog>
  );
}
