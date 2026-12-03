// SPDX-License-Identifier: GPL-3.0-or-later
/** Settings → About: version, updates and links. */
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { openUrl } from '@tauri-apps/plugin-opener';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';

import { Logo } from '@/components/Logo';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/misc';
import { commands, errorMessage } from '@/lib/ipc';
import { usePlatform } from '@/lib/platform';

export function AboutSection() {
  const { t } = useTranslation();
  const platform = usePlatform();
  const qc = useQueryClient();
  const update = useQuery({
    queryKey: ['update'],
    queryFn: () => commands.updateCheck(),
    enabled: false,
  });
  return (
    <Card title={t('settings.about')}>
      <div className="flex items-center gap-4">
        <Logo className="size-14" />
        <div>
          <div className="text-[15px] font-semibold">Termwire</div>
          <div className="text-muted text-[13px]">
            {t('settings.version', { version: platform.version })} · {platform.kind} {platform.arch}
          </div>
          <div className="text-subtle text-xs">GPL-3.0-or-later</div>
        </div>
      </div>
      <p className="text-muted mt-4 text-[13px]">{t('settings.aboutText')}</p>
      <div className="mt-4 flex flex-wrap gap-2">
        {!platform.mobile ? (
          <Button
            loading={update.isFetching}
            onClick={() =>
              void qc
                .query({ queryKey: ['update'], queryFn: () => commands.updateCheck() })
                .then((u) => {
                  if (u)
                    toast(t('settings.updateAvailable', { version: u.version }), {
                      action: {
                        label: t('settings.install'),
                        onClick: () => void commands.updateInstall(),
                      },
                    });
                  else toast.success(t('settings.upToDate'));
                })
                .catch((e: unknown) => toast.error(errorMessage(e)))
            }
          >
            {t('settings.checkUpdates')}
          </Button>
        ) : null}
        <Button
          variant="ghost"
          onClick={() =>
            void openUrl('https://github.com/DavidNiessen/termwire').catch((e: unknown) =>
              toast.error(errorMessage(e)),
            )
          }
        >
          {t('settings.sourceCode')}
        </Button>
        <Button
          variant="ghost"
          onClick={() =>
            void openUrl('https://github.com/DavidNiessen/termwire/security/policy').catch(
              (e: unknown) => toast.error(errorMessage(e)),
            )
          }
        >
          {t('settings.securityPolicy')}
        </Button>
      </div>
    </Card>
  );
}
