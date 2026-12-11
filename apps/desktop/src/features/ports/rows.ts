// SPDX-License-Identifier: GPL-3.0-or-later
/** The rows of the Ports panel: what was found, what the machine listens on, and forwards. */
import type { ForwardStatus, ListeningPort, PortForward, PortForwardRule } from '@/lib/ipc';

import type { PortTarget } from './actions';

export interface PortRow {
  target: PortTarget;
  /** Found in the terminal's output (else listed by the machine only). */
  fromOutput: boolean;
  /** Whether the machine lists it as listening; `null` when its list is not known. */
  listening: boolean | null;
  /** The terminal's forward of it. */
  forward: PortForward | null;
  /**
   * A saved rule of the terminal's host that forwards it, and the port it listens on here
   * while it runs (`null` when it does not).
   */
  rule: { rule: PortForwardRule; localPort: number | null } | null;
}

/** The port a rule's tunnel listens on here, from its status (`127.0.0.1:8080`, `[::1]:80`). */
function statusPort(status: ForwardStatus): number | null {
  const m = /:(\d{1,5})$/.exec(status.localAddr);
  return m ? Number(m[1]) : null;
}

/**
 * The rows: the ports found in the output (newest first) and those the terminal forwards,
 * then the other ports the machine listens on, by number.
 */
export function portRows({
  found,
  listening,
  forwards,
  hostId,
  rules,
  active,
}: {
  found: readonly PortTarget[];
  listening: readonly ListeningPort[] | null;
  forwards: readonly PortForward[];
  hostId: string | null;
  rules: readonly PortForwardRule[];
  active: readonly ForwardStatus[];
}): { terminal: PortRow[]; machine: PortRow[] } {
  const ruleFor = (port: number): PortRow['rule'] => {
    if (!hostId) return null;
    const mine = rules.filter(
      (r) => r.kind === 'local' && r.host === hostId && r.destPort === port,
    );
    // A running one first.
    for (const rule of mine) {
      const status = active.find((a) => a.ruleId === rule.id);
      const localPort = status ? statusPort(status) : null;
      if (localPort) return { rule, localPort };
    }
    const first = mine[0];
    return first ? { rule: first, localPort: null } : null;
  };
  const row = (target: PortTarget, fromOutput: boolean): PortRow => ({
    target,
    fromOutput,
    listening: listening ? listening.some((l) => l.port === target.port) : null,
    forward: forwards.find((f) => f.remotePort === target.port) ?? null,
    rule: ruleFor(target.port),
  });
  const terminal = [...found].reverse().map((p) => row(p, true));
  for (const f of forwards) {
    if (terminal.some((r) => r.target.port === f.remotePort)) continue;
    const listed = listening?.find((l) => l.port === f.remotePort);
    if (listed) continue;
    terminal.push(
      row({ port: f.remotePort, host: f.remoteHost, scheme: 'http', path: '/' }, false),
    );
  }
  const machine = (listening ?? [])
    .filter((l) => !terminal.some((r) => r.target.port === l.port))
    .map((l) => row({ port: l.port, host: l.host, scheme: 'http', path: '/' }, false))
    .sort((a, b) => a.target.port - b.target.port);
  return { terminal, machine };
}
