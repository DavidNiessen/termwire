// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Settings → Editor → Language servers (this device only): which servers are installed (by
 * Termwire, on the PATH or with your own command) and on; installing, updating and removing the
 * ones Termwire manages, and its Node.js runtime; the command of each, servers of your own, and
 * the folders they may run in.
 */
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Download, FolderX, Loader2, Pencil, Plus, RefreshCw, Trash2, X } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';

import { Button } from '@/components/ui/button';
import { Badge, Switch } from '@/components/ui/controls';
import { Field, Input } from '@/components/ui/input';
import { Card, useSettingsMatch } from '@/components/ui/misc';
import { Dialog } from '@/components/ui/overlay';
import { askConfirm } from '@/components/ask';
import { commands, errorMessage, type LspServerInfo, type LspServerPref } from '@/lib/ipc';

import { LSP_SETTINGS_CARD } from './install';
import {
  cancelInstall,
  formatBytes,
  installServer,
  percent,
  serverStatus,
  uninstallAll,
  uninstallServer,
  useLspInstalls,
  type ServerStatus,
} from './installs';
import { LspInstallDialog } from './LspInstall';
import { LSP_DOC, loadPrefs, savePrefs, type LspPrefs } from './manager';

const BADGE: Record<ServerStatus, 'success' | 'warning' | 'info' | 'neutral'> = {
  managed: 'success',
  update: 'warning',
  path: 'success',
  fallback: 'warning',
  custom: 'info',
  needs: 'neutral',
  unsupported: 'neutral',
  available: 'neutral',
  missing: 'neutral',
};

/** Install, update or remove Termwire's install of `s`, or its progress. */
function ManagedActions({ server: s, status }: { server: LspServerInfo; status: ServerStatus }) {
  const { t } = useTranslation();
  const progress = useLspInstalls((st) => st[s.id]);
  const m = s.managed;
  if (!m) return null;
  if (progress || m.installing) {
    const pct = percent(progress);
    return (
      <span className="text-muted flex items-center gap-1.5 text-xs" data-lsp-installing>
        <Loader2 className="size-3.5 animate-spin" />
        <span
          role="progressbar"
          aria-label={t('lsp.installing', { name: s.name })}
          aria-valuenow={pct}
          aria-valuemin={0}
          aria-valuemax={100}
        >
          {`${String(pct)}%`}
        </span>
        <Button
          size="icon-sm"
          variant="ghost"
          aria-label={t('lsp.cancelInstall', { name: s.name })}
          title={t('lsp.cancelInstall', { name: s.name })}
          onClick={() => cancelInstall(s.id)}
        >
          <X className="size-3.5" />
        </Button>
      </span>
    );
  }
  return (
    <>
      {m.available && !m.installed ? (
        <Button
          size="sm"
          variant="secondary"
          aria-label={t('lsp.installServer', { server: s.name })}
          title={t('lsp.enableHint', {
            server: s.name,
            size: m.needsNode ? '' : ` (${formatBytes(m.downloadSize)})`,
          })}
          onClick={() => void installServer(s)}
        >
          <Download className="size-3.5" />
          {t('lsp.installButton')}
        </Button>
      ) : null}
      {status === 'update' && m.available ? (
        <Button
          size="sm"
          variant="secondary"
          aria-label={t('lsp.updateServer', { server: s.name, version: m.version })}
          onClick={() => void installServer(s)}
        >
          <RefreshCw className="size-3.5" />
          {t('lsp.updateButton')}
        </Button>
      ) : null}
      {m.installed ? (
        <Button
          size="sm"
          variant="ghost"
          className="text-danger"
          aria-label={t('lsp.uninstallServer', { server: s.name })}
          onClick={() => void uninstallServer(s.id)}
        >
          {t('lsp.uninstallButton')}
        </Button>
      ) : null}
    </>
  );
}

/** Splits a command line into words (double quotes group words). */
export function splitCommand(line: string): string[] {
  const out: string[] = [];
  for (const m of line.matchAll(/"([^"]*)"|(\S+)/g)) out.push(m[1] ?? m[2] ?? '');
  return out;
}

interface Draft {
  id: string;
  name: string;
  languages: string;
  command: string;
}

function ServerDialog({
  draft,
  onClose,
  onSave,
}: {
  draft: Draft;
  onClose: () => void;
  onSave: (d: Draft) => void;
}) {
  const { t } = useTranslation();
  const [d, setD] = useState(draft);
  const ok = d.name.trim() && d.languages.trim() && d.command.trim();
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={draft.id ? t('lsp.editServer') : t('lsp.addServer')}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {t('common.cancel')}
          </Button>
          <Button variant="primary" disabled={!ok} onClick={() => onSave(d)}>
            {t('common.save')}
          </Button>
        </>
      }
    >
      <div className="grid gap-3">
        <Field label={t('lsp.name')}>
          {(id) => (
            <Input id={id} value={d.name} onChange={(e) => setD({ ...d, name: e.target.value })} />
          )}
        </Field>
        <Field label={t('lsp.languages')} hint={t('lsp.languagesHint')}>
          {(id) => (
            <Input
              id={id}
              value={d.languages}
              onChange={(e) => setD({ ...d, languages: e.target.value })}
            />
          )}
        </Field>
        <Field label={t('lsp.command')} hint={t('lsp.commandHint')}>
          {(id) => (
            <Input
              id={id}
              className="font-mono text-[12.5px]"
              value={d.command}
              onChange={(e) => setD({ ...d, command: e.target.value })}
            />
          )}
        </Field>
      </div>
    </Dialog>
  );
}

function ServerRow({
  server: s,
  customised,
  onEdit,
  onRemove,
  onToggle,
}: {
  server: LspServerInfo;
  customised: boolean;
  onEdit: () => void;
  onRemove: () => void;
  onToggle: (on: boolean) => void;
}) {
  const { t } = useTranslation();
  const match = useSettingsMatch(s.name, s.languages.join(' '), s.command, t('lsp.title'));
  const removeLabel = s.builtin ? t('lsp.resetServer') : t('lsp.removeServer');
  const status = serverStatus(s);
  const [own, setOwn] = useState(false);
  const m = s.managed;
  const managedLine = m?.installed
    ? [
        t('lsp.managedVersion', { version: m.installed }),
        formatBytes(m.disk),
        status === 'update' ? t('lsp.updateTo', { version: m.version }) : null,
      ]
        .filter(Boolean)
        .join(' · ')
    : null;
  return (
    <div
      data-setting
      data-lsp-server={s.id}
      data-lsp-status={status}
      hidden={!match}
      className="flex min-h-12 flex-wrap items-center gap-x-3 gap-y-1 py-2"
    >
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-2 text-[13px] font-medium">
          <span className="truncate">{s.name}</span>
          <Badge tone={BADGE[status]}>
            {status === 'needs'
              ? t('lsp.badge.needs', { toolchain: s.needs })
              : t(`lsp.badge.${status}`)}
          </Badge>
        </div>
        <div className="text-muted mt-0.5 truncate text-xs" title={s.path ?? undefined}>
          {s.languages.join(', ')} ·{' '}
          {status === 'managed' || status === 'update' ? (
            <span>{managedLine}</span>
          ) : (
            <span className="font-mono">{[s.command, ...s.args].join(' ')}</span>
          )}
          {status !== 'managed' && status !== 'update' && managedLine ? (
            <span> · {managedLine}</span>
          ) : null}
        </div>
        {status === 'fallback' && m?.available && !m.installed ? (
          <div className="text-warning mt-0.5 text-xs" data-lsp-fallback-hint>
            {t('lsp.fallbackHint')}
          </div>
        ) : null}
      </div>
      <ManagedActions server={s} status={status} />
      {!s.path && status !== 'available' ? (
        <Button size="sm" variant="ghost" onClick={() => setOwn(true)}>
          {t('lsp.useOwn')}
        </Button>
      ) : null}
      <Button
        size="icon-sm"
        variant="ghost"
        aria-label={t('lsp.editServer')}
        title={t('lsp.editServer')}
        onClick={onEdit}
      >
        <Pencil className="size-3.5" />
      </Button>
      {!s.builtin || customised ? (
        <Button
          size="icon-sm"
          variant="ghost"
          aria-label={removeLabel}
          title={removeLabel}
          onClick={onRemove}
        >
          <Trash2 className="size-3.5" />
        </Button>
      ) : null}
      <Switch label={s.name} checked={s.enabled} onCheckedChange={onToggle} />
      {own ? <LspInstallDialog server={s} onClose={() => setOwn(false)} /> : null}
    </div>
  );
}

/** Termwire's folder: the Node.js runtime, the space used, removing everything. */
function ManagedFolder() {
  const { t } = useTranslation();
  const status = useQuery({
    queryKey: ['lspManaged'],
    queryFn: () => commands.lspManagedStatus(),
  }).data;
  const match = useSettingsMatch('Node.js', t('lsp.runtime'), t('lsp.removeAll'));
  if (!status?.supported) return null;
  const node = status.node;
  return (
    <div data-setting hidden={!match} className="border-border mt-2 grid gap-2 border-t pt-3">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1" data-lsp-runtime>
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2 text-[13px] font-medium">
            <span>{t('lsp.runtime')}</span>
            <Badge tone={node.installed ? 'success' : 'neutral'}>
              {node.installed
                ? t('lsp.managedVersion', { version: node.installed })
                : t('lsp.badge.available')}
            </Badge>
          </div>
          <div className="text-muted mt-0.5 text-xs">
            {node.installed
              ? `${t('lsp.runtimeHint', { version: node.version })} · ${formatBytes(node.disk)}`
              : t('lsp.runtimeHint', { version: node.version })}
          </div>
        </div>
        {node.installed ? (
          <Button
            size="sm"
            variant="ghost"
            className="text-danger"
            aria-label={t('lsp.uninstallServer', { server: 'Node.js' })}
            onClick={() => void uninstallServer('node')}
          >
            {t('lsp.uninstallButton')}
          </Button>
        ) : null}
      </div>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <p className="text-subtle min-w-0 flex-1 truncate text-xs" title={status.folder}>
          {t('lsp.diskUsed', { size: formatBytes(status.disk) })} ·{' '}
          <span className="font-mono">{status.folder}</span>
        </p>
        <Button
          size="sm"
          variant="ghost"
          className="text-danger"
          disabled={status.disk === 0}
          onClick={() =>
            void askConfirm({
              title: t('lsp.removeAllTitle'),
              description: t('lsp.removeAllBody', { size: formatBytes(status.disk) }),
              confirm: t('lsp.removeAll'),
              danger: true,
            }).then((ok) => (ok ? uninstallAll() : undefined))
          }
        >
          <Trash2 className="size-3.5" />
          {t('lsp.removeAll')}
        </Button>
      </div>
    </div>
  );
}

export function LspSettingsCard() {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const servers = useQuery({ queryKey: ['lspServers'], queryFn: () => commands.lspServers() });
  const prefs = useQuery({ queryKey: ['settings', LSP_DOC], queryFn: loadPrefs });
  const [draft, setDraft] = useState<Draft | null>(null);
  const matchAll = useSettingsMatch(t('lsp.trustedTitle'), t('lsp.trustedIntro'));

  const save = async (next: LspPrefs) => {
    try {
      await savePrefs(next);
      await qc.invalidateQueries({ queryKey: ['lspServers'] });
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };
  const current = prefs.data ?? { servers: [], trusted: [] };
  const patch = (id: string, p: Partial<LspServerPref>) => {
    const list = current.servers.some((s) => s.id === id)
      ? current.servers.map((s) => (s.id === id ? { ...s, ...p } : s))
      : [...current.servers, { id, ...p }];
    void save({ ...current, servers: list });
  };
  const remove = (id: string) =>
    void save({ ...current, servers: current.servers.filter((s) => s.id !== id) });
  const edit = (s: LspServerInfo) =>
    setDraft({
      id: s.id,
      name: s.name,
      languages: s.languages.join(', '),
      command: [s.command, ...s.args].map((w) => (/\s/.test(w) ? `"${w}"` : w)).join(' '),
    });

  return (
    <>
      <Card
        id={LSP_SETTINGS_CARD}
        title={t('lsp.title')}
        actions={
          <Button
            size="sm"
            variant="ghost"
            onClick={() => setDraft({ id: '', name: '', languages: '', command: '' })}
          >
            <Plus className="size-4" />
            {t('lsp.addServer')}
          </Button>
        }
      >
        <p className="text-muted mb-3 text-[12.5px]">{t('lsp.intro')}</p>
        <div className="divide-border divide-y">
          {(servers.data ?? []).map((s) => (
            <ServerRow
              key={s.id}
              server={s}
              customised={current.servers.some(
                (p) =>
                  p.id === s.id &&
                  [p.command, p.args, p.languages].some((v) => v !== undefined && v !== null),
              )}
              onEdit={() => edit(s)}
              onRemove={() => remove(s.id)}
              onToggle={(on) => patch(s.id, { enabled: on })}
            />
          ))}
        </div>
        <ManagedFolder />
      </Card>
      <Card title={t('lsp.trustedTitle')}>
        <p className="text-muted mb-2 text-[12.5px]">{t('lsp.trustedIntro')}</p>
        {current.trusted.length === 0 ? (
          <p className="text-subtle text-[13px]">{t('lsp.trustedNone')}</p>
        ) : (
          <ul className="grid gap-1">
            {current.trusted.map((dir) => (
              <li key={dir} data-setting hidden={!matchAll} className="flex items-center gap-2">
                <span className="min-w-0 flex-1 truncate font-mono text-[12.5px]" title={dir}>
                  {dir}
                </span>
                <Button
                  size="icon-sm"
                  variant="ghost"
                  aria-label={t('lsp.untrust', { folder: dir })}
                  title={t('lsp.untrust', { folder: dir })}
                  onClick={() =>
                    void save({ ...current, trusted: current.trusted.filter((x) => x !== dir) })
                  }
                >
                  <FolderX className="size-3.5" />
                </Button>
              </li>
            ))}
          </ul>
        )}
      </Card>
      {draft ? (
        <ServerDialog
          draft={draft}
          onClose={() => setDraft(null)}
          onSave={(d) => {
            const [command = '', ...args] = splitCommand(d.command.trim());
            const id =
              d.id ||
              `custom-${
                d.name
                  .toLowerCase()
                  .replace(/[^a-z0-9]+/g, '-')
                  .replace(/^-|-$/g, '') || 'server'
              }`;
            patch(id, {
              name: d.name.trim(),
              languages: d.languages
                .split(',')
                .map((l) => l.trim())
                .filter(Boolean),
              command,
              args,
            });
            setDraft(null);
          }}
        />
      ) : null}
    </>
  );
}
