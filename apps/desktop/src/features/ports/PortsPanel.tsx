// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * The Ports view of the terminal side panel: the ports the terminal's programs listen on
 * (found in its output and, on a Linux SSH host, read from `/proc/net/tcp` while the view is
 * open) with what can be done with each: forward and open it, open it, copy its address,
 * stop its forward, or save it as a forwarding rule.
 */
import { useQuery } from '@tanstack/react-query';
import { BookmarkPlus, Copy, EthernetPort, ExternalLink, RefreshCw, Square } from 'lucide-react';
import { useMemo, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/controls';
import { cn } from '@/lib/cn';
import { EMPTY } from '@/lib/empty';
import { commands } from '@/lib/ipc';
import { useForwards, useHosts } from '@/lib/queries';
import type { TerminalTab } from '@/stores/app';

import type { TerminalSettings } from '../terminal/settings';
import {
  copyPortUrl,
  forwardAndOpen,
  forwardsKey,
  openPort,
  saveAsRule,
  stopForward,
  stopRule,
  type PortsReach,
} from './actions';
import { portRows, type PortRow } from './rows';
import { terminalPorts, usePorts } from './store';

/** How often the machine's listening ports are read while the view is open. */
const LISTENING_MS = 5000;
/** How often the forwards are checked while the view is open (they end with a connection). */
const FORWARDS_MS = 3000;

export function PortsPanel({
  tab,
  reach,
  settings,
}: {
  tab: TerminalTab;
  reach: PortsReach;
  settings: TerminalSettings;
}) {
  const { t } = useTranslation();
  const remote = reach.kind === 'remote' ? reach : null;
  const connected = tab.status === 'connected' && tab.sessionId !== null;
  const sessionId = tab.sessionId;
  const kept = usePorts((s) => terminalPorts(s.terminals, tab.id, sessionId))?.ports ?? EMPTY;
  // Not those of a command that ended until the machine says they are still listened on.
  const found = useMemo(() => kept.filter((p) => p.ended === null), [kept]);
  const readsHost = Boolean(remote?.readsHost && settings.hostPorts && connected);
  const listening = useQuery({
    queryKey: ['portsListening', sessionId],
    queryFn: () => (sessionId ? commands.portsListening(sessionId) : null),
    enabled: readsHost,
    refetchInterval: LISTENING_MS,
    retry: false,
  });
  const forwards =
    useQuery({
      queryKey: forwardsKey(sessionId),
      queryFn: () => (sessionId ? commands.portsForwards(sessionId) : []),
      enabled: Boolean(remote && connected),
      refetchInterval: FORWARDS_MS,
    }).data ?? EMPTY;
  const hostId = remote?.hostId ?? null;
  const rules = useForwards().data ?? EMPTY;
  const active =
    useQuery({
      queryKey: ['forwardStatus'],
      queryFn: () => commands.forwardStatus(),
      enabled: Boolean(hostId),
      refetchInterval: FORWARDS_MS,
    }).data ?? EMPTY;
  const hostLabel = useHosts().data?.find((h) => h.id === hostId)?.label ?? tab.title;
  const { terminal, machine } = portRows({
    found,
    listening: readsHost ? (listening.data ?? null) : null,
    forwards: remote ? forwards : EMPTY,
    hostId,
    rules,
    active,
  });
  const empty = terminal.length === 0 && machine.length === 0;
  return (
    <div className="grid gap-2" data-testid="ports-panel">
      <div className="flex items-start gap-2">
        <p className="text-muted min-w-0 flex-1 text-[12.5px] text-pretty">
          {remote ? t('ports.hintRemote', { host: hostLabel }) : t('ports.hintLocal')}
        </p>
        {readsHost ? (
          <Button
            size="icon-sm"
            variant="ghost"
            aria-label={t('ports.refresh')}
            title={t('ports.refresh')}
            onClick={() => void listening.refetch()}
          >
            <RefreshCw className={cn('size-4', listening.isFetching && 'animate-spin')} />
          </Button>
        ) : null}
      </div>
      {empty ? (
        <div className="flex flex-col items-center gap-3 px-2 py-10 text-center">
          <div className="bg-accent-soft text-accent-text flex size-11 items-center justify-center rounded-[12px] [&>svg]:size-5">
            <EthernetPort />
          </div>
          <p className="text-[13.5px] font-semibold">{t('ports.empty')}</p>
          <p className="text-muted max-w-xs text-[12.5px] text-pretty">
            {t('ports.emptyDescription')}
          </p>
        </div>
      ) : null}
      {terminal.length > 0 ? (
        <Group label={t('ports.fromOutput')}>
          {terminal.map((r) => (
            <PortCard
              key={r.target.port}
              row={r}
              reach={reach}
              connected={connected}
              hostId={hostId}
              hostLabel={hostLabel}
            />
          ))}
        </Group>
      ) : null}
      {machine.length > 0 ? (
        <Group label={t('ports.onHost', { host: hostLabel })}>
          {machine.map((r) => (
            <PortCard
              key={r.target.port}
              row={r}
              reach={reach}
              connected={connected}
              hostId={hostId}
              hostLabel={hostLabel}
            />
          ))}
        </Group>
      ) : null}
    </div>
  );
}

function Group({ label, children }: { label: string; children: ReactNode }) {
  return (
    <section aria-label={label} className="grid gap-2">
      <h3 className="text-subtle px-1 text-[12px] font-medium">{label}</h3>
      {children}
    </section>
  );
}

function PortCard({
  row,
  reach,
  connected,
  hostId,
  hostLabel,
}: {
  row: PortRow;
  reach: PortsReach;
  connected: boolean;
  hostId: string | null;
  hostLabel: string;
}) {
  const { t } = useTranslation();
  const [busy, setBusy] = useState(false);
  const { target, forward, rule } = row;
  const run = (fn: () => Promise<void>) => () => {
    setBusy(true);
    void fn().finally(() => setBusy(false));
  };
  // Where it is reached on this device, if it is.
  const localPort =
    reach.kind === 'local' ? target.port : (forward?.localPort ?? rule?.localPort ?? null);
  const status =
    reach.kind === 'local'
      ? t('ports.onDevice')
      : forward
        ? t('ports.forwardedTo', { local: forward.localPort })
        : rule?.localPort
          ? t('ports.forwardedByRule', { rule: rule.rule.label, local: rule.localPort })
          : rule
            ? t('ports.savedAs', { rule: rule.rule.label })
            : t('ports.notForwarded');
  const address = target.host.includes(':') ? `[${target.host}]` : target.host;
  return (
    <div
      data-testid="port-row"
      data-port={target.port}
      className="bg-surface-2 border-border rounded-[var(--radius-card)] border p-3"
    >
      <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
        <span className="font-mono text-[13.5px] font-semibold tabular-nums">
          {String(target.port)}
        </span>
        <span className="text-subtle min-w-0 truncate font-mono text-[11.5px]">
          {address}
          {target.path !== '/' ? target.path : ''}
        </span>
        <span className="flex-1" />
        {localPort !== null && reach.kind === 'remote' ? (
          <Badge tone="success">{t('ports.forwarded')}</Badge>
        ) : null}
        {row.listening === false ? <Badge tone="warning">{t('ports.notListening')}</Badge> : null}
      </div>
      <p className="text-muted mt-0.5 truncate text-[12px]" title={status}>
        {status}
      </p>
      <div className="mt-2.5 flex items-center gap-1">
        {localPort === null ? (
          <Button
            size="sm"
            variant="primary"
            disabled={!connected || busy}
            onClick={run(() => forwardAndOpen(reach, target))}
          >
            <ExternalLink className="size-3.5" aria-hidden />
            {t('ports.forwardAndOpen')}
          </Button>
        ) : (
          <Button
            size="sm"
            variant="primary"
            disabled={busy}
            onClick={run(() => openPort(target, localPort))}
          >
            <ExternalLink className="size-3.5" aria-hidden />
            {t('ports.open')}
          </Button>
        )}
        <span className="flex-1" />
        {localPort !== null ? (
          <IconAction
            label={t('ports.copyUrl')}
            onClick={run(() => copyPortUrl(target, localPort))}
          >
            <Copy />
          </IconAction>
        ) : null}
        {forward ? (
          <IconAction
            label={t('ports.stop')}
            disabled={busy}
            onClick={run(() => stopForward(forward))}
          >
            <Square />
          </IconAction>
        ) : rule?.localPort ? (
          <IconAction
            label={t('ports.stop')}
            disabled={busy}
            onClick={run(() => stopRule(rule.rule.id))}
          >
            <Square />
          </IconAction>
        ) : null}
        {reach.kind === 'remote' && hostId && !rule ? (
          <IconAction
            label={t('ports.saveRule')}
            disabled={busy}
            onClick={run(() => saveAsRule(hostId, hostLabel, target, forward))}
          >
            <BookmarkPlus />
          </IconAction>
        ) : null}
      </div>
    </div>
  );
}

/** A secondary action of a port: an icon button named by its tooltip. */
function IconAction({
  label,
  disabled,
  onClick,
  children,
}: {
  label: string;
  disabled?: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <Button
      size="icon-sm"
      variant="ghost"
      aria-label={label}
      title={label}
      disabled={disabled}
      onClick={onClick}
      className="[&_svg]:size-4"
    >
      {children}
    </Button>
  );
}
