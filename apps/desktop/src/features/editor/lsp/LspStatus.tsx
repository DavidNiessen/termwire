// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * The status line's language server item: its state, and starting, restarting or its log; or,
 * when the language has a known server that is not installed, "Enable <Language> support"
 * (Termwire installs it into its own folder, with inline progress, and starts it for the pane),
 * or, for servers Termwire does not install, how to install one yourself (`LspInstall`).
 */
import { Braces, Loader2, X } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { Dialog, DropdownMenu, type MenuItemDef } from '@/components/ui/overlay';
import { cn } from '@/lib/cn';

import { LspInstallDialog, useRecheckOnFocus } from './LspInstall';
import {
  cancelInstall,
  formatBytes,
  installServer,
  languageName,
  percent,
  serverStatus,
  useLspInstalls,
} from './installs';
import { restartServer, serverLog, stopServer, trustAndStart, useLsp } from './manager';

const ITEM =
  'hover:bg-text/[0.08] hover:text-text flex h-5 min-w-0 shrink items-center gap-1.5 truncate rounded-md px-1.5 transition-colors';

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
  const progress = useLspInstalls((s) => (missing ? s[missing.id] : undefined));
  const [log, setLog] = useState<string[] | null>(null);
  const [install, setInstall] = useState(false);
  useRecheckOnFocus(Boolean(missing) && !progress);
  if (missing) {
    const name = languageName(language);
    const status = serverStatus(missing);
    if (progress || missing.managed?.installing) {
      const pct = percent(progress);
      return (
        <span className="flex h-5 min-w-0 shrink items-center gap-1.5 px-1.5" data-lsp-installing>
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
            className="hover:bg-text/[0.08] hover:text-text flex size-4 shrink-0 items-center justify-center rounded"
            aria-label={t('lsp.cancelInstall', { name })}
            title={t('lsp.cancelInstall', { name })}
            onClick={() => cancelInstall(missing.id)}
          >
            <X className="size-3" />
          </button>
        </span>
      );
    }
    if (status === 'available' && missing.managed) {
      const size = missing.managed.needsNode
        ? ''
        : ` (${formatBytes(missing.managed.downloadSize)})`;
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
  const items: MenuItemDef[] =
    st.status === 'untrusted'
      ? [{ label: t('lsp.startIn', { server: st.name }), onSelect: () => void trustAndStart(key) }]
      : [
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
            title={[st.root, st.message].filter(Boolean).join('\n')}
            className="hover:bg-text/[0.08] hover:text-text flex h-5 max-w-72 min-w-0 shrink items-center gap-1.5 rounded-md px-1.5 whitespace-nowrap transition-colors"
          >
            {st.progress ? (
              <Loader2 className="size-3.5 shrink-0 animate-spin" />
            ) : (
              <Braces className="size-3.5 shrink-0" />
            )}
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
          <pre className="bg-surface-2 border-border text-muted max-h-[60vh] overflow-auto rounded-xl border p-3 font-mono text-[11.5px] whitespace-pre-wrap">
            {log.length > 0 ? log.join('\n') : t('lsp.logEmpty')}
          </pre>
        </Dialog>
      ) : null}
    </>
  );
}
