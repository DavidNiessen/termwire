// SPDX-License-Identifier: GPL-3.0-or-later
/** A shortcut drawn as key caps: one per key, and a sequence's chords one after the other. */
import { Fragment } from 'react';
import { useTranslation } from 'react-i18next';

import { Kbd } from '@/components/ui/controls';
import { cn } from '@/lib/cn';
import { formatShortcut, usePlatform } from '@/lib/platform';

import { LEADER, bindingChords } from './shortcuts';

export function KeyCaps({ binding, className }: { binding: string; className?: string }) {
  const { t } = useTranslation();
  const platform = usePlatform();
  const chords = bindingChords(binding);
  return (
    <span className={cn('flex items-center gap-1', className)}>
      {chords.map((chord, c) => (
        <Fragment key={`${chord}-${String(c)}`}>
          {c > 0 ? (
            // Between the chords of a sequence: pressed one after the other.
            <>
              <span aria-hidden className="text-subtle px-0.5 text-[11px]">
                ›
              </span>
              <span className="sr-only">{t('shortcuts.then')}</span>
            </>
          ) : null}
          {chord === LEADER ? (
            <Kbd>{t('shortcuts.leaderKey')}</Kbd>
          ) : (
            formatShortcut(platform, chord)
              .split(/(?<=.)\+|(?=[⌘⌥⇧⌃])/)
              .filter(Boolean)
              .map((k, i) => <Kbd key={`${k}-${String(i)}`}>{k}</Kbd>)
          )}
        </Fragment>
      ))}
    </span>
  );
}
