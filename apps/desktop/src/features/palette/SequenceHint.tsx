// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * The hint while a key sequence waits for its next key (after the leader key, or the first
 * chord of a sequence): what was pressed, the keys that can come next with their actions, and
 * how to cancel. It takes neither the keyboard nor the mouse (clicks go through to what is under
 * it, and end the sequence). Desktop shows it at the bottom; phones and tablets at the top, clear
 * of the on-screen keyboard and the terminal's accessory bar.
 */
import { useTranslation } from 'react-i18next';

import { Kbd } from '@/components/ui/controls';
import { cn } from '@/lib/cn';
import { useBreakpoint } from '@/lib/platform';

import { KeyCaps } from './KeyCaps';
import { useSequence } from './sequences';
import { SHORTCUTS, type ShortcutId } from './shortcuts';

/** The most next keys listed; the rest are counted. */
const MAX_SHOWN = 18;

const LABELS = new Map<ShortcutId, string>(SHORTCUTS.map((s) => [s.id, s.label]));

export function SequenceHint() {
  const { t } = useTranslation();
  const pending = useSequence((s) => s.pending);
  const bp = useBreakpoint();
  if (!pending) return null;
  const shown = pending.next.slice(0, MAX_SHOWN);
  const hidden = pending.next.length - shown.length;
  // Right after the leader: pressed again, it goes through as the key itself.
  const again = pending.leader && pending.pressed.length === 1;
  const pressed = pending.pressed.join(' ');
  return (
    <div
      data-sequence-hint
      className={cn(
        'pointer-events-none fixed inset-x-0 z-[70] flex justify-center px-3',
        bp === 'desktop' ? 'bottom-6' : 'top-[calc(env(safe-area-inset-top)+3.5rem)]',
      )}
    >
      <div className="glass-pop animate-pop w-full max-w-[34rem] overflow-hidden rounded-[16px] border">
        <div className="flex items-center gap-2 px-3 pt-2.5 pb-2">
          <KeyCaps binding={pressed} />
          <span aria-hidden className="text-subtle text-[12px]">
            …
          </span>
          <span className="text-subtle ml-auto flex shrink-0 items-center gap-1.5 text-[12px]">
            <Kbd>Esc</Kbd>
            {t('sequence.cancel')}
          </span>
        </div>
        {/* Announced once per step: what was pressed and how many keys can follow. */}
        <p role="status" className="sr-only">
          {t('sequence.status', { keys: pressed, count: pending.next.length })}
        </p>
        <ul
          aria-label={t('sequence.nextKeys')}
          className="border-border grid max-h-[min(50dvh,22rem)] grid-cols-1 gap-x-4 gap-y-1 overflow-hidden border-t px-3 py-2 text-[12.5px] sm:grid-cols-2"
        >
          {shown.map((n) => (
            <li key={n.keys} className="flex min-w-0 items-center gap-2">
              <KeyCaps binding={n.keys} className="shrink-0" />
              <span className={cn('truncate', !n.action && 'text-muted')}>
                {n.action ? t(LABELS.get(n.action) ?? '') : t('sequence.more', { count: n.more })}
              </span>
            </li>
          ))}
          {again ? (
            <li className="flex min-w-0 items-center gap-2">
              <KeyCaps binding={pending.leaderText} className="shrink-0" />
              <span className="text-muted truncate">{t('sequence.sendLeader')}</span>
            </li>
          ) : null}
          {shown.length === 0 ? <li className="text-muted">{t('sequence.none')}</li> : null}
          {hidden > 0 ? (
            <li className="text-subtle">{t('sequence.hidden', { count: hidden })}</li>
          ) : null}
        </ul>
        {/* The time left; still while motion is reduced (the timeout runs all the same). */}
        <div
          key={pending.step}
          aria-hidden
          className="bg-accent/70 h-0.5 origin-left motion-reduce:hidden"
          style={{ animation: `tw-sequence-timeout ${String(pending.timeout)}ms linear forwards` }}
        />
      </div>
    </div>
  );
}
