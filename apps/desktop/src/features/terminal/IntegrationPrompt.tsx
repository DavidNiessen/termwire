// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Asks, on connecting to a host whose shell integration setting is Ask, whether to load it.
 * Yes and No are kept on the host (a quick connection has none: they apply to this session);
 * closing the dialog keeps asking next time.
 */
import { Blocks } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/overlay';

export function IntegrationPrompt({
  host,
  saved,
  onEnable,
  onDecline,
  onClose,
}: {
  /** The host's name, as the tab shows it. */
  host: string;
  /** The answer is remembered on a saved host. */
  saved: boolean;
  onEnable: () => void;
  onDecline: () => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={t('terminal.integrationPrompt.title', { host })}
      description={
        saved ? t('terminal.integrationPrompt.remembered') : t('terminal.integrationPrompt.once')
      }
      footer={
        <>
          <Button variant="ghost" onClick={onDecline}>
            {saved ? t('terminal.integrationPrompt.never') : t('terminal.integrationPrompt.no')}
          </Button>
          <Button variant="primary" onClick={onEnable} autoFocus>
            {t('terminal.integrationPrompt.enable')}
          </Button>
        </>
      }
    >
      <div className="flex gap-3 text-[13px]">
        <Blocks className="text-accent mt-0.5 size-5 flex-none" aria-hidden />
        <div className="text-muted grid gap-2">
          <p>{t('terminal.integrationPrompt.what')}</p>
          <p>{t('terminal.integrationPrompt.how')}</p>
        </div>
      </div>
    </Dialog>
  );
}
