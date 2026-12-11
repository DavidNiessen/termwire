// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * What can be done with a port found in a terminal: forward it to this device through the
 * terminal's own SSH connection and open it, copy its address, stop the forward, or save it
 * as a forwarding rule. A local terminal's ports are on this device already: they are only
 * opened.
 */
import { writeText } from '@tauri-apps/plugin-clipboard-manager';
import { openUrl } from '@tauri-apps/plugin-opener';
import { toast } from 'sonner';

import i18n from '@/lib/i18n';
import { commands, errorMessage, newId, type PortForward, type PortForwardRule } from '@/lib/ipc';
import { queryClient } from '@/lib/queries';
import type { TerminalTab } from '@/stores/app';

import { browserUrl, type FoundPort } from './detect';

/** Where the ports of a terminal are, and how they are reached from this device. */
export type PortsReach =
  /** On the far side of an SSH connection: forwarded first. */
  | {
      kind: 'remote';
      sessionId: string | null;
      hostId: string | null;
      /** The listening ports can be read from the machine (`/proc/net/tcp`, Linux). */
      readsHost: boolean;
    }
  /** On this device: opened as they are. */
  | { kind: 'local' };

/** How a terminal's ports are reached, or `null` when they are not (Telnet, serial). */
export function portsReach(tab: TerminalTab): PortsReach | null {
  switch (tab.protocol) {
    case 'local':
      return { kind: 'local' };
    case 'ssh':
      return { kind: 'remote', sessionId: tab.sessionId, hostId: tab.hostId, readsHost: true };
    case 'mosh':
      // The SSH connection ends once Mosh runs: the saved host's pooled one carries forwards.
      return tab.hostId
        ? { kind: 'remote', sessionId: tab.sessionId, hostId: tab.hostId, readsHost: false }
        : null;
    case 'container': {
      const place = tab.container?.place;
      if (!place) return null;
      if (place.type === 'local') return { kind: 'local' };
      // The host's `/proc/net` is not the container's.
      return { kind: 'remote', sessionId: tab.sessionId, hostId: place.hostId, readsHost: false };
    }
    default:
      return null;
  }
}

/** The forwards of a terminal session, as the query cache keeps them. */
export const forwardsKey = (sessionId: string | null) => ['portForwards', sessionId] as const;

/** A port to act on: found in the output, or listed by the machine. */
export type PortTarget = Pick<FoundPort, 'port' | 'host' | 'scheme' | 'path'>;

/** Forwards `target` through the terminal's connection (an existing forward is reused). */
export async function forwardPort(
  reach: Extract<PortsReach, { kind: 'remote' }>,
  target: PortTarget,
): Promise<PortForward | null> {
  if (!reach.sessionId) return null;
  try {
    const f = await commands.portsForward({
      sessionId: reach.sessionId,
      hostId: reach.hostId,
      remoteHost: target.host,
      remotePort: target.port,
    });
    await queryClient.invalidateQueries({ queryKey: forwardsKey(reach.sessionId) });
    return f;
  } catch (e) {
    toast.error(i18n.t('ports.forwardFailed', { port: target.port }), {
      description: errorMessage(e),
    });
    return null;
  }
}

/** Opens a port in the browser: through its forward, or as it is on this device. */
export async function openPort(target: PortTarget, localPort: number): Promise<void> {
  try {
    await openUrl(browserUrl(target, localPort));
  } catch (e) {
    toast.error(errorMessage(e));
  }
}

/**
 * The one-click action: forward (when the port is remote) and open. Tells the mapping when
 * the port here differs from the one there.
 */
export async function forwardAndOpen(reach: PortsReach, target: PortTarget): Promise<void> {
  if (reach.kind === 'local') {
    await openPort(target, target.port);
    return;
  }
  const f = await forwardPort(reach, target);
  if (!f) return;
  if (f.localPort !== target.port) {
    toast(i18n.t('ports.forwardedElsewhere', { port: target.port, local: f.localPort }));
  }
  await openPort(target, f.localPort);
}

/** Copies the address a port is opened at here. */
export async function copyPortUrl(target: PortTarget, localPort: number): Promise<void> {
  await writeText(browserUrl(target, localPort));
  toast.success(i18n.t('ports.copied'));
}

/** Stops a forward made for a terminal. */
export async function stopForward(forward: PortForward): Promise<void> {
  try {
    await commands.portsStop(forward.id);
  } catch (e) {
    toast.error(errorMessage(e));
  }
  await queryClient.invalidateQueries({ queryKey: forwardsKey(forward.sessionId) });
}

/** Stops a saved rule's tunnel. */
export async function stopRule(ruleId: string): Promise<void> {
  try {
    await commands.forwardStop(ruleId);
  } catch (e) {
    toast.error(errorMessage(e));
  }
  await queryClient.invalidateQueries({ queryKey: ['forwardStatus'] });
}

/**
 * Saves a port as a local forwarding rule of the terminal's saved host (on the same local
 * port as its forward, if any) and starts the rule in place of the terminal's forward, so it
 * outlives the session.
 */
export async function saveAsRule(
  hostId: string,
  hostLabel: string,
  target: PortTarget,
  forward: PortForward | null,
): Promise<void> {
  const rule: PortForwardRule = {
    id: newId(),
    label: i18n.t('ports.ruleLabel', { host: hostLabel, port: target.port }),
    kind: 'local',
    host: hostId,
    bindAddress: '127.0.0.1',
    bindPort: forward?.localPort ?? target.port,
    destHost: target.host,
    destPort: target.port,
    autoStart: false,
    createdAt: 0,
    updatedAt: 0,
  };
  try {
    const saved = await commands.saveForward(rule);
    await queryClient.invalidateQueries({ queryKey: ['forwards'] });
    if (forward) {
      // The rule takes over the forward's local port.
      await commands.portsStop(forward.id);
      await queryClient.invalidateQueries({ queryKey: forwardsKey(forward.sessionId) });
      await commands.forwardStart(saved.id);
      await queryClient.invalidateQueries({ queryKey: ['forwardStatus'] });
    }
    toast.success(i18n.t('ports.savedRule', { label: saved.label }));
  } catch (e) {
    toast.error(errorMessage(e));
  }
}
