// SPDX-License-Identifier: GPL-3.0-or-later
import { Fingerprint, ShieldAlert, ShieldCheck, Trash2, Upload } from 'lucide-react';
import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/controls';
import { SearchInput } from '@/components/ui/input';
import { EmptyState, PageHeader } from '@/components/ui/misc';
import { ContextMenu } from '@/components/ui/overlay';
import { useDeleteKnownHost, useKnownHosts } from '@/lib/queries';
import { EMPTY } from '@/lib/empty';

export function KnownHostsView({ onImport }: { onImport: () => void }) {
  const { t } = useTranslation();
  const entries = useKnownHosts().data ?? EMPTY;
  const del = useDeleteKnownHost();
  const [query, setQuery] = useState('');
  const filtered = useMemo(
    () =>
      entries
        .filter(
          (e) =>
            !query ||
            e.pattern.toLowerCase().includes(query.toLowerCase()) ||
            e.fingerprint.includes(query),
        )
        .sort((a, b) => a.pattern.localeCompare(b.pattern)),
    [entries, query],
  );
  return (
    <div className="flex h-full min-h-0 flex-col">
      <PageHeader
        title={t('nav.knownHosts')}
        description={t('knownHosts.description')}
        className="px-4 pt-4 sm:px-6 sm:pt-5"
      />
      <div className="flex flex-wrap items-center gap-2 px-4 pt-4 sm:px-6">
        <SearchInput
          className="w-full sm:max-w-xs"
          aria-label={t('common.search')}
          placeholder={t('knownHosts.search')}
          value={query}
          onValueChange={setQuery}
        />
        <Button variant="secondary" className="sm:ml-auto" onClick={onImport}>
          <Upload className="size-4" />
          {t('knownHosts.import')}
        </Button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-4 pt-4 pb-8 sm:px-6">
        {filtered.length === 0 ? (
          <EmptyState
            icon={<Fingerprint />}
            title={t('knownHosts.empty')}
            description={t('knownHosts.emptyDescription')}
          />
        ) : (
          <div className="grid gap-1">
            {filtered.map((e) => (
              <ContextMenu
                key={e.id}
                items={[
                  {
                    label: t('common.delete'),
                    icon: <Trash2 />,
                    danger: true,
                    onSelect: () => del.mutate(e.id),
                  },
                ]}
              >
                <div className="bg-surface-2 border-border flex items-center gap-3 rounded-[var(--radius-control)] border px-3 py-2">
                  {e.marker === 'revoked' ? (
                    <ShieldAlert className="text-danger size-4 shrink-0" />
                  ) : (
                    <ShieldCheck className="text-success size-4 shrink-0" />
                  )}
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <span className="selectable truncate font-mono text-[13px]">{e.pattern}</span>
                      {e.marker === 'certAuthority' ? (
                        <Badge tone="accent">{t('knownHosts.ca')}</Badge>
                      ) : null}
                      {e.marker === 'revoked' ? (
                        <Badge tone="danger">{t('knownHosts.revoked')}</Badge>
                      ) : null}
                    </div>
                    <div className="text-subtle selectable truncate font-mono text-[11px]">
                      {e.keyType} · {e.fingerprint}
                    </div>
                  </div>
                  <Button
                    size="icon-sm"
                    variant="ghost"
                    aria-label={t('common.delete')}
                    onClick={() => del.mutate(e.id)}
                  >
                    <Trash2 className="size-4" />
                  </Button>
                </div>
              </ContextMenu>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
