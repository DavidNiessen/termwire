// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Background jobs still running, pinned over the top of the terminal: each with its command,
 * how long it runs and a button that stops it (an interrupt first, as Ctrl+C, then a kill). See
 * `jobs.ts`.
 */
import { Square, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { cn } from '@/lib/cn';

import { Elapsed } from './blockView/BlockList';
import { jobLabel, nextSignal, type Job } from './jobs';

function JobRow({
  job,
  canStop,
  onStop,
}: {
  job: Job;
  canStop: boolean;
  onStop: (job: Job) => void;
}) {
  const { t } = useTranslation();
  const label = jobLabel(job) || t('terminal.jobs.running');
  const force = nextSignal(job) === 'KILL';
  const stopTitle = !canStop
    ? t('terminal.jobs.atPrompt')
    : force
      ? t('terminal.jobs.forceQuit')
      : t('terminal.jobs.interrupt');
  return (
    <div data-testid="job" data-job={job.id} className="vp-job glass-pop border shadow-sm">
      <div className="vp-job-head">
        <span className="vp-live-dot flex-none" aria-hidden />
        <span className="text-text flex min-w-0 flex-1 items-center gap-2">
          <span className="min-w-0 truncate font-mono">{label}</span>
          <span className="text-subtle flex-none tabular-nums">
            <Elapsed since={job.startedAt} />
          </span>
        </span>
        <button
          type="button"
          data-testid="job-stop"
          data-signal={force ? 'KILL' : 'INT'}
          disabled={!canStop}
          title={stopTitle}
          aria-label={stopTitle}
          onClick={() => onStop(job)}
          className={cn(
            'flex size-6 flex-none items-center justify-center rounded-md',
            canStop ? 'hover:bg-surface-3 text-muted hover:text-danger' : 'text-subtle opacity-50',
            force && canStop && 'text-danger',
          )}
        >
          {force ? <X className="size-3.5" /> : <Square className="size-3" fill="currentColor" />}
        </button>
      </div>
    </div>
  );
}

export function JobsBar({
  jobs,
  canStop,
  onStop,
  offset,
}: {
  jobs: readonly Job[];
  /** The shell waits at its prompt (the key that stops a job would go to a command else). */
  canStop: boolean;
  onStop: (job: Job) => void;
  /** Moved down by this much (under the find bar). */
  offset: number;
}) {
  const { t } = useTranslation();
  if (jobs.length === 0) return null;
  return (
    <section
      data-testid="jobs-bar"
      aria-label={t('terminal.jobs.label')}
      className="vp-jobs"
      style={offset ? { top: 8 + offset } : undefined}
    >
      {jobs.map((j) => (
        <JobRow key={j.key} job={j} canStop={canStop} onStop={onStop} />
      ))}
    </section>
  );
}
