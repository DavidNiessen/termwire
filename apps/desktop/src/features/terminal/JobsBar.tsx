// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Background jobs still running, pinned over the top of the terminal: each with its command,
 * how long it runs, what it wrote (opened on a click: its background blocks, or what PowerShell
 * keeps of it) and a button that stops it (an interrupt first, as Ctrl+C, then a kill). See
 * `jobs.ts`.
 */
import { ChevronDown, ChevronUp, Square, X } from 'lucide-react';
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type MouseEvent } from 'react';
import { useTranslation } from 'react-i18next';

import { cn } from '@/lib/cn';

import { Elapsed, JobOutput, type BlockFont } from './blockView/BlockList';
import type { Card } from './blockView/controller';
import type { ColourScheme, StyledLine } from './blockView/snapshot';
import { jobLabel, nextSignal, textLines, type Job } from './jobs';

/** How often what a PowerShell job wrote is asked for again, while its row is open. */
const FETCH_MS = 2000;

function JobRow({
  job,
  cards,
  font,
  scheme,
  canStop,
  onStop,
  onFetch,
  onLinkClick,
}: {
  job: Job;
  cards: readonly Card[];
  font: BlockFont;
  scheme: ColourScheme;
  canStop: boolean;
  onStop: (job: Job) => void;
  onFetch: ((job: Job) => void) | undefined;
  onLinkClick: ((e: MouseEvent) => void) | undefined;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const outputRef = useRef<HTMLDivElement>(null);
  // Opened, it follows what the job writes (unless scrolled back).
  const followRef = useRef(true);
  // PowerShell keeps what a job writes: asked for when opened, and again now and then, while
  // the shell waits at its prompt (the key would go to a command else).
  const ask = open && canStop ? onFetch : undefined;
  useEffect(() => {
    if (!ask) return;
    ask(job);
    const timer = setInterval(() => ask(job), FETCH_MS);
    return () => clearInterval(timer);
    // The job's id is what is asked for: not its other fields, which change as it runs.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ask, job.id]);
  const output = useMemo(() => {
    if (!open) return [];
    if (job.text !== undefined) return textLines(job.text);
    const lines: StyledLine[] = [];
    for (const key of job.cards) {
      const card = cards.find((c) => c.key === key);
      if (card) lines.push(...card.output);
    }
    return lines;
  }, [open, job.text, job.cards, cards]);
  useLayoutEffect(() => {
    const el = outputRef.current?.firstElementChild;
    if (el && followRef.current) el.scrollTop = el.scrollHeight;
  }, [open, output.length]);
  const written = output.length > 0;
  useEffect(() => {
    const el = outputRef.current?.firstElementChild;
    if (!el) return;
    const onScroll = () => {
      followRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 4;
    };
    el.addEventListener('scroll', onScroll);
    return () => el.removeEventListener('scroll', onScroll);
  }, [open, written]);
  const label = jobLabel(job) || t('terminal.jobs.running');
  const force = nextSignal(job) === 'KILL';
  const stopTitle = !canStop
    ? t('terminal.jobs.atPrompt')
    : force
      ? t('terminal.jobs.forceQuit')
      : t('terminal.jobs.interrupt');
  return (
    <div
      data-testid="job"
      data-job={job.id}
      data-open={open || undefined}
      className="vp-job glass-pop border shadow-sm"
    >
      <div className="vp-job-head">
        <span className="vp-live-dot flex-none" aria-hidden />
        <button
          type="button"
          data-testid="job-toggle"
          aria-expanded={open}
          title={open ? t('terminal.jobs.close') : t('terminal.jobs.open')}
          onClick={() => setOpen((o) => !o)}
          className="text-text flex min-w-0 flex-1 items-center gap-2 text-left"
        >
          <span className="min-w-0 truncate font-mono">{label}</span>
          <span className="text-subtle flex-none tabular-nums">
            <Elapsed since={job.startedAt} />
          </span>
          {open ? (
            <ChevronUp className="text-muted size-3.5 flex-none" aria-hidden />
          ) : (
            <ChevronDown className="text-muted size-3.5 flex-none" aria-hidden />
          )}
        </button>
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
      {open ? (
        // Links in it open as in the blocks (the keyboard stays with the terminal).
        // eslint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-static-element-interactions
        <div ref={outputRef} onClick={onLinkClick}>
          {written ? (
            <JobOutput lines={output} font={font} scheme={scheme} />
          ) : (
            <div data-testid="job-output-empty" className="vp-job-output text-subtle text-[12px]">
              {t('terminal.jobs.noOutput')}
            </div>
          )}
        </div>
      ) : null}
    </div>
  );
}

export function JobsBar({
  jobs,
  cards,
  font,
  scheme,
  canStop,
  onStop,
  onFetch,
  onLinkClick,
  offset,
}: {
  jobs: readonly Job[];
  /** The cards of the terminal: a job's output is its background blocks among them. */
  cards: readonly Card[];
  font: BlockFont;
  scheme: ColourScheme;
  /** The shell waits at its prompt (the key that stops a job would go to a command else). */
  canStop: boolean;
  onStop: (job: Job) => void;
  /** Asks the shell for what a job wrote (PowerShell, which keeps it; see `jobs.ts`). */
  onFetch?: (job: Job) => void;
  /** A click in a job's output: links and file names open as in the blocks. */
  onLinkClick?: (e: MouseEvent) => void;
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
        <JobRow
          key={j.key}
          job={j}
          cards={cards}
          font={font}
          scheme={scheme}
          canStop={canStop}
          onStop={onStop}
          onFetch={onFetch}
          onLinkClick={onLinkClick}
        />
      ))}
    </section>
  );
}
