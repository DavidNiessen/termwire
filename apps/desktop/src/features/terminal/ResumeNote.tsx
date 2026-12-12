// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * The note at the top of a reopened terminal about the program it runs again (see `resume.ts`):
 * asking first ("Run vim notes.md again?"), telling it ran, or that it could not. Floats over
 * the terminal (the terminal keeps its size) and never takes the focus from it.
 */
import { History, Settings2, X } from 'lucide-react';
import { useEffect } from 'react';
import { useTranslation } from 'react-i18next';

import { Button } from '@/components/ui/button';

import { openSettings } from '../settings/open';
import { resumeLabel, type ResumeProgram } from './resume';

export interface ResumeNoteState {
  kind: 'ask' | 'resumed' | 'failed';
  program: ResumeProgram;
}

/** How long a note that needs no answer stays. */
const SHOWN_MS = 12_000;

export function ResumeNote({
  note,
  onAnswer,
  onClose,
}: {
  note: ResumeNoteState;
  /** The answer to the question (`ask`). */
  onAnswer: (yes: boolean) => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const ask = note.kind === 'ask';
  useEffect(() => {
    if (ask) return;
    const timer = setTimeout(onClose, SHOWN_MS);
    return () => clearTimeout(timer);
  }, [ask, note, onClose]);
  const program = resumeLabel(note.program);
  const text =
    note.kind === 'ask'
      ? t('terminal.resume.ask')
      : note.kind === 'resumed'
        ? t('terminal.resume.resumed')
        : t('terminal.resume.failed');
  return (
    <div className="pointer-events-none absolute inset-x-0 top-0 z-20 flex justify-center px-3 pt-3">
      <div
        role={ask ? 'alertdialog' : 'status'}
        aria-live="polite"
        aria-label={`${text} ${program}`}
        data-testid="resume-note"
        className="glass-pop text-text pointer-events-auto flex max-w-[min(100%,36rem)] flex-wrap items-center gap-x-2 gap-y-1.5 rounded-[var(--radius-card)] border py-1.5 pr-1.5 pl-3 text-[13px]"
      >
        <History
          aria-hidden
          className={note.kind === 'failed' ? 'text-danger size-4' : 'text-muted size-4'}
        />
        <span className="flex min-w-0 grow basis-56 items-baseline gap-1.5">
          <span className="text-muted shrink-0">{text}</span>
          <code
            className="text-text min-w-0 truncate font-mono text-[12.5px]"
            title={note.program.argv.join(' ')}
          >
            {program}
          </code>
        </span>
        <span className="ml-auto flex shrink-0 items-center gap-1">
          {ask ? (
            <>
              <Button size="sm" variant="ghost" onClick={() => onAnswer(false)}>
                {t('terminal.resume.decline')}
              </Button>
              <Button size="sm" variant="primary" onClick={() => onAnswer(true)}>
                {t('terminal.resume.run')}
              </Button>
            </>
          ) : (
            <Button
              size="sm"
              variant="ghost"
              onClick={() => {
                onClose();
                openSettings('general');
              }}
            >
              <Settings2 aria-hidden />
              {t('terminal.resume.settings')}
            </Button>
          )}
          {ask ? null : (
            <Button
              size="icon-sm"
              variant="ghost"
              aria-label={t('common.close')}
              title={t('common.close')}
              onClick={onClose}
            >
              <X className="size-3.5" aria-hidden />
            </Button>
          )}
        </span>
      </div>
    </div>
  );
}
