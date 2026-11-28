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
import { Field, Input } from '@/components/ui/input';
import { Dialog } from '@/components/ui/overlay';
import { commands, errorMessage, type VaultStatus } from '@/lib/ipc';

import { ProofFields, useProof } from './Proof';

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
  const proof = useProof(status);
  const [typed, setTyped] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { request } = proof;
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
        <ProofFields
          proof={proof}
          recoveryHint={t('vaults.deleteRecoveryHint')}
          prompted={t('vaults.deletePrompted')}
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
