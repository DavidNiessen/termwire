// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * The mark of a program's status (see `programStatus.ts`) on tabs, pane headers and in the
 * "Needs you" list: a progress ring or spinner while it works, a raised hand (or what it waits
 * for) while it needs you, a check when it is done and a cross when it failed.
 */
import {
  CircleCheck,
  CircleDashed,
  CircleX,
  Hand,
  KeyRound,
  Loader2,
  MessageCircleQuestion,
  ShieldAlert,
} from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { cn } from '@/lib/cn';
import type { ProgramStatusRecord } from '@/lib/ipc';

import { describeRecord } from './programStatus';

/** A ring filled to `progress` percent. */
function ProgressRing({ progress, className }: { progress: number; className?: string }) {
  const r = 5;
  const c = 2 * Math.PI * r;
  const p = Math.min(100, Math.max(0, progress));
  return (
    <svg viewBox="0 0 14 14" className={cn('-rotate-90', className)} aria-hidden>
      <circle cx="7" cy="7" r={r} fill="none" strokeWidth="2" className="stroke-border-strong" />
      <circle
        cx="7"
        cy="7"
        r={r}
        fill="none"
        strokeWidth="2"
        strokeLinecap="round"
        strokeDasharray={`${String((c * p) / 100)} ${String(c)}`}
        className="stroke-accent transition-[stroke-dasharray] duration-300"
      />
    </svg>
  );
}

/** The icon for a record's state, without a label. */
export function StatusGlyph({
  record,
  className,
}: {
  record: ProgramStatusRecord;
  className?: string;
}) {
  const cls = cn('size-3.5 shrink-0', className);
  switch (record.state) {
    case 'working':
      return record.progress !== null ? (
        <ProgressRing progress={record.progress} className={cls} />
      ) : (
        <Loader2 className={cn(cls, 'text-muted animate-spin')} aria-hidden />
      );
    case 'blocked': {
      const Icon =
        record.kind === 'permission'
          ? ShieldAlert
          : record.kind === 'question'
            ? MessageCircleQuestion
            : record.kind === 'auth'
              ? KeyRound
              : Hand;
      return <Icon className={cn(cls, 'text-accent-text')} aria-hidden />;
    }
    case 'done':
      return <CircleCheck className={cn(cls, 'text-success')} aria-hidden />;
    case 'error':
      return <CircleX className={cn(cls, 'text-danger')} aria-hidden />;
    case 'idle':
      return <CircleDashed className={cn(cls, 'text-subtle')} aria-hidden />;
  }
}

/**
 * A record's mark with its description as tooltip and for screen readers. `where` names the
 * terminal it belongs to (for a split's aggregate, the pane).
 */
export function StatusIndicator({
  record,
  where,
  className,
}: {
  record: ProgramStatusRecord;
  where?: string | undefined;
  className?: string;
}) {
  const { t } = useTranslation();
  const label = describeRecord(t, record, where);
  return (
    <span
      title={label}
      data-program-status={record.state}
      className={cn(
        'flex shrink-0 items-center justify-center',
        record.state === 'blocked' && 'bg-accent-soft -m-0.5 rounded-full p-0.5',
        className,
      )}
    >
      <span className="sr-only">{label}</span>
      <StatusGlyph record={record} />
    </span>
  );
}
