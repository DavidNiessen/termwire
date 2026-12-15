// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * The ports commands of the browser mock: the mock host lists a few listening ports, and
 * forwards are kept in memory (a port that is "taken here" gets another local port, as the
 * core picks a free one). Never part of the Tauri runtime path.
 */
import type { ForwardStatus, ListeningPort, PortForward, PortForwardRule } from './index';

/** Ports the mock host listens on (`/proc/net/tcp` of a real Linux host). */
const LISTENING: ListeningPort[] = [
  { port: 22, host: 'localhost' },
  { port: 5173, host: 'localhost' },
  { port: 5432, host: '127.0.0.1' },
];

/** Ports the servers of the mock's local shells listen on, while they run. */
export const servingHere = new Set<number>();

/** Local ports already in use on the mock device: forwards of these get another one. */
const TAKEN_HERE = new Set([8080]);

const forwards = new Map<string, PortForward>();
let nextFree = 49_152;

/** Saved rules that run, by rule id. */
const running = new Map<string, ForwardStatus>();

/**
 * The handlers; `rule` looks a saved forwarding rule up (rules can be started, and stopped, as
 * in the core).
 */
export const mockPortsHandlers = (
  rule: (id: string) => PortForwardRule | undefined,
): Record<string, (a: Record<string, unknown>) => unknown> => ({
  forward_status: () => [...running.values()],
  forward_start: (a) => {
    const r = rule(a.ruleId as string);
    if (!r) throw { code: 'notFound', message: 'rule not found' };
    const status: ForwardStatus = {
      ruleId: r.id,
      connections: 0,
      localAddr: `${r.bindAddress}:${String(r.bindPort)}`,
    };
    running.set(r.id, status);
    return status;
  },
  forward_stop: (a) => {
    running.delete(a.ruleId as string);
    return null;
  },
  ports_listening: () => LISTENING,
  // This device: the ports of the mock shells' servers that run (`serve`, `dev-server`).
  ports_local_listening: () => [...servingHere].map((port) => ({ port, host: 'localhost' })),
  ports_forward: (a) => {
    const req = a.req as { sessionId: string; remoteHost: string; remotePort: number };
    const existing = [...forwards.values()].find(
      (f) => f.sessionId === req.sessionId && f.remotePort === req.remotePort,
    );
    if (existing) return existing;
    const used = new Set([...forwards.values()].map((f) => f.localPort));
    let localPort = req.remotePort;
    if (TAKEN_HERE.has(localPort) || used.has(localPort)) localPort = nextFree++;
    const f: PortForward = {
      id: crypto.randomUUID(),
      sessionId: req.sessionId,
      remoteHost: req.remoteHost,
      remotePort: req.remotePort,
      localPort,
      connections: 0,
    };
    forwards.set(f.id, f);
    return f;
  },
  ports_forwards: (a) =>
    [...forwards.values()]
      .filter((f) => f.sessionId === a.sessionId)
      .sort((x, y) => x.remotePort - y.remotePort),
  ports_stop: (a) => {
    forwards.delete(a.forwardId as string);
    return null;
  },
});
