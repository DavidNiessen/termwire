// SPDX-License-Identifier: GPL-3.0-or-later
/** Settings → Guide: take the tour again, or open one of its chapters. */
import { openUrl } from '@tauri-apps/plugin-opener';
import { ExternalLink, PlayCircle } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';

import { Button } from '@/components/ui/button';
import { Card, Heading, useSettingsMatch } from '@/components/ui/misc';
import { errorMessage } from '@/lib/ipc';

import { CHAPTER_DOCS, CHAPTER_ICON } from './chapters';
import { openGuide } from './store';
import { useGuideChapters } from './useChapters';

export function GuideSection() {
  const { t } = useTranslation();
  const { chapters } = useGuideChapters();
  const visible = useSettingsMatch(
    t('guide.settingsTitle'),
    t('guide.settingsDescription'),
    ...chapters.map((c) => t(`guide.${c}.title`)),
  );
  if (!visible) return null;
  return (
    <Card title={t('guide.settingsTitle')} id="guide">
      <p className="text-muted text-[13px]">{t('guide.settingsDescription')}</p>
      <div className="mt-4 flex flex-wrap gap-2">
        <Button variant="primary" onClick={() => openGuide()}>
          <PlayCircle className="size-4" />
          {t('guide.takeTour')}
        </Button>
        <Button
          variant="ghost"
          onClick={() =>
            void openUrl(CHAPTER_DOCS.welcome).catch((e: unknown) => toast.error(errorMessage(e)))
          }
        >
          {t('guide.readOnline')}
          <ExternalLink className="size-3.5" />
        </Button>
      </div>
      <Heading className="text-subtle mt-4 mb-2 text-[12px] font-medium">
        {t('guide.chapters')}
      </Heading>
      <div className="grid gap-2 sm:grid-cols-2">
        {chapters.map((c) => (
          <button
            key={c}
            type="button"
            onClick={() => openGuide(c)}
            className="border-border hover:bg-text/[0.05] flex items-start gap-3 rounded-[var(--radius-card)] border p-3 text-left transition-colors"
          >
            <span className="bg-accent-soft text-accent-text flex size-8 shrink-0 items-center justify-center rounded-[var(--radius-control)] [&>svg]:size-4">
              {CHAPTER_ICON[c]}
            </span>
            <span className="min-w-0">
              <span className="block text-[13px] font-semibold">{t(`guide.${c}.title`)}</span>
              <span className="text-muted mt-0.5 line-clamp-2 block text-xs">
                {t(`guide.${c}.summary`)}
              </span>
            </span>
          </button>
        ))}
      </div>
    </Card>
  );
}
