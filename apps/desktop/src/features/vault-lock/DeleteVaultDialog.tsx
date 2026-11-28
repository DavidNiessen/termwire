// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Deletes the open vault from this device. Two checks: the vault's name typed out, and proof
 * that the user can open it (any of its unlock methods), which the core verifies on its own
 * handle of the file before anything is removed.
 */
import { Trash2 } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';

import { Button } from '@/components/ui/button';
import { Select } from '@/components/ui/controls';
import { Field, Input, PasswordInput } from '@/components/ui/input';
import { Dialog } from '@/components/ui/overlay';
import { commands, errorMessage, type UnlockRequest, type VaultStatus } from '@/lib/ipc';

import { availableMethods, deviceLabelKey, type LockMethod } from './methods';

export function DeleteVaultDialog({
  status,
  onStatus,
  onClose,
}: {
  status: VaultStatus;
  onStatus: (s: VaultStatus) => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const name = status.active ?? '';
  const methods = availableMethods(status.methods);
  const caps = status.capabilities;
  const [method, setMethod] = useState<LockMethod | undefined>(methods[0]);
  const [typed, setTyped] = useState('');
  const [password, setPassword] = useState('');
  const [pin, setPin] = useState('');
  const [keyPin, setKeyPin] = useState('');
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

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
  const ready = typed === name && request !== null && !busy;

  const remove = async () => {
    if (!request || typed !== name) return;
    setBusy(true);
    setError(null);
    try {
      const next = await commands.vaultDelete(name, request);
      toast.success(t('vaults.deleted', { name }));
      onClose();
      onStatus(next);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const methodLabel = (m: LockMethod) =>
    m === 'device' ? t(deviceLabelKey(caps.device)) : t(`unlock.short.${m}`);

  return (
    <Dialog
      open
      onOpenChange={(o) => (o || busy ? undefined : onClose())}
      title={t('vaults.deleteTitle', { name })}
      description={t('vaults.deleteDescription')}
      footer={
        <>
          <Button variant="ghost" disabled={busy} onClick={onClose}>
            {t('common.cancel')}
          </Button>
          <Button variant="danger" loading={busy} disabled={!ready} onClick={() => void remove()}>
            <Trash2 className="size-4" />
            {t('vaults.delete')}
          </Button>
        </>
      }
    >
      <form
        className="grid gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          if (ready) void remove();
        }}
      >
        <Field label={t('vaults.deleteTypeName', { name })}>
          {(id) => (
            <Input
              id={id}
              autoFocus
              autoComplete="off"
              spellCheck={false}
              className="font-mono"
              value={typed}
              onChange={(e) => setTyped(e.target.value)}
            />
          )}
        </Field>
        {methods.length > 1 ? (
          <Field label={t('vaults.deleteProve')}>
            {(id) => (
              <Select
                id={id}
                value={method}
                onChange={(e) => {
                  setMethod(e.target.value as LockMethod);
                  setError(null);
                }}
              >
                {methods.map((m) => (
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
                autoComplete="current-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
              />
            )}
          </Field>
        ) : null}
        {method === 'pin' ? (
          <Field label={t('unlock.pin')}>
            {(id) => (
              <PasswordInput
                id={id}
                inputMode="numeric"
                value={pin}
                onChange={(e) => setPin(e.target.value)}
              />
            )}
          </Field>
        ) : null}
        {method === 'recoveryCode' ? (
          <Field label={t('unlock.recoveryCode')} hint={t('vaults.deleteRecoveryHint')}>
            {(id) => (
              <Input
                id={id}
                className="font-mono uppercase"
                autoComplete="off"
                spellCheck={false}
                value={code}
                onChange={(e) => setCode(e.target.value)}
              />
            )}
          </Field>
        ) : null}
        {caps.passkeyNeedsPin && (method === 'passkey' || method === 'twoFactor') ? (
          <Field label={t('unlock.keyPin')} hint={t('unlock.keyPinHint')}>
            {(id) => (
              <PasswordInput id={id} value={keyPin} onChange={(e) => setKeyPin(e.target.value)} />
            )}
          </Field>
        ) : null}
        {method === 'device' || method === 'passkey' ? (
          <p className="text-muted text-xs">{t('vaults.deletePrompted')}</p>
        ) : null}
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
