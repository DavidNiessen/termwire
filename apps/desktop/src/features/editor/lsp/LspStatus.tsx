// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * The status line's language server item: its state, and starting, restarting or its log; or,
 * when the language has a known server that is not installed, "Enable <Language> support"
 * (Termwire installs it into its own folder, with inline progress, and starts it for the pane),
 * or, for servers Termwire does not install, how to install one yourself (`LspInstall`).
 * A server that runs an outdated program in place of the known one (`'fallback'`) says so once
 * and offers Termwire's install of the current server, which then replaces it.
 */
import { Braces, Download, Loader2, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';

import type { LspServerInfo } from '@/lib/ipc';

import { Dialog, DropdownMenu, type MenuItemDef } from '@/components/ui/overlay';
import { cn } from '@/lib/cn';

import { LspInstallDialog, useRecheckOnFocus } from './LspInstall';
import {
  cancelInstall,
  formatBytes,
  installServer,
  languageName,
  offersReplacement,
  percent,
  serverStatus,
  useLspInstalls,
  type InstallState,
} from './installs';
import { restartServer, serverLog, stopServer, trustAndStart, useLsp } from './manager';

// Controls of the editor's status line (`pane-control`; see StatusBar).
const ITEM =
  'hover:bg-text/[0.08] hover:text-text pane-control flex min-w-0 shrink items-center gap-1.5 truncate px-1.5 transition-colors';

/** An install of server `id` that runs, as `<name> support… 42%` with a stop button. */
function InstallProgress({
  id,
  name,
  progress,
}: {
  id: string;
  name: string;
  progress: InstallState | undefined;
}) {
  const { t } = useTranslation();
  const pct = percent(progress);
  return (
    <span
      className="flex h-(--pane-control) min-w-0 shrink items-center gap-1 pl-1.5"
      data-lsp-installing
    >
      <Loader2 className="size-3.5 shrink-0 animate-spin" />
      <span
        className="truncate"
        role="progressbar"
        aria-label={t('lsp.installing', { name })}
        aria-valuenow={pct}
        aria-valuemin={0}
        aria-valuemax={100}
        title={t(`lsp.steps.${progress?.step ?? 'download'}`)}
      >
        {t('lsp.installingPct', { name, pct })}
      </span>
      <button
        type="button"
        className="hover:bg-text/[0.08] hover:text-text pane-control flex w-(--pane-control) shrink-0 items-center justify-center"
        aria-label={t('lsp.cancelInstall', { name })}
        title={t('lsp.cancelInstall', { name })}
        onClick={() => cancelInstall(id)}
      >
        <X className="size-3" />
      </button>
    </span>
  );
}

/** Servers whose outdated program was pointed out in this run (once each). */
const noticed = new Set<string>();

/** The size of `s`'s download as ` (358 MB)`, or nothing for npm packages (unknown). */
function downloadSize(s: LspServerInfo): string {
  return !s.managed || s.managed.needsNode ? '' : ` (${formatBytes(s.managed.downloadSize)})`;
}

/** Installs Termwire's server for `language` in place of the outdated program of `server`. */
function replace(server: LspServerInfo, language: string): void {
  void installServer(server, { label: languageName(language) });
}

/** Says once per run that `server` runs an outdated program, offering the current server. */
function useFallbackNotice(server: LspServerInfo | undefined, language: string): void {
  const { t } = useTranslation();
  const offer = offersReplacement(server) ? server : undefined;
  useEffect(() => {
    if (!offer || noticed.has(offer.id)) return;
    noticed.add(offer.id);
    const name = languageName(language);
    toast.warning(t('lsp.fallbackTitle', { language: name, command: offer.command }), {
      description: t('lsp.fallbackBody', { language: name, size: downloadSize(offer) }),
      duration: 30_000,
      action: { label: t('lsp.installButton'), onClick: () => replace(offer, language) },
    });
  }, [offer, language, t]);
}

export function LspStatus({
  uri,
  language,
  paneId,
}: {
  uri: string;
  language: string;
  /** The editor pane of the status line (a terminal for installing opens below it). */
  paneId: string;
}) {
  const { t } = useTranslation();
  const key = useLsp((s) => s.byUri[uri]);
  const st = useLsp((s) => (key ? s.states[key] : undefined));
  const missing = useLsp((s) =>
    key
      ? undefined
      : s.servers?.find((x) => x.enabled && x.path === null && x.languages.includes(language)),
  );
  // The server that serves this document, as installed.
  const running = useLsp((s) => (st ? s.servers?.find((x) => x.id === st.serverId) : undefined));
  const installId = missing?.id ?? running?.id;
  const progress = useLspInstalls((s) => (installId ? s[installId] : undefined));
  const [log, setLog] = useState<string[] | null>(null);
  const [install, setInstall] = useState(false);
  useRecheckOnFocus(Boolean(missing) && !progress);
  useFallbackNotice(running, language);
  if (missing) {
    const name = languageName(language);
    const status = serverStatus(missing);
    if (progress || missing.managed?.installing) {
      return <InstallProgress id={missing.id} name={name} progress={progress} />;
    }
    if (status === 'available' && missing.managed) {
      const size = downloadSize(missing);
      return (
        <button
          type="button"
          className={ITEM}
          title={t('lsp.enableHint', { server: missing.name, size })}
          data-lsp-missing={missing.command}
          onClick={() => void installServer(missing, { label: name, uri })}
        >
          <span className="text-accent-text truncate font-semibold">
            {t('lsp.enable', { name })}
          </span>
        </button>
      );
    }
    return (
      <>
        <button
          type="button"
          className={ITEM}
          title={t('lsp.installHint', { command: missing.command })}
          data-lsp-missing={missing.command}
          onClick={() => setInstall(true)}
        >
          <span className="truncate">{t('lsp.notEnabled')}</span>
          <span className="text-accent-text shrink-0 font-semibold">
            {status === 'needs' && missing.needs
              ? t('lsp.needsToolchain', { toolchain: missing.needs })
              : t('lsp.install', { command: missing.command })}
          </span>
        </button>
        {install ? (
          <LspInstallDialog server={missing} paneId={paneId} onClose={() => setInstall(false)} />
        ) : null}
      </>
    );
  }
  if (!key || !st) return null;
  // The current server is being installed in place of an outdated one.
  if (running && (progress || (running.fallback && running.managed?.installing))) {
    return <InstallProgress id={running.id} name={languageName(language)} progress={progress} />;
  }
  const outdated = offersReplacement(running) ? running : undefined;
  const replacement: MenuItemDef[] = outdated
    ? [
        {
          label: t('lsp.replaceServer', {
            language: languageName(language),
            size: downloadSize(outdated),
          }),
          icon: <Download />,
          onSelect: () => replace(outdated, language),
        },
        { separator: true },
      ]
    : [];
  const items: MenuItemDef[] =
    st.status === 'untrusted'
      ? [
          ...replacement,
          { label: t('lsp.startIn', { server: st.name }), onSelect: () => void trustAndStart(key) },
        ]
      : [
          ...replacement,
          { label: t('lsp.restart'), onSelect: () => void restartServer(key) },
          ...(st.status === 'running' || st.status === 'starting'
            ? [{ label: t('lsp.stop'), onSelect: () => void stopServer(key) }]
            : []),
          { separator: true as const },
          { label: t('lsp.showLog'), onSelect: () => setLog([...serverLog(key)]) },
        ];
  const dot =
    st.status === 'running'
      ? 'bg-success'
      : st.status === 'error'
        ? 'bg-danger'
        : st.status === 'untrusted' || st.status === 'stopped'
          ? 'bg-subtle'
          : 'bg-warning animate-pulse';
  const label =
    st.status === 'untrusted'
      ? t('lsp.notStarted', { server: st.name })
      : st.progress
        ? `${st.name} · ${st.progress}`
        : st.name;
  return (
    <>
      <DropdownMenu
        align="end"
        items={items}
        trigger={
          <button
            type="button"
            aria-label={t('lsp.status', { server: st.name, status: t(`lsp.states.${st.status}`) })}
            title={[
              outdated
                ? t('lsp.fallbackTitle', {
                    language: languageName(language),
                    command: outdated.command,
                  })
                : null,
              st.root,
              st.message,
            ]
              .filter(Boolean)
              .join('\n')}
            className="hover:bg-text/[0.08] hover:text-text pane-control flex max-w-72 min-w-0 shrink items-center gap-1.5 px-1.5 whitespace-nowrap transition-colors"
          >
            {st.progress ? (
              <Loader2 className="size-3.5 shrink-0 animate-spin" />
            ) : (
              <Braces className="size-3.5 shrink-0" />
            )}
            {outdated ? (
              <span className="text-warning shrink-0 font-semibold" data-lsp-outdated>
                {t('lsp.badge.fallback')}
              </span>
            ) : null}
            <span className="min-w-0 truncate">{label}</span>
            <span className={cn('size-1.5 shrink-0 rounded-full', dot)} aria-hidden />
          </button>
        }
      />
      {log ? (
        <Dialog
          open
          onOpenChange={(o) => !o && setLog(null)}
          title={t('lsp.logTitle', { server: st.name })}
          className="sm:max-w-3xl"
        >
          <pre className="bg-surface-2 border-border text-muted max-h-[60vh] overflow-auto rounded-[var(--radius-card)] border p-3 font-mono text-[11.5px] whitespace-pre-wrap">
            {log.length > 0 ? log.join('\n') : t('lsp.logEmpty')}
          </pre>
        </Dialog>
      ) : null}
    </>
  );
}
