// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * The mark on a terminal's tab and pane header while background blocks run in it (see
 * `runningJobs.ts`): the dot of the pinned rows, with how many there are.
 */
import { useTranslation } from 'react-i18next';

import { cn } from '@/lib/cn';
import type { Tab } from '@/stores/app';

import { runningJobsOf, useRunningJobs } from './runningJobs';

export function JobsMark({ count, className }: { count: number; className?: string }) {
  const { t } = useTranslation();
  if (count <= 0) return null;
  const label = t('terminal.jobs.count', { count });
  return (
    <span
      title={label}
      data-testid="jobs-mark"
      data-count={count}
      className={cn(
        'text-muted flex shrink-0 items-center gap-1 text-[11px] font-medium tabular-nums',
        className,
      )}
    >
      <span className="sr-only">{label}</span>
      <span className="vp-live-dot flex-none" aria-hidden />
      <span aria-hidden>{count}</span>
    </span>
  );
}

/** The mark of a tab: its terminal's, or those of the terminals of a split together. */
export function TabJobsMark({ tab, className }: { tab: Tab; className?: string }) {
  const count = useRunningJobs((s) => runningJobsOf(tab, s.byTab));
  return <JobsMark count={count} className={className} />;
}

/** The mark of a terminal pane. */
export function PaneJobsMark({ id, className }: { id: string; className?: string }) {
  const count = useRunningJobs((s) => s.byTab[id] ?? 0);
  return <JobsMark count={count} className={className} />;
}
