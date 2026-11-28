// SPDX-License-Identifier: GPL-3.0-or-later
/** Settings → Terminal → Default terminal: register Vaultport with the OS, as far as it allows. */
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { openUrl } from '@tauri-apps/plugin-opener';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';

import { Button } from '@/components/ui/button';
import { Switch } from '@/components/ui/controls';
import { Card, Row } from '@/components/ui/misc';
import { commands, errorMessage } from '@/lib/ipc';
import type {
  DefaultTerminalStatus_Serialize as DefaultTerminalStatus,
  OsIntegration,
} from '@/lib/ipc/bindings';
import { usePlatform } from '@/lib/platform';

const GUIDE_URL = 'https://vaultport.niessen.dev/guide/default-terminal';

const KEY = ['defaultTerminal'] as const;

export function DefaultTerminalCard() {
  const { t } = useTranslation();
  const platform = usePlatform();
  const qc = useQueryClient();
  const [busy, setBusy] = useState<OsIntegration | null>(null);
  const status = useQuery({
    queryKey: KEY,
    queryFn: () => commands.defaultTerminalStatus(),
    enabled: !platform.mobile,
  });
  if (platform.mobile) return null;

  const set = (id: OsIntegration, enabled: boolean) => {
    setBusy(id);
    commands
      .defaultTerminalSet(id, enabled)
      .then((s: DefaultTerminalStatus) => qc.setQueryData(KEY, s))
      .catch((e: unknown) => toast.error(t('defaultTerminal.failed', { error: errorMessage(e) })))
      .finally(() => setBusy(null));
  };

  const intro =
    platform.kind === 'windows'
      ? t('defaultTerminal.introWindows')
      : platform.kind === 'macos'
        ? t('defaultTerminal.introMacos')
        : t('defaultTerminal.introLinux');
  const note =
    platform.kind === 'windows'
      ? t('defaultTerminal.windowsNote')
      : platform.kind === 'macos'
        ? t('defaultTerminal.macosNote')
        : t('defaultTerminal.linuxNote');

  return (
    <Card
      title={t('defaultTerminal.title')}
      actions={
        <Button size="sm" variant="ghost" onClick={() => void openUrl(GUIDE_URL)}>
          {t('defaultTerminal.learnMore')}
        </Button>
      }
    >
      <p className="text-muted mb-2 text-[13px]">{intro}</p>
      {(status.data?.integrations ?? []).map((i) => {
        const label = t(`defaultTerminal.${i.id}`);
        return (
          <div key={i.id}>
            <Row label={label} description={t(`defaultTerminal.${i.id}Hint`)}>
              <Switch
                label={label}
                checked={i.enabled}
                disabled={busy !== null}
                onCheckedChange={(v) => set(i.id, v)}
              />
            </Row>
            {i.enabled && i.isDefault === false ? (
              <div className="text-warning mb-2 flex flex-wrap items-center gap-2 text-[13px]">
                <span>{t('defaultTerminal.notDefault')}</span>
                {status.data?.hasOsSettings ? (
                  <Button
                    size="sm"
                    onClick={() =>
                      void commands
                        .defaultTerminalOpenSettings()
                        .catch((e: unknown) => toast.error(errorMessage(e)))
                    }
                  >
                    {t('defaultTerminal.openSettings')}
                  </Button>
                ) : null}
              </div>
            ) : null}
          </div>
        );
      })}
      <p className="text-subtle mt-3 text-xs">{note}</p>
    </Card>
  );
}
