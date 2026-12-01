// SPDX-License-Identifier: GPL-3.0-or-later
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Cloud,
  Download,
  FolderSync,
  GitBranch,
  QrCode,
  RefreshCw,
  Server,
  Trash2,
  Upload,
} from 'lucide-react';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';

import { askText } from '@/components/ask';
import { Button } from '@/components/ui/button';
import { Badge, Select, Spinner } from '@/components/ui/controls';
import { Field, Input, PasswordInput } from '@/components/ui/input';
import { Card } from '@/components/ui/misc';
import { Dialog } from '@/components/ui/overlay';
import {
  commands,
  errorMessage,
  type Credential,
  type PairingEndReason,
  type PairingInfo,
  type SyncTargetConfig,
  type UnlockRequest,
  type VaultStatus,
} from '@/lib/ipc';
import { EMPTY } from '@/lib/empty';
import { usePlatform } from '@/lib/platform';
import { useIdentities, useKeys } from '@/lib/queries';

import { ProofFields, useProof } from '../vault-lock/Proof';
import { PairingProgress, pairingChannel, pairingPercent } from './pairing';

type Kind = SyncTargetConfig['type'];

/** Dedicated branch for sync data, so the user's own branches are never written. */
const GIT_BRANCH = 'termwire-sync';

/** `identity:<id>` / `key:<id>` from the authentication picker; empty for the SSH agent. */
function gitCredential(choice: string): Credential | null {
  const [kind, id] = choice.split(':');
  if (!id) return null;
  return kind === 'identity'
    ? { type: 'identity', id }
    : { type: 'inline', username: null, password: null, keys: [id] };
}

function AddTargetDialog({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const [kind, setKind] = useState<Kind>('folder');
  const [label, setLabel] = useState('');
  const [path, setPath] = useState('');
  const [url, setUrl] = useState('');
  const [user, setUser] = useState('');
  const [secret, setSecret] = useState('');
  const [bucket, setBucket] = useState('');
  const [region, setRegion] = useState('us-east-1');
  const [prefix, setPrefix] = useState('termwire');
  const [branch, setBranch] = useState(GIT_BRANCH);
  const [auth, setAuth] = useState('');
  const [busy, setBusy] = useState(false);
  const identities = useIdentities().data ?? EMPTY;
  const keys = useKeys().data ?? EMPTY;
  const mobile = usePlatform().mobile;

  const build = (): SyncTargetConfig => {
    switch (kind) {
      case 'folder':
        return { type: 'folder', path };
      case 'webdav':
        return { type: 'webdav', url, username: user };
      case 's3':
        return { type: 's3', endpoint: url || null, bucket, region, prefix, accessKeyId: user };
      case 'git':
        return {
          type: 'git',
          remote: url.trim(),
          branch: branch.trim() || GIT_BRANCH,
          credential: gitCredential(auth),
        };
    }
  };

  const pickFolder = async () => {
    const { open } = await import('@tauri-apps/plugin-dialog');
    const p = await open({ directory: true });
    if (typeof p === 'string') setPath(p);
  };

  const submit = async () => {
    setBusy(true);
    try {
      await commands.syncAddTarget(label || kind, build(), secret || null);
      await qc.invalidateQueries({ queryKey: ['syncTargets'] });
      onClose();
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open
      onOpenChange={(o) => {
        if (!o) onClose();
      }}
      title={t('sync.addTarget')}
      description={t('sync.addTargetDescription')}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {t('common.cancel')}
          </Button>
          <Button variant="primary" loading={busy} onClick={() => void submit()}>
            {t('sync.connect')}
          </Button>
        </>
      }
    >
      <div className="grid gap-3">
        <Field label={t('sync.type')}>
          {(id) => (
            <Select id={id} value={kind} onChange={(e) => setKind(e.target.value as Kind)}>
              <option value="folder">{t('sync.folder')}</option>
              <option value="webdav">WebDAV (Nextcloud, ownCloud…)</option>
              <option value="s3">S3 (AWS, R2, MinIO, B2…)</option>
              <option value="git">{t('sync.git')}</option>
            </Select>
          )}
        </Field>
        <Field label={t('forwarding.label')}>
          {(id) => <Input id={id} value={label} onChange={(e) => setLabel(e.target.value)} />}
        </Field>
        {kind === 'folder' ? (
          <Field label={t('sync.folderPath')} hint={t('sync.folderHint')}>
            {(id) => (
              <div className="flex gap-2">
                <Input id={id} value={path} onChange={(e) => setPath(e.target.value)} />
                <Button onClick={() => void pickFolder()}>{t('sync.browse')}</Button>
              </div>
            )}
          </Field>
        ) : (
          <Field
            label={
              kind === 'git' ? t('sync.gitRemote') : kind === 's3' ? t('sync.endpoint') : 'URL'
            }
            hint={kind === 'git' ? t('sync.gitRemoteHint') : undefined}
          >
            {(id) => (
              <Input
                id={id}
                value={url}
                placeholder={
                  kind === 'git'
                    ? 'git@github.com:me/vault.git'
                    : kind === 's3'
                      ? 'https://s3.amazonaws.com'
                      : 'https://cloud.example.com/remote.php/dav/files/me/'
                }
                onChange={(e) => setUrl(e.target.value)}
              />
            )}
          </Field>
        )}
        {kind === 's3' ? (
          <div className="grid grid-cols-3 gap-2">
            <Field label={t('sync.bucket')}>
              {(id) => <Input id={id} value={bucket} onChange={(e) => setBucket(e.target.value)} />}
            </Field>
            <Field label={t('sync.region')}>
              {(id) => <Input id={id} value={region} onChange={(e) => setRegion(e.target.value)} />}
            </Field>
            <Field label={t('sync.prefix')}>
              {(id) => <Input id={id} value={prefix} onChange={(e) => setPrefix(e.target.value)} />}
            </Field>
          </div>
        ) : null}
        {kind === 'git' ? (
          <>
            <Field label={t('sync.gitAuth')} hint={t('sync.gitAuthHint')}>
              {(id) => (
                <Select id={id} value={auth} onChange={(e) => setAuth(e.target.value)}>
                  <option value="">
                    {mobile ? t('sync.gitAuthNone') : t('sync.gitAuthAgent')}
                  </option>
                  {identities.length > 0 ? (
                    <optgroup label={t('sync.gitIdentities')}>
                      {identities.map((i) => (
                        <option key={i.id} value={`identity:${i.id}`}>
                          {i.label} ({i.username})
                        </option>
                      ))}
                    </optgroup>
                  ) : null}
                  {keys.length > 0 ? (
                    <optgroup label={t('sync.gitKeys')}>
                      {keys.map((k) => (
                        <option key={k.id} value={`key:${k.id}`}>
                          {k.label}
                        </option>
                      ))}
                    </optgroup>
                  ) : null}
                </Select>
              )}
            </Field>
            <Field label={t('sync.gitBranch')} hint={t('sync.gitBranchHint')}>
              {(id) => (
                <Input
                  id={id}
                  value={branch}
                  placeholder={GIT_BRANCH}
                  onChange={(e) => setBranch(e.target.value)}
                />
              )}
            </Field>
            <p className="text-subtle text-xs">{t('sync.gitHostKeyNote')}</p>
          </>
        ) : null}
        {kind === 'webdav' || kind === 's3' ? (
          <div className="grid grid-cols-2 gap-2">
            <Field label={kind === 's3' ? t('sync.accessKey') : t('hosts.username')}>
              {(id) => <Input id={id} value={user} onChange={(e) => setUser(e.target.value)} />}
            </Field>
            <Field label={kind === 's3' ? t('sync.secretKey') : t('hosts.password')}>
              {(id) => (
                <PasswordInput id={id} value={secret} onChange={(e) => setSecret(e.target.value)} />
              )}
            </Field>
          </div>
        ) : null}
        <p className="text-subtle text-xs">{t('sync.e2eNote')}</p>
      </div>
    </Dialog>
  );
}

function PassphraseDialog({
  mode,
  status,
  onClose,
}: {
  mode: 'export' | 'import';
  status: VaultStatus;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const [pw, setPw] = useState('');
  const [busy, setBusy] = useState(false);
  // An export carries the vault key: the core asks for proof that the user can open the vault.
  const proof = useProof(status);
  const run = async () => {
    setBusy(true);
    try {
      if (mode === 'export') {
        if (!proof.request) return;
        // The core asks for the destination in the native save dialog.
        if (await commands.syncExportFile(pw, t('sync.exportTitle'), proof.request)) {
          toast.success(t('sync.exported'));
        }
      } else {
        const dialog = await import('@tauri-apps/plugin-dialog');
        const path = await dialog.open({
          filters: [{ name: 'Termwire vault', extensions: ['termwire'] }],
        });
        if (typeof path === 'string') {
          const name =
            (await askText({
              title: t('sync.importTitle'),
              label: t('sync.importName'),
              initial: 'restored',
            })) ?? '';
          if (!name) return;
          const n = await commands.syncImportFile(path, pw, name);
          toast.success(t('sync.importedOps', { count: n }));
        }
      }
      onClose();
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog
      open
      onOpenChange={(o) => {
        if (!o) onClose();
      }}
      title={mode === 'export' ? t('sync.exportTitle') : t('sync.importTitle')}
      description={mode === 'export' ? t('sync.exportDescription') : t('sync.importDescription')}
      footer={
        <Button
          variant="primary"
          loading={busy}
          disabled={mode === 'export' ? pw.length < 8 || !proof.request : pw.length === 0}
          onClick={() => void run()}
        >
          {mode === 'export' ? t('sync.export') : t('sync.import')}
        </Button>
      }
    >
      <Field
        label={t('sync.filePassphrase')}
        hint={mode === 'export' ? t('sync.filePassphraseHint') : undefined}
      >
        {(id) => (
          <PasswordInput id={id} autoFocus value={pw} onChange={(e) => setPw(e.target.value)} />
        )}
      </Field>
      {mode === 'export' ? (
        <div className="mt-3 grid gap-3">
          <p className="text-muted text-xs">{t('sync.exportProve')}</p>
          <ProofFields
            proof={proof}
            recoveryHint={t('unlock.proveRecoveryHint')}
            prompted={t('unlock.provePrompted', { action: t('sync.export') })}
          />
        </div>
      ) : null}
    </Dialog>
  );
}

type OfferState =
  | { phase: 'waiting'; wrong: number | null }
  | { phase: 'sending'; percent: number }
  | { phase: 'done'; items: number }
  | { phase: 'ended'; reason: PairingEndReason; message: string };

/** One pairing offer; remounted (with a new code) for "Start again". */
function OfferPanel({
  proof,
  onRestart,
  onClose,
}: {
  /** Proof that the user can open the vault: the paired device receives its key. */
  proof: UnlockRequest;
  onRestart: () => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const [info, setInfo] = useState<PairingInfo | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [state, setState] = useState<OfferState>({ phase: 'waiting', wrong: null });

  // One offer per mount; unmounting (closing the dialog) closes the listener.
  useEffect(() => {
    let active = true;
    let id: string | null = null;
    const channel = pairingChannel((e) => {
      if (!active) return;
      switch (e.type) {
        case 'wrongCode':
          setState({ phase: 'waiting', wrong: e.remaining });
          break;
        case 'authenticated':
          setState({ phase: 'sending', percent: 0 });
          break;
        case 'progress':
          setState({ phase: 'sending', percent: pairingPercent(e.done, e.total) });
          break;
        case 'done':
          setState({ phase: 'done', items: e.items });
          break;
        case 'ended':
          setState({ phase: 'ended', reason: e.reason, message: e.message });
          break;
        default:
          break;
      }
    });
    commands.syncStartPairing(channel, proof).then(
      (i) => {
        id = i.id;
        if (active) setInfo(i);
        else void commands.syncCancelPairing(i.id);
      },
      (e: unknown) => {
        if (active) setError(errorMessage(e));
      },
    );
    return () => {
      active = false;
      if (id) void commands.syncCancelPairing(id);
    };
    // One offer per mount: a new proof remounts the panel.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const finished = state.phase === 'done' || state.phase === 'ended';
  const action =
    state.phase === 'ended' || error ? (
      <Button variant="primary" onClick={onRestart}>
        <RefreshCw className="size-4" />
        {t('sync.pairRestart')}
      </Button>
    ) : state.phase === 'done' ? (
      <Button variant="primary" onClick={onClose}>
        {t('common.close')}
      </Button>
    ) : null;
  return (
    <>
      {error ? (
        <p className="text-danger text-[13px]">{error}</p>
      ) : !info ? (
        <p className="text-muted text-[13px]">{t('common.loading')}</p>
      ) : (
        <div className="flex flex-col items-center gap-4">
          {!finished && state.phase !== 'sending' ? (
            <>
              {info.qrSvg ? (
                <img
                  alt={t('sync.pairQr')}
                  className="size-56 rounded-xl bg-white p-3"
                  src={`data:image/svg+xml;base64,${btoa(info.qrSvg)}`}
                />
              ) : (
                <p className="text-muted text-center text-[13px]">{t('sync.pairNoQr')}</p>
              )}
              <div className="text-center">
                <p className="text-muted text-xs">{t('sync.pairCode')}</p>
                <p className="selectable font-mono text-2xl tracking-[0.3em]">{info.code}</p>
                <p className="text-subtle mt-1 text-xs">{t('sync.pairExpires')}</p>
                <button
                  type="button"
                  className="text-accent-text mt-2 text-xs"
                  onClick={() => {
                    void navigator.clipboard.writeText(info.payload);
                    toast.success(t('sync.payloadCopied'));
                  }}
                >
                  {t('sync.copyPayload')}
                </button>
              </div>
            </>
          ) : null}
          <div className="flex w-full flex-col gap-2 text-center" aria-live="polite">
            {state.phase === 'waiting' ? (
              <>
                <p className="flex items-center justify-center gap-2 text-[13px] font-semibold">
                  <Spinner className="size-4" />
                  {t('sync.pairWaiting')}
                </p>
                {state.wrong !== null ? (
                  <p className="text-warning text-xs">
                    {t('sync.pairWrongCode', { count: state.wrong })}
                  </p>
                ) : null}
                <p className="text-subtle text-xs">
                  {t('sync.pairListening', { addresses: info.addresses.join(', ') })}
                </p>
              </>
            ) : state.phase === 'sending' ? (
              <>
                <p className="text-[13px] font-semibold">
                  {t('sync.pairSending', { percent: state.percent })}
                </p>
                <PairingProgress percent={state.percent} />
              </>
            ) : state.phase === 'done' ? (
              <p className="text-success text-[13px] font-semibold">
                {t('sync.pairDone', { count: state.items })}
              </p>
            ) : (
              <p className="text-danger text-[13px]">
                {state.reason === 'tooManyAttempts'
                  ? t('sync.pairTooManyAttempts')
                  : state.reason === 'expired'
                    ? t('sync.pairCodeExpired')
                    : t('sync.pairFailed', { message: state.message })}
              </p>
            )}
          </div>
          <p className="bg-surface-3 text-muted w-full rounded-xl p-3 text-xs">
            {info.target
              ? t('sync.pairWithTarget', { target: info.target })
              : t('sync.pairOneTime')}
          </p>
          {state.phase === 'waiting' ? (
            <p className="text-subtle w-full text-xs">{t('sync.pairFirewall')}</p>
          ) : null}
        </div>
      )}
      {action ? <div className="mt-4 flex justify-end">{action}</div> : null}
    </>
  );
}

function PairingDialog({ status, onClose }: { status: VaultStatus; onClose: () => void }) {
  const { t } = useTranslation();
  const [attempt, setAttempt] = useState(0);
  // Asked before every offer ("Start again" asks again); dropped once the offer started.
  const [confirmed, setConfirmed] = useState<UnlockRequest | null>(null);
  const proof = useProof(status);
  return (
    <Dialog
      open
      onOpenChange={(o) => {
        if (!o) onClose();
      }}
      title={t('sync.pairTitle')}
      description={t('sync.pairDescription')}
    >
      {confirmed ? (
        <OfferPanel
          key={attempt}
          proof={confirmed}
          onRestart={() => {
            setConfirmed(null);
            setAttempt((n) => n + 1);
          }}
          onClose={onClose}
        />
      ) : (
        <form
          className="grid gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            if (proof.request) setConfirmed(proof.request);
          }}
        >
          <p className="text-muted text-[13px]">{t('sync.pairProve')}</p>
          <ProofFields
            proof={proof}
            autoFocus
            recoveryHint={t('unlock.proveRecoveryHint')}
            prompted={t('unlock.provePrompted', { action: t('sync.pairShowCode') })}
          />
          <div className="flex justify-end">
            <Button type="submit" variant="primary" disabled={!proof.request}>
              <QrCode className="size-4" />
              {t('sync.pairShowCode')}
            </Button>
          </div>
        </form>
      )}
    </Dialog>
  );
}

export function SyncSettings({ status }: { status: VaultStatus }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const targets =
    useQuery({ queryKey: ['syncTargets'], queryFn: () => commands.syncListTargets() }).data ??
    EMPTY;
  const [dialog, setDialog] = useState<'add' | 'export' | 'import' | 'pair' | null>(null);
  const [syncing, setSyncing] = useState<string | null>(null);
  const icon = (k: Kind) =>
    k === 'folder' ? (
      <FolderSync />
    ) : k === 'git' ? (
      <GitBranch />
    ) : k === 's3' ? (
      <Cloud />
    ) : (
      <Server />
    );

  const syncNow = async (id: string) => {
    setSyncing(id);
    try {
      const r = await commands.syncNow(id);
      toast.success(t('sync.done', { up: r.uploaded, down: r.applied }));
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setSyncing(null);
      await qc.invalidateQueries({ queryKey: ['syncTargets'] });
    }
  };

  return (
    <>
      <Card
        title={t('sync.title')}
        actions={
          <Button size="sm" variant="primary" onClick={() => setDialog('add')}>
            {t('sync.addTarget')}
          </Button>
        }
      >
        <p className="text-muted mb-3 text-[13px]">{t('sync.description')}</p>
        {targets.length === 0 ? (
          <p className="text-subtle text-[13px]">{t('sync.noTargets')}</p>
        ) : null}
        <div className="grid gap-2">
          {targets.map((tg) => (
            <div
              key={tg.id}
              className="bg-surface-3 flex min-w-0 items-center gap-3 rounded-xl p-3"
            >
              <span className="text-accent-text [&>svg]:size-5">{icon(tg.config.type)}</span>
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2 text-[13px] font-medium">
                  {tg.label}
                  {tg.lastError ? (
                    <Badge tone="danger">{t('sync.error')}</Badge>
                  ) : tg.lastSyncAt ? (
                    <Badge tone="success">{t('sync.ok')}</Badge>
                  ) : null}
                </div>
                {tg.lastError ? (
                  // Git errors can carry the whole stderr; keep the row's actions reachable.
                  <div
                    className="text-subtle selectable line-clamp-2 text-xs break-all"
                    title={tg.lastError}
                  >
                    {tg.lastError}
                  </div>
                ) : (
                  <div className="text-subtle truncate text-xs">
                    {tg.lastSyncAt
                      ? t('sync.lastSync', { time: new Date(tg.lastSyncAt).toLocaleString() })
                      : t('sync.never')}
                  </div>
                )}
              </div>
              <Button
                size="icon-sm"
                variant="ghost"
                aria-label={t('sync.syncNow')}
                onClick={() => void syncNow(tg.id)}
                loading={syncing === tg.id}
              >
                {syncing === tg.id ? null : <RefreshCw className="size-4" />}
              </Button>
              <Button
                size="icon-sm"
                variant="ghost"
                aria-label={t('common.delete')}
                onClick={() =>
                  void commands
                    .syncRemoveTarget(tg.id)
                    .then(() => qc.invalidateQueries({ queryKey: ['syncTargets'] }))
                }
              >
                <Trash2 className="size-4" />
              </Button>
            </div>
          ))}
        </div>
      </Card>
      <Card title={t('sync.devices')}>
        <p className="text-muted mb-3 text-[13px]">{t('sync.devicesDescription')}</p>
        <Button onClick={() => setDialog('pair')}>
          <QrCode className="size-4" />
          {t('sync.pairDevice')}
        </Button>
      </Card>
      <Card title={t('sync.backup')}>
        <p className="text-muted mb-3 text-[13px]">{t('sync.backupDescription')}</p>
        <div className="flex flex-wrap gap-2">
          <Button onClick={() => setDialog('export')}>
            <Download className="size-4" />
            {t('sync.export')}
          </Button>
          <Button onClick={() => setDialog('import')}>
            <Upload className="size-4" />
            {t('sync.import')}
          </Button>
        </div>
      </Card>
      {dialog === 'add' ? <AddTargetDialog onClose={() => setDialog(null)} /> : null}
      {dialog === 'export' || dialog === 'import' ? (
        <PassphraseDialog mode={dialog} status={status} onClose={() => setDialog(null)} />
      ) : null}
      {dialog === 'pair' ? <PairingDialog status={status} onClose={() => setDialog(null)} /> : null}
    </>
  );
}
