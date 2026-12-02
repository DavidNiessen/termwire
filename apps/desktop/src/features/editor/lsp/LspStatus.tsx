// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * The status line's language server item: its state, and starting, restarting or its log; or,
 * when the language has a known server that is not installed, a button that shows how to
 * install it (`LspInstall`).
 */
import { Braces, Loader2 } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { Dialog, DropdownMenu, type MenuItemDef } from '@/components/ui/overlay';
import { cn } from '@/lib/cn';

import { LspInstallDialog, useRecheckOnFocus } from './LspInstall';
import { restartServer, serverLog, stopServer, trustAndStart, useLsp } from './manager';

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
  const [log, setLog] = useState<string[] | null>(null);
  const [install, setInstall] = useState(false);
  useRecheckOnFocus(Boolean(missing));
  if (missing) {
    return (
      <>
        <button
          type="button"
          className="hover:bg-text/[0.08] hover:text-text flex h-5 min-w-0 shrink items-center gap-1.5 truncate rounded-md px-1.5 transition-colors"
          title={t('lsp.installHint', { command: missing.command })}
          data-lsp-missing={missing.command}
          onClick={() => setInstall(true)}
        >
          <span className="truncate">{t('lsp.notEnabled')}</span>
          <span className="text-accent-text shrink-0 font-semibold">
            {t('lsp.install', { command: missing.command })}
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
            className="hover:bg-text/[0.08] hover:text-text flex h-5 max-w-72 shrink-0 items-center gap-1.5 rounded-md px-1.5 whitespace-nowrap transition-colors"
          >
            {st.progress ? (
              <Loader2 className="size-3.5 animate-spin" />
            ) : (
              <Braces className="size-3.5" />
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
