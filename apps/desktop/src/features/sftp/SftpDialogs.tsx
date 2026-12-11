// SPDX-License-Identifier: GPL-3.0-or-later
/** Promise-based confirmation dialogs of the file browser (delete, name conflicts). */
import { useTranslation } from 'react-i18next';
import { create } from 'zustand';

import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/overlay';

export type ConflictChoice = 'overwrite' | 'keepBoth' | 'skip';

type Request =
  | {
      kind: 'conflict';
      names: string[];
      total: number;
      dir: string;
      allowOverwrite: boolean;
      resolve: (c: ConflictChoice | null) => void;
    }
  | { kind: 'delete'; names: string[]; resolve: (ok: boolean) => void };

const useDialogs = create<{ req: Request | null }>()(() => ({ req: null }));

function cancelPending() {
  const r = useDialogs.getState().req;
  if (r?.kind === 'delete') r.resolve(false);
  else r?.resolve(null);
}

/**
 * Asks what to do with `names` that already exist in `dir`. Resolves `null` when cancelled.
 * Moves cannot overwrite (`allowOverwrite: false`).
 */
export function askConflict(
  names: string[],
  total: number,
  dir: string,
  allowOverwrite: boolean,
): Promise<ConflictChoice | null> {
  return new Promise((resolve) => {
    cancelPending();
    useDialogs.setState({
      req: { kind: 'conflict', names, total, dir, allowOverwrite, resolve },
    });
  });
}

/** Asks once before deleting `names`. */
export function askDelete(names: string[]): Promise<boolean> {
  return new Promise((resolve) => {
    cancelPending();
    useDialogs.setState({ req: { kind: 'delete', names, resolve } });
  });
}

const SHOWN = 6;

function NameList({ names }: { names: string[] }) {
  const { t } = useTranslation();
  return (
    <ul className="bg-surface-2 space-y-0.5 rounded-[var(--radius-control)] px-3 py-2 font-mono text-[12px]">
      {names.slice(0, SHOWN).map((n) => (
        <li key={n} className="truncate">
          {n}
        </li>
      ))}
      {names.length > SHOWN ? (
        <li className="text-subtle font-sans">
          {t('sftp.andMore', { count: names.length - SHOWN })}
        </li>
      ) : null}
    </ul>
  );
}

export function SftpDialogs() {
  const { t } = useTranslation();
  const req = useDialogs((s) => s.req);
  const close = (value: ConflictChoice | boolean | null) => {
    if (!req) return;
    useDialogs.setState({ req: null });
    if (req.kind === 'delete') req.resolve(value === true);
    else req.resolve(typeof value === 'string' ? value : null);
  };
  if (!req) return null;
  if (req.kind === 'delete') {
    return (
      <Dialog
        open
        onOpenChange={(o) => (o ? undefined : close(false))}
        title={t('sftp.deleteTitle', { count: req.names.length })}
        description={t('sftp.confirmDelete', { count: req.names.length })}
        footer={
          <>
            <Button variant="ghost" onClick={() => close(false)}>
              {t('common.cancel')}
            </Button>
            <Button variant="danger" autoFocus onClick={() => close(true)}>
              {t('common.delete')}
            </Button>
          </>
        }
      >
        <NameList names={req.names} />
      </Dialog>
    );
  }
  return (
    <Dialog
      open
      onOpenChange={(o) => (o ? undefined : close(null))}
      title={t('sftp.conflictTitle', { count: req.names.length })}
      description={t('sftp.conflictHint')}
      footer={
        <>
          <Button variant="ghost" onClick={() => close(null)}>
            {t('common.cancel')}
          </Button>
          <Button variant="secondary" onClick={() => close('skip')}>
            {t('sftp.conflictSkip')}
          </Button>
          {req.allowOverwrite ? (
            <Button variant="secondary" onClick={() => close('overwrite')}>
              {t('sftp.conflictOverwrite')}
            </Button>
          ) : null}
          <Button variant="primary" autoFocus onClick={() => close('keepBoth')}>
            {t('sftp.conflictKeepBoth')}
          </Button>
        </>
      }
    >
      <p className="text-muted mb-2 truncate font-mono text-[12px]">{req.dir}</p>
      <NameList names={req.names} />
    </Dialog>
  );
}
