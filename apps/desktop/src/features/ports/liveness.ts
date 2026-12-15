// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Whether the ports found in a terminal are still listened on: while the terminal has ports
 * that no running command accounts for (see `store.ts`), the listening ports of its machine
 * are read now and then, and those no longer listed go. A local terminal's machine is this
 * device; an SSH terminal's is read from its `/proc/net/tcp` (Linux hosts, when the "host
 * ports" setting allows it). Other terminals' ports can't be checked: they go with the command
 * that printed them, or stay for the session when no command is known.
 */
import { useQuery } from '@tanstack/react-query';
import { useEffect } from 'react';

import { commands } from '@/lib/ipc';
import type { TerminalTab } from '@/stores/app';

import type { TerminalSettings } from '../terminal/settings';
import { portsReach, type PortsReach } from './actions';
import { needsListening, terminalPorts, usePorts, type ListeningRead } from './store';

/** How often the listening ports are read while they are needed. */
export const LIVENESS_MS = 5000;

/** Where the listening ports of a terminal's machine are read from, if they can be. */
export type ListeningSource = { kind: 'device' } | { kind: 'host'; sessionId: string } | null;

/** Where the listening ports of a terminal's machine are read from (see the module). */
export function listeningSource(
  reach: PortsReach | null,
  sessionId: string | null,
  settings: Pick<TerminalSettings, 'hostPorts'>,
): ListeningSource {
  if (!reach) return null;
  if (reach.kind === 'local') return { kind: 'device' };
  if (!reach.readsHost || !settings.hostPorts || !sessionId) return null;
  return { kind: 'host', sessionId };
}

/** Reads the listening ports, with the time the read started. */
async function read(source: NonNullable<ListeningSource>): Promise<ListeningRead> {
  const at = Date.now();
  const listed =
    source.kind === 'device'
      ? await commands.portsLocalListening()
      : await commands.portsListening(source.sessionId);
  return { ports: listed ? listed.map((l) => l.port) : null, at };
}

/** Keeps the ports found in terminal `tab` to those its machine still listens on. */
export function usePortsLiveness(tab: TerminalTab, settings: TerminalSettings): void {
  const connected = tab.status === 'connected' && tab.sessionId !== null;
  const source = settings.detectPorts
    ? listeningSource(portsReach(tab), connected ? tab.sessionId : null, settings)
    : null;
  const ports = usePorts((s) => terminalPorts(s.terminals, tab.id, tab.sessionId));
  const needed = source !== null && needsListening(ports);
  // A command's ports to confirm: read at once rather than at the next interval.
  const confirming = ports?.ports.some((p) => p.ended !== null) ?? false;
  const query = useQuery({
    queryKey: [
      'portsLiveness',
      source?.kind ?? null,
      source?.kind === 'host' ? source.sessionId : null,
    ],
    queryFn: () => (source ? read(source) : null),
    enabled: needed,
    refetchInterval: LIVENESS_MS,
    retry: false,
    // A read only tells about the moment it was made.
    staleTime: 0,
    gcTime: 0,
  });
  const { refetch } = query;
  useEffect(() => {
    if (confirming && needed) void refetch();
  }, [confirming, needed, refetch]);
  const data = query.data;
  const failed = query.isError;
  useEffect(() => {
    if (!needed) return;
    if (data) usePorts.getState().listening(tab.id, tab.sessionId, data);
    // A read that failed tells nothing: as when they can't be read.
    else if (failed)
      usePorts.getState().listening(tab.id, tab.sessionId, { ports: null, at: Date.now() });
  }, [data, failed, needed, tab.id, tab.sessionId]);
}
