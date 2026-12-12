// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * The ports found in the output of each terminal (see `detect.ts`), and the one its notice
 * offers. Kept per terminal tab for the session it runs: a new session (a reconnect) starts
 * with none, as the programs of the old one are gone.
 */
import { create } from 'zustand';

import type { FoundPort } from './detect';

/** At most this many ports are kept per terminal (the first ones found). */
export const MAX_PORTS = 32;

export interface DetectedPort extends FoundPort {
  /** When it was first seen (ms). */
  seen: number;
}

export interface TerminalPorts {
  sessionId: string | null;
  /** In the order they were found. */
  ports: DetectedPort[];
  /** The port the notice in the terminal offers, if any. */
  notice: number | null;
  /** Ports whose notice was answered or dismissed: not offered again in this session. */
  answered: number[];
}

interface PortsStore {
  terminals: Record<string, TerminalPorts>;
  /** Ports found in a terminal's output; `notify` offers the newest new one in its notice. */
  found: (tabId: string, sessionId: string | null, ports: FoundPort[], notify: boolean) => void;
  /** The notice of a terminal was answered or dismissed. */
  answer: (tabId: string, port: number) => void;
  /** Forgets what was found in a terminal (closed, or detection turned off). */
  forget: (tabId: string) => void;
}

const empty = (sessionId: string | null): TerminalPorts => ({
  sessionId,
  ports: [],
  notice: null,
  answered: [],
});

export const usePorts = create<PortsStore>()((set) => ({
  terminals: {},
  found: (tabId, sessionId, found, notify) =>
    set((s) => {
      const before = s.terminals[tabId];
      const cur = before?.sessionId === sessionId ? before : empty(sessionId);
      let ports = cur.ports;
      let notice = cur.notice;
      for (const p of found) {
        if (ports.some((x) => x.port === p.port) || ports.length >= MAX_PORTS) continue;
        ports = [...ports, { ...p, seen: Date.now() }];
        if (notify && !cur.answered.includes(p.port)) notice = p.port;
      }
      if (ports === cur.ports && cur === before) return s;
      return { terminals: { ...s.terminals, [tabId]: { ...cur, ports, notice } } };
    }),
  answer: (tabId, port) =>
    set((s) => {
      const cur = s.terminals[tabId];
      if (!cur) return s;
      return {
        terminals: {
          ...s.terminals,
          [tabId]: {
            ...cur,
            notice: cur.notice === port ? null : cur.notice,
            answered: cur.answered.includes(port) ? cur.answered : [...cur.answered, port],
          },
        },
      };
    }),
  forget: (tabId) =>
    set((s) => {
      if (!(tabId in s.terminals)) return s;
      const { [tabId]: _, ...rest } = s.terminals;
      return { terminals: rest };
    }),
}));

/** The ports found in a terminal (none for another session than `sessionId`). */
export function terminalPorts(
  terminals: Record<string, TerminalPorts>,
  tabId: string,
  sessionId: string | null,
): TerminalPorts | null {
  const t = terminals[tabId];
  return t?.sessionId === sessionId ? t : null;
}
