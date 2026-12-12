// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Settings → General → Background terminals (desktop): the local terminals of this vault that
 * run in the session host, to show or attach to one in a tab, or to end it.
 */
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { SquareTerminal } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';

import { askConfirm } from '@/components/ask';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/controls';
import { Card } from '@/components/ui/misc';
import { commands, errorMessage } from '@/lib/ipc';
import { useApp } from '@/stores/app';

import { relativeTime } from '../editor/git/format';
import {
  attachTab,
  backgroundName,
  sortBackground,
  tabShowing,
  type BackgroundTerminal,
} from './background';

/** How often the list is read again while it shows (what runs in them changes). */
const REFRESH_MS = 5000;

export const BACKGROUND_QUERY = ['backgroundTerminals'] as const;

export function BackgroundTerminals() {
  const { t } = useTranslation();
  const list = useQuery({
    queryKey: BACKGROUND_QUERY,
    queryFn: () => commands.sessionHostList(),
    refetchInterval: REFRESH_MS,
  });
  const terminals = sortBackground(list.data ?? []);
  return (
    <Card title={t('settings.backgroundTerminals')} id="background-terminals">
      <p className="text-muted text-xs">{t('settings.backgroundTerminalsHint')}</p>
      {list.isError ? (
        <p role="alert" className="text-danger mt-3 text-[13px]">
          {errorMessage(list.error)}
        </p>
      ) : terminals.length === 0 ? (
        <p className="text-subtle mt-3 text-[13px]">
          {list.isPending ? t('common.loading') : t('settings.backgroundEmpty')}
        </p>
      ) : (
        <ul
          className="border-border mt-3 grid gap-0.5 rounded-[var(--radius-control)] border p-1"
          aria-label={t('settings.backgroundTerminals')}
        >
          {terminals.map((b) => (
            <BackgroundRow key={b.id} terminal={b} />
          ))}
        </ul>
      )}
    </Card>
  );
}

function BackgroundRow({ terminal: b }: { terminal: BackgroundTerminal }) {
  const { t, i18n } = useTranslation();
  const qc = useQueryClient();
  const shown = useApp((s) => tabShowing(s.tabs, b.id));
  const [ending, setEnding] = useState(false);
  const now = useNow();
  const name = backgroundName(b) || t('settings.backgroundUnnamed');
  const details = [
    b.cwd,
    b.shell,
    b.startedAt !== null
      ? t('settings.backgroundStarted', {
          when: relativeTime(b.startedAt / 1000, now, i18n.resolvedLanguage ?? 'en'),
        })
      : null,
  ].filter(Boolean);

  const show = () => {
    const app = useApp.getState();
    if (shown) app.activate(shown.workspace ?? shown.id);
    else app.openTab(attachTab(b));
  };
  const end = async () => {
    const yes = await askConfirm({
      title: t('settings.backgroundEndTitle'),
      description: t('settings.backgroundEndDescription', { name }),
      confirm: t('settings.backgroundEndConfirm'),
      danger: true,
    });
    if (!yes) return;
    setEnding(true);
    try {
      await commands.sessionHostEnd(b.id);
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setEnding(false);
      void qc.invalidateQueries({ queryKey: BACKGROUND_QUERY });
    }
  };

  return (
    <li className="hover:bg-text/[0.05] flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2 rounded-[var(--radius-tab)] px-2.5 py-1.5">
      <SquareTerminal className="text-muted size-4 shrink-0" aria-hidden />
      <div className="min-w-0 flex-[1_1_12rem]">
        <div className="flex min-w-0 items-center gap-1.5 text-[13px] font-medium">
          <span className="truncate font-mono" title={name}>
            {name}
          </span>
          {shown ? <Badge tone="accent">{t('settings.backgroundOpen')}</Badge> : null}
          {b.older ? (
            <span title={t('settings.backgroundOlderHint')}>
              <Badge>{t('settings.backgroundOlder')}</Badge>
            </span>
          ) : null}
        </div>
        {details.length > 0 ? (
          <div className="text-subtle truncate text-[11.5px]" title={details.join(' · ')}>
            {details.join(' · ')}
          </div>
        ) : null}
      </div>
      <div className="ml-auto flex shrink-0 items-center gap-1.5">
        <Button
          size="sm"
          variant="secondary"
          onClick={show}
          aria-label={t(shown ? 'settings.backgroundShowNamed' : 'settings.backgroundAttachNamed', {
            name,
          })}
        >
          {t(shown ? 'settings.backgroundShow' : 'settings.backgroundAttach')}
        </Button>
        <Button
          size="sm"
          variant="ghost"
          loading={ending}
          onClick={() => void end()}
          aria-label={t('settings.backgroundEndNamed', { name })}
        >
          {t('settings.backgroundEnd')}
        </Button>
      </div>
    </li>
  );
}

/** The time now, every half minute (for "started 5 minutes ago"). */
function useNow(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, []);
  return now;
}
