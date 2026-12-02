// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Settings → Editor → Open files with Termwire: make the editor the OS's app for groups of
 * file types, as far as each OS allows (desktop only).
 */
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { openUrl } from '@tauri-apps/plugin-opener';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';

import { Button } from '@/components/ui/button';
import { Badge, Switch } from '@/components/ui/controls';
import { Card, Row } from '@/components/ui/misc';
import { commands, errorMessage } from '@/lib/ipc';
import type {
  FileAssociation,
  FileAssociationsStatus_Serialize as FileAssociationsStatus,
} from '@/lib/ipc/bindings';
import { usePlatform } from '@/lib/platform';

const GUIDE_URL = 'https://termwire.niessen.dev/guide/editor#termwire-as-the-default-app-for-files';

const KEY = ['fileAssociations'] as const;

export function FileAssociationsCard() {
  const { t } = useTranslation();
  const platform = usePlatform();
  const qc = useQueryClient();
  const [busy, setBusy] = useState<FileAssociation | null>(null);
  const status = useQuery({
    queryKey: KEY,
    queryFn: () => commands.fileAssociationsStatus(),
    enabled: !platform.mobile,
  });
  if (platform.mobile) return null;

  const set = (id: FileAssociation, enabled: boolean) => {
    setBusy(id);
    commands
      .fileAssociationsSet(id, enabled)
      .then((s: FileAssociationsStatus) => qc.setQueryData(KEY, s))
      .catch((e: unknown) => toast.error(t('fileAssociations.failed', { error: errorMessage(e) })))
      .finally(() => setBusy(null));
  };

  const windows = platform.kind === 'windows';
  const intro = windows
    ? t('fileAssociations.introWindows')
    : platform.kind === 'macos'
      ? t('fileAssociations.introMacos')
      : t('fileAssociations.introLinux');
  const note = windows
    ? t('fileAssociations.windowsNote')
    : platform.kind === 'macos'
      ? t('fileAssociations.macosNote')
      : t('fileAssociations.linuxNote');

  return (
    <Card
      title={t('fileAssociations.title')}
      actions={
        <Button size="sm" variant="ghost" onClick={() => void openUrl(GUIDE_URL)}>
          {t('fileAssociations.learnMore')}
        </Button>
      }
    >
      <p className="text-muted mb-2 text-[13px]">{intro}</p>
      {(status.data?.associations ?? []).map((a) => {
        const label = t(`fileAssociations.${a.id}`);
        return (
          <div key={a.id}>
            <Row label={label} description={t(`fileAssociations.${a.id}Hint`)}>
              <div className="flex items-center gap-2">
                {a.enabled && a.isDefault === true ? (
                  <Badge tone="success">{t('fileAssociations.isDefault')}</Badge>
                ) : null}
                <Switch
                  label={label}
                  checked={a.enabled}
                  disabled={busy !== null}
                  onCheckedChange={(v) => set(a.id, v)}
                />
              </div>
            </Row>
            {a.enabled && a.isDefault === false ? (
              <div className="text-warning mb-2 flex flex-wrap items-center gap-2 text-[13px]">
                <span>
                  {windows
                    ? t('fileAssociations.notDefaultWindows')
                    : t('fileAssociations.notDefault')}
                </span>
                {status.data?.hasOsSettings ? (
                  <Button
                    size="sm"
                    onClick={() =>
                      void commands
                        .defaultTerminalOpenSettings()
                        .catch((e: unknown) => toast.error(errorMessage(e)))
                    }
                  >
                    {t('fileAssociations.openSettings')}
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
