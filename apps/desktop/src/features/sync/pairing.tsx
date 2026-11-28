// SPDX-License-Identifier: GPL-3.0-or-later
/** Shared pieces of device pairing (offering device and new device). */
import { Channel } from '@tauri-apps/api/core';
import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';

import { isCmdError, errorMessage, type PairingEvent } from '@/lib/ipc';

/** Whole percent of a transfer; 0 before the size is known. */
export function pairingPercent(done: number, total: number): number {
  if (total <= 0) return done > 0 ? 100 : 0;
  return Math.max(0, Math.min(100, Math.floor((done / total) * 100)));
}

/** A channel that forwards pairing events to `onEvent`. */
export function pairingChannel(onEvent: (e: PairingEvent) => void): Channel<PairingEvent> {
  const channel = new Channel<PairingEvent>();
  channel.onmessage = onEvent;
  return channel;
}

/** Status line of the new device while it pairs. */
export function joinStatus(e: PairingEvent | null, t: TFunction): string {
  switch (e?.type) {
    case 'connected':
      return t('lock.pairChecking', { address: e.address });
    case 'authenticated':
      return t('lock.pairReceiving', { percent: 0 });
    case 'progress':
      return t('lock.pairReceiving', { percent: pairingPercent(e.done, e.total) });
    case 'saving':
      return t('lock.pairSaving');
    default:
      return t('lock.pairConnecting');
  }
}

/**
 * User-facing message for a failed pairing on the new device; `last` is the last event
 * received, which tells a lost connection apart from an unreachable device.
 */
export function joinErrorMessage(
  e: unknown,
  t: TFunction,
  last: PairingEvent | null = null,
): string {
  if (!isCmdError(e)) return errorMessage(e);
  switch (e.code) {
    case 'network':
      return last && last.type !== 'connected' ? t('lock.pairLost') : t('lock.pairUnreachable');
    case 'authentication':
      return t('lock.pairWrongCode');
    case 'timeout':
      return t('lock.pairExpired');
    case 'cancelled':
      return t('lock.pairAborted');
    default:
      return e.message;
  }
}

/** Progress bar for a transfer. */
export function PairingProgress({ percent }: { percent: number }) {
  const { t } = useTranslation();
  return (
    <div
      className="bg-surface-4 h-1.5 w-full overflow-hidden rounded-full"
      role="progressbar"
      aria-label={t('sync.pairProgress')}
      aria-valuenow={percent}
      aria-valuemin={0}
      aria-valuemax={100}
    >
      <div className="bg-accent h-full transition-all" style={{ width: `${String(percent)}%` }} />
    </div>
  );
}

/** Live status of the new device while it pairs (shown under the form). */
export function JoinStatus({ event }: { event: PairingEvent | null }) {
  const { t } = useTranslation();
  const percent =
    event?.type === 'progress'
      ? pairingPercent(event.done, event.total)
      : event?.type === 'saving'
        ? 100
        : 0;
  return (
    <div className="flex flex-col gap-2" aria-live="polite">
      <p className="text-muted text-[13px]">{joinStatus(event, t)}</p>
      {event && event.type !== 'connected' ? <PairingProgress percent={percent} /> : null}
    </div>
  );
}
