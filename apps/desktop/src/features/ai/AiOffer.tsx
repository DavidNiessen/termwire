// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * After unlocking, offers once to set up the local AI when its model is not installed. "No
 * thanks" (or closing the dialog) is remembered in the AI settings and the offer never comes
 * back; it can still be turned on in Settings → Local AI. Features that need the model (the
 * editor's AI entries) open the same offer on request with `requestAiSetup`.
 */
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Brain, Download } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';
import { create } from 'zustand';

import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/overlay';
import { commands, errorMessage } from '@/lib/ipc';
import { usePlatform } from '@/lib/platform';
import { useSettings } from '@/lib/queries';

import { useGuide } from '../guide/store';
import { DEFAULT_AI_SETTINGS, type AiSettings } from './settings';

/** Time after unlocking before the offer appears, so it does not cover the unlock itself. */
const DELAY_MS = 1200;

/** A feature asked for the model: the offer shows now, even if it was declined before. */
const useOfferRequest = create<{ requested: boolean }>()(() => ({ requested: false }));

/** Shows the offer to set up the local AI now (if its model is not installed). */
export function requestAiSetup(): void {
  useOfferRequest.setState({ requested: true });
}

export function AiOffer() {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const platform = usePlatform();
  const { settings, loading, update } = useSettings<AiSettings>('ai', DEFAULT_AI_SETTINGS);
  const requested = useOfferRequest((s) => s.requested);
  const status = useQuery({
    queryKey: ['aiStatus'],
    queryFn: () => commands.aiStatus(),
    enabled: platform.localTerminal || requested,
  }).data;
  const [due, setDue] = useState(false);
  const [answered, setAnswered] = useState(false);
  // The guide's tour comes first after the first unlock; the offer waits until it is closed.
  const guideBusy = useGuide((s) => s.open || s.pending);
  const wanted =
    platform.localTerminal &&
    !loading &&
    status?.state === 'notInstalled' &&
    !settings.enabled &&
    !settings.offerDismissed;

  useEffect(() => {
    const timer = window.setTimeout(() => setDue(true), DELAY_MS);
    return () => window.clearTimeout(timer);
  }, []);
  // The answer (or turning the AI on in Settings meanwhile) ends the offer for good.
  const open =
    (requested && status?.state === 'notInstalled') || (due && wanted && !answered && !guideBusy);

  const decline = () => {
    setAnswered(true);
    useOfferRequest.setState({ requested: false });
    update({ offerDismissed: true });
  };
  const install = async () => {
    setAnswered(true);
    useOfferRequest.setState({ requested: false });
    update({ enabled: true, offerDismissed: true });
    try {
      await commands.aiInstall();
      toast.success(t('ai.offerInstalling'));
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      await qc.invalidateQueries({ queryKey: ['aiStatus'] });
    }
  };

  if (!open) return null;
  return (
    <Dialog
      open
      onOpenChange={(o) => (o ? undefined : decline())}
      title={t('ai.offerTitle')}
      description={t('ai.offerDescription')}
      footer={
        <>
          <Button variant="ghost" onClick={decline}>
            {t('ai.offerDecline')}
          </Button>
          <Button variant="primary" onClick={() => void install()}>
            <Download className="size-4" />
            {t('ai.offerInstall')}
          </Button>
        </>
      }
    >
      <div className="flex gap-3">
        <div className="bg-accent-soft text-accent-text flex size-9 shrink-0 items-center justify-center rounded-[var(--radius-control)]">
          <Brain className="size-[18px]" />
        </div>
        <ul className="text-muted grid list-disc gap-1 pl-4 text-[13px]">
          <li>{t('ai.offerPointAsk')}</li>
          <li>{t('ai.offerPointPrivate')}</li>
          <li>{t('ai.offerPointLater')}</li>
        </ul>
      </div>
    </Dialog>
  );
}
