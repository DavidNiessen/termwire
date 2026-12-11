// SPDX-License-Identifier: GPL-3.0-or-later
import { KeyRound, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { Spinner, Tooltip } from '@/components/ui/controls';
import { cn } from '@/lib/cn';

/**
 * A network action while it runs: what it is, git's progress (“Receiving objects 45%”), what
 * ssh says while it waits (touch your security key), and a button that stops it.
 */
export function NetProgress({
  label,
  phase,
  percent,
  notice,
  onStop,
  className,
}: {
  label: string;
  phase: string | null;
  percent: number | null;
  notice: string | null;
  onStop: () => void;
  className?: string;
}) {
  const { t } = useTranslation();
  const detail = phase ? `${phase}${percent !== null ? ` ${String(percent)}%` : ''}` : null;
  return (
    <div role="status" aria-label={label} className={cn('flex flex-col gap-1', className)}>
      <div className="flex items-center gap-2 text-[12px]">
        <Spinner className="size-3.5 shrink-0" />
        <span className="text-text shrink-0 font-semibold">{label}</span>
        <span className="text-subtle min-w-0 flex-1 truncate" data-git-progress>
          {detail}
        </span>
        <Tooltip content={t('git.stop')}>
          <button
            type="button"
            aria-label={t('git.stop')}
            onClick={onStop}
            className="text-muted hover:bg-text/[0.08] hover:text-text flex size-6 shrink-0 items-center justify-center rounded-md pointer-coarse:size-10 [&>svg]:size-3.5"
          >
            <X />
          </button>
        </Tooltip>
      </div>
      <div className="bg-text/[0.08] h-1 overflow-hidden rounded-full">
        <div
          className={cn(
            'bg-accent h-full rounded-full transition-[width]',
            percent === null && 'w-1/3 animate-pulse',
          )}
          style={percent !== null ? { width: `${String(percent)}%` } : undefined}
        />
      </div>
      {notice ? (
        <p className="text-warning flex items-start gap-1.5 text-[12px]">
          <KeyRound className="mt-0.5 size-3.5 shrink-0" />
          <span className="min-w-0 break-words">{notice}</span>
        </p>
      ) : null}
    </div>
  );
}
