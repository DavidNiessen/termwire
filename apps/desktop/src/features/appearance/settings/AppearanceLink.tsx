// SPDX-License-Identifier: GPL-3.0-or-later
/** A pointer from another settings section to where its look is set in Appearance. */
import { ArrowRight } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { Button } from '@/components/ui/button';
import { Row } from '@/components/ui/misc';

import { openAppearance, type AppearanceTab } from './tab';

export function AppearanceLink({ tab }: { tab: Extract<AppearanceTab, 'terminal' | 'editor'> }) {
  const { t } = useTranslation();
  return (
    <Row label={t('appearance.linkLabel')} description={t(`appearance.linkHint.${tab}`)}>
      <Button size="sm" variant="ghost" onClick={() => openAppearance(tab)}>
        {t('settings.appearance')}
        <ArrowRight />
      </Button>
    </Row>
  );
}
