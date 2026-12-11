// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Transfer progress in the file listing itself: a ring around the icon of the file being
 * copied (in the pane it comes from, and as a placeholder row in the folder it goes to until
 * it lands there). There is no separate transfer list: finished transfers refresh the panes and
 * clear themselves, failed ones say so in a notification.
 */
import { useQuery } from '@tanstack/react-query';
import { Check, File, X } from 'lucide-react';
import { useEffect, useRef, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';

import { cn } from '@/lib/cn';
import { EMPTY } from '@/lib/empty';
import { containerKey } from '@/features/containers/model';
import { commands, type Transfer } from '@/lib/ipc';

import { refreshListings } from './actions';
import { baseName, parentDir, samePath } from './paths';
import type { PaneSource } from './store';

/** Still moving bytes (or about to). */
export function isActive(t: Transfer): boolean {
  return t.state === 'queued' || t.state === 'running' || t.state === 'paused';
}

/** The transfer queue, polled quickly while something is moving. */
export function useTransfers(): Transfer[] {
  return (
    useQuery({
      queryKey: ['transfers'],
      queryFn: () => commands.transferList(),
      refetchInterval: (q) => ((q.state.data ?? []).some(isActive) ? 400 : 1500),
    }).data ?? EMPTY
  );
}

/** Where a pane's files are, as the core names the ends of a transfer. */
function transferPlace(s: PaneSource): string {
  if (s.kind === 'container') return `container:${containerKey(s)}`;
  return s.kind === 'remote' ? `host:${s.hostId}` : 'local';
}

/** The transfer copying `path` from or to `source`, preferring one that is still running. */
export function transferAt(
  transfers: Transfer[],
  source: PaneSource,
  path: string,
): Transfer | undefined {
  const place = transferPlace(source);
  const matches = transfers.filter(
    (t) =>
      (t.fromPlace === place && samePath(t.sourcePath, path)) ||
      (t.toPlace === place && samePath(t.destinationPath, path)),
  );
  return matches.find(isActive) ?? matches[matches.length - 1];
}

/** Running transfers into directory `dir` of `source` whose file is not listed there yet. */
export function incomingTo(
  transfers: Transfer[],
  source: PaneSource,
  dir: string,
  listed: string[],
): Transfer[] {
  const place = transferPlace(source);
  return transfers.filter((t) => {
    if (!isActive(t) || t.toPlace !== place) return false;
    const parent = parentDir(t.destinationPath);
    return (
      parent !== null &&
      samePath(parent, dir) &&
      !listed.some((p) => samePath(p, t.destinationPath))
    );
  });
}

/** 0…1, or `null` while the size is not known yet. */
function fraction(t: Transfer): number | null {
  if (t.state === 'done') return 1;
  if (t.state === 'queued') return null;
  if (!t.total) return null;
  return Math.min(1, Math.max(0, (t.done ?? 0) / t.total));
}

/**
 * The entry's icon with the transfer's progress drawn around it. While it runs, clicking it
 * cancels the transfer.
 */
export function TransferIcon({ transfer, children }: { transfer: Transfer; children: ReactNode }) {
  const { t } = useTranslation();
  const f = fraction(transfer);
  const active = isActive(transfer);
  const failed = transfer.state === 'failed';
  const R = 10;
  const C = 2 * Math.PI * R;
  const pct = f === null ? null : Math.round(f * 100);
  const label =
    transfer.state === 'running' && pct !== null
      ? t('sftp.transferProgress', { name: transfer.name, percent: pct })
      : `${transfer.name}: ${t(`sftp.state.${transfer.state}`)}`;
  const ring = (
    <span
      className={cn(
        // The icon's own 16px slot: the ring is drawn around it without moving the name.
        'relative grid size-4 shrink-0 place-items-center',
        active && 'group/transfer cursor-pointer',
      )}
      title={failed && transfer.error ? `${label} — ${transfer.error}` : label}
    >
      <svg
        className="pointer-events-none absolute -inset-[5px] size-[26px] -rotate-90"
        viewBox="0 0 24 24"
        aria-hidden
      >
        <circle cx="12" cy="12" r={R} fill="none" strokeWidth="2" className="stroke-surface-4" />
        <circle
          cx="12"
          cy="12"
          r={R}
          fill="none"
          strokeWidth="2"
          strokeLinecap="round"
          className={cn(
            'transition-[stroke-dashoffset] duration-300',
            failed
              ? 'stroke-danger'
              : transfer.state === 'done'
                ? 'stroke-success'
                : 'stroke-accent',
            f === null && active && 'origin-center animate-spin',
          )}
          strokeDasharray={f === null ? `${C * 0.25} ${C}` : C}
          strokeDashoffset={f === null ? 0 : C * (1 - f)}
        />
      </svg>
      <span
        className={cn(
          'grid place-items-center [&>svg]:size-3',
          active && 'group-hover/transfer:hidden',
        )}
      >
        {transfer.state === 'done' ? <Check className="text-success size-3" /> : children}
      </span>
      {active ? (
        <X className="text-danger hidden size-3 group-hover/transfer:block" aria-hidden />
      ) : null}
    </span>
  );
  if (!active) return ring;
  return (
    <button
      type="button"
      aria-label={t('sftp.cancelTransfer', { name: transfer.name })}
      className="grid shrink-0 rounded-full outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
      // The row selects on pointer down and opens on double click: keep those for the row.
      onPointerDown={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      onClick={(e) => {
        e.stopPropagation();
        void commands.transferCancel(transfer.id).catch(() => undefined);
      }}
    >
      {ring}
    </button>
  );
}

/** A row for a file that is still on its way into the listed folder. */
export function IncomingRow({ transfer }: { transfer: Transfer }) {
  const { t } = useTranslation();
  return (
    <div
      className="flex h-8 items-center gap-2.5 rounded-[var(--radius-tab)] px-2.5 whitespace-nowrap opacity-70 pointer-coarse:h-11"
      data-testid="incoming-transfer"
    >
      <TransferIcon transfer={transfer}>
        <File className="text-muted" />
      </TransferIcon>
      <span className="min-w-0 flex-1 truncate text-[13px]">
        {baseName(transfer.destinationPath)}
      </span>
      <span className="text-subtle shrink-0 text-xs">{t(`sftp.state.${transfer.state}`)}</span>
    </div>
  );
}

/** How long a finished transfer keeps its tick before it is cleared. */
const SHOW_DONE_MS = 1500;

/**
 * Watches the queue: refreshes the panes when something lands, reports failures once, and
 * clears finished transfers when nothing is moving any more.
 */
export function TransferWatcher() {
  const { t } = useTranslation();
  const transfers = useTransfers();
  const seen = useRef(new Map<string, Transfer['state']>());
  const active = transfers.some(isActive);
  const finished = transfers.some((x) => !isActive(x));
  useEffect(() => {
    let landed = false;
    for (const x of transfers) {
      const before = seen.current.get(x.id);
      if (before === x.state) continue;
      seen.current.set(x.id, x.state);
      if (x.state === 'done') landed = true;
      if (x.state === 'failed') {
        toast.error(t('sftp.transferFailed', { name: x.name }), {
          description: x.error ?? undefined,
        });
      }
    }
    if (landed) void refreshListings();
  }, [transfers, t]);
  useEffect(() => {
    if (active || !finished) return;
    const timer = window.setTimeout(() => {
      void commands.transferClearFinished().catch(() => undefined);
    }, SHOW_DONE_MS);
    return () => window.clearTimeout(timer);
  }, [active, finished]);
  return null;
}
