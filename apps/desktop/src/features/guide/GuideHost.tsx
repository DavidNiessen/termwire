// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Shows the guide when asked (`openGuide`) and, once per vault, after unlocking: the whole tour
 * for a vault without hosts yet (someone new), a toast that points to it for a vault already in
 * use. Closing the tour, at any chapter, counts as seen.
 */
import { useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';

import { useHosts, useSettings } from '@/lib/queries';

import { GuideDialog } from './GuideDialog';
import {
  DEFAULT_GUIDE_SETTINGS,
  GUIDE_DOC,
  GUIDE_VERSION,
  closeGuide,
  firstRunAction,
  openGuide,
  useGuide,
  type GuideSettings,
} from './store';

/** Time after unlocking before the tour opens, so it does not cover the unlock itself. */
const DELAY_MS = 600;

export function GuideHost() {
  const { t } = useTranslation();
  const open = useGuide((s) => s.open);
  const { settings, loading, update } = useSettings<GuideSettings>(
    GUIDE_DOC,
    DEFAULT_GUIDE_SETTINGS,
  );
  const hosts = useHosts();
  const decided = useRef(false);
  const timer = useRef<number | undefined>(undefined);

  useEffect(() => {
    if (decided.current || loading || hosts.isLoading) return;
    decided.current = true;
    const action = firstRunAction(settings, hosts.data?.length ?? 0);
    if (action === 'tour') {
      timer.current = window.setTimeout(() => {
        openGuide();
        useGuide.setState({ pending: false });
      }, DELAY_MS);
      return;
    }
    if (action === 'mention') {
      update({ seenVersion: GUIDE_VERSION });
      toast(t('guide.mention'), {
        duration: 15_000,
        action: { label: t('guide.open'), onClick: () => openGuide() },
      });
    }
    useGuide.setState({ pending: false });
  }, [loading, hosts.isLoading, hosts.data, settings, update, t]);

  // Locked or another vault: the next one decides again.
  useEffect(
    () => () => {
      window.clearTimeout(timer.current);
      useGuide.setState({ open: false, pending: true });
    },
    [],
  );

  const close = () => {
    closeGuide();
    if (settings.seenVersion < GUIDE_VERSION) update({ seenVersion: GUIDE_VERSION });
  };
  return <GuideDialog open={open} onClose={close} />;
}
