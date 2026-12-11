// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * The guide: one chapter at a time, with a drawing, a few plain sentences and a way to try it.
 * The chapters are listed at the side on larger screens; Back and Next (or ← and →) step
 * through them.
 */
import { openUrl } from '@tauri-apps/plugin-opener';
import { ArrowLeft, ArrowRight, Check, ExternalLink } from 'lucide-react';
import { useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';

import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/overlay';
import { cn } from '@/lib/cn';
import { errorMessage } from '@/lib/ipc';
import { formatShortcut, isApple, usePlatform } from '@/lib/platform';

import { primaryBinding, useKeymap, type ShortcutId } from '../palette/shortcuts';
import { CHAPTER_ACTION, CHAPTER_DOCS, CHAPTER_ICON, rich } from './chapters';
import { GuideIllustration } from './Illustrations';
import { GUIDE_CHAPTERS, stepChapter, useGuide, type GuideChapter } from './store';

/** The current keys of a shortcut, as the guide's texts name them. */
function useKeys(): Record<string, string> {
  const platform = usePlatform();
  const keymap = useKeymap((s) => s.keymap);
  const key = (id: ShortcutId) => {
    const k = primaryBinding(keymap, id);
    return k ? formatShortcut(platform, k) : '';
  };
  return {
    lock: key('lock'),
    save: key('save'),
    palette: key('palette'),
    newTab: key('newTab'),
    settings: key('settings'),
    click: isApple(platform) ? '⌘+click' : 'Ctrl+click',
  };
}

function ChapterNav({ chapter }: { chapter: GuideChapter }) {
  const { t } = useTranslation();
  return (
    <nav aria-label={t('guide.chapters')} className="hidden max-w-[224px] flex-col gap-0.5 md:flex">
      {GUIDE_CHAPTERS.map((c, i) => (
        <button
          key={c}
          type="button"
          aria-current={c === chapter ? 'step' : undefined}
          onClick={() => useGuide.setState({ chapter: c })}
          className={cn(
            'flex h-8 items-center gap-2 rounded-[var(--radius-tab)] px-2.5 text-left text-[13px] font-medium transition-colors pointer-coarse:h-10 [&>svg]:size-3.5 [&>svg]:shrink-0',
            c === chapter
              ? 'bg-text/[0.08] text-text [&>svg]:text-accent-text'
              : 'text-muted hover:bg-text/[0.05] hover:text-text',
          )}
        >
          {CHAPTER_ICON[c]}
          <span className="truncate">
            <span className="sr-only">{`${String(i + 1)}. `}</span>
            {t(`guide.${c}.short`)}
          </span>
        </button>
      ))}
    </nav>
  );
}

export function GuideDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { t } = useTranslation();
  const chapter = useGuide((s) => s.chapter);
  const keys = useKeys();
  const top = useRef<HTMLDivElement>(null);
  const index = GUIDE_CHAPTERS.indexOf(chapter);
  const prev = stepChapter(chapter, -1);
  const next = stepChapter(chapter, 1);
  const action = CHAPTER_ACTION[chapter];
  const points = t(`guide.${chapter}.points`, { returnObjects: true, ...keys }) as unknown;
  const list = Array.isArray(points) ? (points as string[]) : [];

  // A new chapter starts at its top (the dialog's body scrolls, the page does not).
  useEffect(() => {
    let el = top.current?.parentElement ?? null;
    while (el && el.scrollHeight <= el.clientHeight) el = el.parentElement;
    el?.scrollTo({ top: 0 });
  }, [chapter]);

  // ← and → step through the chapters (unless a text field has the keys).
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
      const el = e.target as HTMLElement | null;
      if (el?.closest('input, textarea, [contenteditable="true"]')) return;
      const to =
        e.key === 'ArrowRight'
          ? stepChapter(useGuide.getState().chapter, 1)
          : e.key === 'ArrowLeft'
            ? stepChapter(useGuide.getState().chapter, -1)
            : null;
      if (!to) return;
      e.preventDefault();
      useGuide.setState({ chapter: to });
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open]);

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => (o ? undefined : onClose())}
      title={t('guide.title')}
      description={t('guide.progress', { current: index + 1, total: GUIDE_CHAPTERS.length })}
      // A fixed height: chapters of different lengths would otherwise resize and re-centre the
      // dialog at every step, which makes it jump.
      className="h-[min(88dvh,760px)] sm:h-[min(88dvh,720px)] sm:w-[min(94vw,820px)]"
      footer={
        <>
          <div className="mr-auto flex items-center gap-1.5" aria-hidden>
            {GUIDE_CHAPTERS.map((c, i) => (
              <span
                key={c}
                className={cn(
                  'h-1.5 rounded-full transition-all duration-200',
                  i === index ? 'bg-accent w-4' : 'bg-text/15 w-1.5',
                )}
              />
            ))}
          </div>
          <Button
            variant="ghost"
            disabled={!prev}
            onClick={() => prev && useGuide.setState({ chapter: prev })}
          >
            <ArrowLeft className="size-4" />
            {t('guide.back')}
          </Button>
          {next ? (
            <Button variant="primary" onClick={() => useGuide.setState({ chapter: next })}>
              {t('guide.next')}
              <ArrowRight className="size-4" />
            </Button>
          ) : (
            <Button variant="accent" onClick={onClose}>
              <Check className="size-4" />
              {t('guide.done')}
            </Button>
          )}
        </>
      }
    >
      <div className="grid gap-4 md:grid-cols-[minmax(168px,max-content)_1fr]">
        <ChapterNav chapter={chapter} />
        <div className="flex min-w-0 flex-col gap-4" data-guide-chapter={chapter}>
          <div ref={top}>
            <GuideIllustration chapter={chapter} />
          </div>
          <div aria-live="polite">
            <h3 className="flex items-center gap-2 text-[16px] font-semibold [&_svg]:size-4">
              <span className="text-accent-text">{CHAPTER_ICON[chapter]}</span>
              {t(`guide.${chapter}.title`)}
            </h3>
            <p className="mt-1 text-[13.5px] leading-relaxed text-pretty">
              {rich(t(`guide.${chapter}.lead`, keys))}
            </p>
          </div>
          {list.length > 0 ? (
            <ul className="text-muted flex flex-col gap-2 text-[13px] leading-relaxed">
              {list.map((p) => (
                <li key={p} className="flex gap-2.5 text-pretty">
                  <span className="bg-accent mt-[0.55em] size-1.5 shrink-0 rounded-full" />
                  <span>{rich(p)}</span>
                </li>
              ))}
            </ul>
          ) : null}
          <div className="flex flex-wrap gap-2">
            {action ? (
              <Button
                size="sm"
                variant="secondary"
                onClick={() => {
                  onClose();
                  action();
                }}
              >
                {t(`guide.${chapter}.action`)}
                <ArrowRight className="size-3.5" />
              </Button>
            ) : null}
            <Button
              size="sm"
              variant="ghost"
              onClick={() =>
                void openUrl(CHAPTER_DOCS[chapter]).catch((e: unknown) =>
                  toast.error(errorMessage(e)),
                )
              }
            >
              {t('guide.learnMore')}
              <ExternalLink className="size-3.5" />
            </Button>
          </div>
          {next ? null : (
            <p className="text-subtle border-border border-t pt-3 text-xs">
              {rich(t('guide.reopen'))}
            </p>
          )}
        </div>
      </div>
    </Dialog>
  );
}
