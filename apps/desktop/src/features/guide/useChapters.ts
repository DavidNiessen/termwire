// SPDX-License-Identifier: GPL-3.0-or-later
/** The guide's chapters this device shows: the quick terminal's only where there is one. */
import { useMemo } from 'react';

import { usePlatform } from '@/lib/platform';

import { hotkeyCaps } from '../quick/hotkey';
import { useQuickAvailable, useQuickTerminal } from '../quick/status';
import { GUIDE_CHAPTERS, type GuideChapter } from './store';

export interface GuideChapters {
  /** In the order the tour shows them. */
  chapters: readonly GuideChapter[];
  /** Still finding out which chapters there are. */
  loading: boolean;
}

export function useGuideChapters(): GuideChapters {
  const possible = useQuickAvailable();
  const quick = useQuickTerminal(possible);
  const hasQuick = possible && quick.data?.supported === true;
  const chapters = useMemo(
    () => (hasQuick ? GUIDE_CHAPTERS : GUIDE_CHAPTERS.filter((c) => c !== 'quick')),
    [hasQuick],
  );
  return { chapters, loading: possible && quick.isLoading };
}

/** The quick terminal's shortcut as text (`Ctrl+Alt+\``, `⌃⌥\``), if it works now. */
export function useQuickKeys(): string | null {
  const platform = usePlatform();
  const quick = useQuickTerminal(useQuickAvailable());
  const data = quick.data;
  if (!data?.registered || !data.settings.hotkey) return null;
  const apple = platform.kind === 'macos';
  const kind = apple || platform.kind === 'windows' ? platform.kind : 'linux';
  return hotkeyCaps(data.settings.hotkey, kind as 'macos' | 'windows' | 'linux').join(
    apple ? '' : '+',
  );
}
