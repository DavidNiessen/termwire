// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Using your own installation of a language server (for servers Termwire does not install, such
 * as those that come with a toolchain, from the status line; for any server, from Settings): the
 * usual command for this platform, typed in a terminal below the editor for the user to run
 * (never run by Termwire), or copied; the server's install page; its settings. Termwire looks
 * for the server again when the window gets the focus back, or on "Check again".
 */
import { writeText } from '@tauri-apps/plugin-clipboard-manager';
import { openUrl } from '@tauri-apps/plugin-opener';
import { Copy, ExternalLink, RefreshCw, Settings, SquareTerminal } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';

import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/overlay';
import { errorMessage, type LspServerInfo } from '@/lib/ipc';
import i18n from '@/lib/i18n';
import { usePlatform } from '@/lib/platform';

import { openSettings } from '../../settings/open';
import { toTerminal } from '../run';
import { focusTerminalPane } from '../terminal';
import { installCommand, installUrl, LSP_SETTINGS_CARD } from './install';
import { refreshServers, useLsp } from './manager';

/** Looks for the servers again; says whether `id` is installed now. */
export async function checkInstalled(id: string): Promise<boolean> {
  await refreshServers();
  return (useLsp.getState().servers ?? []).some((s) => s.id === id && s.path !== null);
}

let lastCheck = 0;
/** Looks for the servers again, at most every few seconds. */
function recheck(): void {
  if (Date.now() - lastCheck < 3000) return;
  lastCheck = Date.now();
  void refreshServers();
}

/**
 * While a server is missing: looks for it again when the window gets the focus back (it may
 * have been installed in another app).
 */
export function useRecheckOnFocus(active: boolean): void {
  useEffect(() => {
    if (!active) return;
    window.addEventListener('focus', recheck);
    return () => window.removeEventListener('focus', recheck);
  }, [active]);
}

let watching: ReturnType<typeof setInterval> | null = null;
/**
 * After the install command was typed in a terminal: looks for server `id` every few seconds
 * (for ten minutes at most) and says so once it is there.
 */
function watchInstall(id: string, name: string): void {
  if (watching) clearInterval(watching);
  const until = Date.now() + 10 * 60_000;
  const timer = setInterval(() => {
    if (Date.now() > until) {
      clearInterval(timer);
      if (watching === timer) watching = null;
      return;
    }
    void checkInstalled(id).then((found) => {
      if (!found || watching !== timer) return;
      clearInterval(timer);
      watching = null;
      toast.success(i18n.t('lsp.found', { server: name }));
    });
  }, 5000);
  watching = timer;
}

/** Types `command` (without Enter) in the terminal below editor pane `paneId`, focused. */
function typeInTerminal(paneId: string, command: string): boolean {
  const id = toTerminal(paneId, command, false);
  if (id) focusTerminalPane(id);
  return id !== null;
}

export function LspInstallDialog({
  server,
  paneId,
  onClose,
}: {
  server: LspServerInfo;
  /** The editor pane whose status line asked (the terminal opens below it); none: no terminal. */
  paneId?: string;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const platform = usePlatform();
  const [checking, setChecking] = useState(false);
  const command = installCommand(server.id, platform.kind);
  const url = installUrl(server.id);

  const copy = async () => {
    if (!command) return;
    try {
      await writeText(command);
      toast.success(t('lsp.copied'));
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };
  const checkAgain = async () => {
    setChecking(true);
    const found = await checkInstalled(server.id);
    setChecking(false);
    if (found) {
      toast.success(t('lsp.found', { server: server.name }));
      onClose();
    } else {
      toast.info(t('lsp.stillMissing', { command: server.command }));
    }
  };

  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={t('lsp.ownTitle', { server: server.name })}
      description={t(server.managed ? 'lsp.ownIntroManaged' : 'lsp.installIntro', {
        command: server.command,
        languages: server.languages.join(', '),
      })}
      footer={
        <>
          {paneId ? (
            <Button
              variant="ghost"
              onClick={() => {
                onClose();
                openSettings('editor', LSP_SETTINGS_CARD);
              }}
            >
              <Settings className="size-4" />
              {t('lsp.openSettings')}
            </Button>
          ) : null}
          <Button variant="secondary" loading={checking} onClick={() => void checkAgain()}>
            {checking ? null : <RefreshCw className="size-4" />}
            {t('lsp.checkAgain')}
          </Button>
        </>
      }
    >
      <div className="grid gap-3">
        {server.needs ? (
          <p className="text-[13px]" data-lsp-needs>
            {t('lsp.needsBody', { server: server.name, toolchain: server.needs })}
          </p>
        ) : null}
        {command ? (
          <>
            <p className="text-muted text-[13px]">
              {t(paneId ? 'lsp.installRun' : 'lsp.installRunCopy')}
            </p>
            <div className="bg-surface-2 border-border flex items-center gap-2 rounded-[var(--radius-control)] border py-1 pr-1 pl-2.5">
              <code
                data-lsp-install-command
                className="min-w-0 flex-1 overflow-x-auto font-mono text-[12.5px] whitespace-nowrap select-text"
              >
                {command}
              </code>
              <Button
                size="icon-sm"
                variant="ghost"
                aria-label={t('lsp.copyCommand')}
                title={t('lsp.copyCommand')}
                onClick={() => void copy()}
              >
                <Copy className="size-3.5" />
              </Button>
            </div>
            <div className="flex flex-wrap gap-2">
              {paneId ? (
                <Button
                  size="sm"
                  variant="accent"
                  onClick={() => {
                    if (!typeInTerminal(paneId, command)) return;
                    watchInstall(server.id, server.name);
                    onClose();
                  }}
                >
                  <SquareTerminal className="size-4" />
                  {t('lsp.runInTerminal')}
                </Button>
              ) : null}
              {url ? (
                <Button size="sm" variant="ghost" onClick={() => void openUrl(url)}>
                  <ExternalLink className="size-4" />
                  {t('lsp.installPage')}
                </Button>
              ) : null}
            </div>
          </>
        ) : (
          <>
            <p className="text-muted text-[13px]">{t('lsp.installNoCommand')}</p>
            {url ? (
              <div>
                <Button size="sm" variant="secondary" onClick={() => void openUrl(url)}>
                  <ExternalLink className="size-4" />
                  {t('lsp.installPage')}
                </Button>
              </div>
            ) : null}
          </>
        )}
        <p className="text-subtle text-[12px]">{t('lsp.installAfter')}</p>
      </div>
    </Dialog>
  );
}
