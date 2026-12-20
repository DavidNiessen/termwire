// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Background blocks still running, pinned over the top of the terminal whatever it shows (blocks,
 * the classic terminal, a full-screen program): each with its command, how long it runs, what it
 * wrote (opened on a click, live, from the terminal of its own, see `jobs.ts`) and a button that
 * stops it at any time, an interrupt first (Ctrl+C), then a force quit. A row stays until the
 * core says the block ended.
 */
import { ChevronDown, ChevronUp, Square, X } from 'lucide-react';
import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type MouseEvent,
  type ReactNode,
} from 'react';
import { useTranslation } from 'react-i18next';

import { cn } from '@/lib/cn';

import { Elapsed, JobOutput, type BlockFont } from './blockView/BlockList';
import type { ColourScheme, StyledLine } from './blockView/snapshot';
import { jobLabel, reuseLines, type Job, type JobScreen, type Stop } from './jobs';

/** How often an open row takes in what its block wrote, at most. */
const SNAPSHOT_MS = 100;
/** Rows of what a block wrote an open row shows, unless asked for all of it. */
export const TAIL_ROWS = 500;

/**
 * What `screen` shows while `on` (its last `tail` rows, see `JobScreen.lines`), taken again
 * after it changed (at most every [`SNAPSHOT_MS`]). Lines that did not change keep their
 * objects, so only the changed ones are drawn again.
 */
function useScreenLines(screen: JobScreen, on: boolean, tail?: number): StyledLine[] {
  const store = useMemo(() => linesStore(screen, tail), [screen, tail]);
  return useSyncExternalStore(on ? store.subscribe : idle, on ? store.lines : none);
}

/** What `useScreenLines` reads `screen` through. */
function linesStore(screen: JobScreen, tail: number | undefined) {
  let lines: StyledLine[] = [];
  let taken = -1;
  return {
    subscribe: (notify: () => void) => {
      let timer: ReturnType<typeof setTimeout> | null = null;
      const off = screen.subscribe(() => {
        timer ??= setTimeout(() => {
          timer = null;
          notify();
        }, SNAPSHOT_MS);
      });
      return () => {
        off();
        if (timer !== null) clearTimeout(timer);
      };
    },
    // Taken again for each version (the screen itself changes in place).
    lines: () => {
      const version = screen.version();
      if (version !== taken) {
        taken = version;
        lines = reuseLines(lines, screen.lines(tail));
      }
      return lines;
    },
  };
}

const idle = () => () => undefined;
const NONE: StyledLine[] = [];
const none = () => NONE;

function JobRow({
  job,
  font,
  scheme,
  onStop,
  onLinkClick,
}: {
  job: Job;
  font: BlockFont;
  scheme: ColourScheme;
  onStop: (job: Job, how: Stop) => void;
  onLinkClick: ((e: MouseEvent) => void) | undefined;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  /** All of what it wrote is shown, not only its last rows. */
  const [all, setAll] = useState(false);
  const outputRef = useRef<HTMLDivElement>(null);
  // Opened, it follows what the block writes (unless scrolled back).
  const followRef = useRef(true);
  const output = useScreenLines(job.screen, open, all ? undefined : TAIL_ROWS);
  const cut = open && !all && job.screen.rows() > TAIL_ROWS;
  useLayoutEffect(() => {
    const el = outputRef.current?.firstElementChild;
    if (el && followRef.current) el.scrollTop = el.scrollHeight;
  }, [open, output]);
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
  // Interrupted once: the next click force quits it.
  const force = job.stopping !== null;
  const stopTitle = force ? t('terminal.jobs.forceQuit') : t('terminal.jobs.interrupt');
  return (
    <div
      data-testid="job"
      data-job={job.id}
      data-block={job.blockId ?? undefined}
      data-open={open || undefined}
      data-stopping={job.stopping ?? undefined}
      className="vp-job glass-pop border shadow-sm"
    >
      <div className="vp-job-head">
        <span className="vp-live-dot flex-none" aria-hidden />
        <button
          type="button"
          data-testid="job-toggle"
          aria-expanded={open}
          title={open ? t('terminal.jobs.close') : t('terminal.jobs.open')}
          onClick={() => {
            followRef.current = true;
            setOpen((o) => !o);
          }}
          className="text-text flex h-full min-w-0 flex-1 items-center gap-2 text-left"
        >
          <span className="min-w-0 truncate font-mono">{label}</span>
          <span className="text-subtle flex-none tabular-nums" data-testid="job-elapsed">
            {job.stopping ? t('terminal.jobs.stopping') : <Elapsed since={job.startedAt} />}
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
          data-stop={force ? 'kill' : 'interrupt'}
          title={stopTitle}
          aria-label={stopTitle}
          onClick={() => onStop(job, force ? 'kill' : 'interrupt')}
          className={cn(
            'flex size-6 flex-none items-center justify-center rounded-[var(--radius-control)] pointer-coarse:size-11',
            force
              ? 'text-danger hover:bg-danger-soft'
              : 'text-muted hover:text-danger hover:bg-text/[0.05]',
          )}
        >
          {force ? <X className="size-3.5" /> : <Square className="size-3" fill="currentColor" />}
        </button>
      </div>
      {open ? (
        // Links in it open as in the blocks (the keyboard stays with the terminal).
        // eslint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-static-element-interactions
        <div ref={outputRef} onClick={onLinkClick}>
          {cut ? (
            <button
              type="button"
              data-testid="job-output-all"
              onClick={() => setAll(true)}
              className="text-muted hover:text-text px-2 py-1 text-[12px]"
            >
              {t('terminal.jobs.showEarlier')}
            </button>
          ) : null}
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
  font,
  scheme,
  onStop,
  onLinkClick,
  offset,
  children,
}: {
  jobs: readonly Job[];
  font: BlockFont;
  scheme: ColourScheme;
  onStop: (job: Job, how: Stop) => void;
  /** A click in a block's output: links and file names open as in the blocks. */
  onLinkClick?: (e: MouseEvent) => void;
  /** Moved down by this much (under the find bar, or the command stuck to the top). */
  offset: number;
  /** Notices shown under the rows, in the same corner (a port that started listening). */
  children?: ReactNode;
}) {
  const { t } = useTranslation();
  if (jobs.length === 0 && !children) return null;
  return (
    <section
      data-testid="jobs-bar"
      aria-label={jobs.length > 0 ? t('terminal.jobs.label') : undefined}
      className="vp-jobs"
      style={offset ? { top: 8 + offset } : undefined}
    >
      {children}
      {jobs.map((j) => (
        <JobRow
          key={j.key}
          job={j}
          font={font}
          scheme={scheme}
          onStop={onStop}
          onLinkClick={onLinkClick}
        />
      ))}
    </section>
  );
}
