// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Settings → Editor → Language servers (this device only): which servers are installed and
 * on, the command of each, servers of your own, and the folders they may run in.
 */
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { FolderX, Pencil, Plus, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';

import { Button } from '@/components/ui/button';
import { Badge, Switch } from '@/components/ui/controls';
import { Field, Input } from '@/components/ui/input';
import { Card, useSettingsMatch } from '@/components/ui/misc';
import { Dialog } from '@/components/ui/overlay';
import { commands, errorMessage, type LspServerInfo, type LspServerPref } from '@/lib/ipc';

import { LSP_SETTINGS_CARD } from './install';
import { LSP_DOC, loadPrefs, savePrefs, type LspPrefs } from './manager';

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
  return (
    <div data-setting hidden={!match} className="flex min-h-12 items-center gap-3 py-2">
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-2 text-[13.5px] font-bold">
          <span className="truncate">{s.name}</span>
          {s.path ? (
            <Badge tone="success">{t('lsp.installed')}</Badge>
          ) : (
            <Badge tone="neutral">{t('lsp.notInstalled')}</Badge>
          )}
        </div>
        <div className="text-muted mt-0.5 truncate text-xs" title={s.path ?? undefined}>
          {s.languages.join(', ')} ·{' '}
          <span className="font-mono">{[s.command, ...s.args].join(' ')}</span>
        </div>
      </div>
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
