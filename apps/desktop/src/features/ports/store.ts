// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * The ports found in the output of each terminal (see `detect.ts`), and the one its notice
 * offers. Kept per terminal tab for the session it runs: a new session (a reconnect) starts
 * with none, as the programs of the old one are gone.
 *
 * A port is kept while the program that said it listens on it may still do:
 *
 * - Found in the output of a command (the terminal knows its commands with shell
 *   integration), it is kept while the command runs. When the command ends, its notice goes
 *   away, and the port is kept only if the machine's listening ports, read after the end, list
 *   it (a server the command started in the background); when they can't be read, it is
 *   dropped at once.
 * - Found where no running command is known (no shell integration), it is kept while the
 *   machine's listening ports list it, once it had a moment to start listening; for as long
 *   as they can't be read, it is kept.
 */
import { create } from 'zustand';

import type { FoundPort } from './detect';

/** At most this many ports are kept per terminal (the first ones found). */
export const MAX_PORTS = 32;
/**
 * How long a port found without a command may be missing from the listening ports before it
 * is dropped: programs say they listen just before they do (`Starting server on port 8000`).
 */
export const GRACE_MS = 5000;

export interface DetectedPort extends FoundPort {
  /** When it was first seen (ms). */
  seen: number;
  /** The command (its block id) that printed it, while it runs; `null` when none is known. */
  command: number | null;
  /**
   * When the command that printed it ended (ms): it stays only if the listening ports, read
   * after that, list it. `null` while that is not in question.
   */
  ended: number | null;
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

/** Where ports were found: in the output of a command, and whether it still runs. */
export interface FoundIn {
  /** The command's block id; `null` when no command is known. */
  command: number | null;
  /** The command already ended (the output was looked at after it did). */
  ended: boolean;
}

/** What the machine of a terminal listens on, as read at `at` (ms). */
export interface ListeningRead {
  /** The ports; `null` when they can't be read. */
  ports: readonly number[] | null;
  at: number;
}

interface PortsStore {
  terminals: Record<string, TerminalPorts>;
  /**
   * Ports found in a terminal's output, `from` the command that printed them (none: a running
   * command, or none known); `notify` offers the newest new one in its notice.
   */
  found: (
    tabId: string,
    sessionId: string | null,
    ports: FoundPort[],
    notify: boolean,
    from?: FoundIn,
  ) => void;
  /**
   * The command `command` of a terminal ended at `at`: its ports leave the notice, and stay
   * only if the listening ports read after that list them (`checked`), or go now.
   */
  commandEnded: (
    tabId: string,
    sessionId: string | null,
    command: number,
    checked: boolean,
    at?: number,
  ) => void;
  /** The listening ports of a terminal's machine were read: the ports not listed go. */
  listening: (tabId: string, sessionId: string | null, read: ListeningRead, now?: number) => void;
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

/** `cur` with `ports`, and without a notice for a port it no longer has. */
function withPorts(cur: TerminalPorts, ports: DetectedPort[]): TerminalPorts {
  const notice = ports.some((p) => p.port === cur.notice && p.ended === null) ? cur.notice : null;
  return { ...cur, ports, notice };
}

export const usePorts = create<PortsStore>()((set) => ({
  terminals: {},
  found: (tabId, sessionId, found, notify, from = { command: null, ended: false }) =>
    set((s) => {
      const before = s.terminals[tabId];
      const cur = before?.sessionId === sessionId ? before : empty(sessionId);
      const now = Date.now();
      const ended = from.ended ? now : null;
      let ports = cur.ports;
      let notice = cur.notice;
      for (const p of found) {
        const known = ports.find((x) => x.port === p.port);
        if (known) {
          // Printed again by a command that runs: it is that command's now (a server
          // started again, after it was found without one).
          if (!from.ended && from.command !== null && known.command !== from.command) {
            ports = ports.map((x) =>
              x === known ? { ...x, command: from.command, ended: null } : x,
            );
          }
          continue;
        }
        if (ports.length >= MAX_PORTS) continue;
        ports = [...ports, { ...p, seen: now, command: from.command, ended }];
        // A command that ended offers nothing: what it said may no longer be true.
        if (notify && !from.ended && !cur.answered.includes(p.port)) notice = p.port;
      }
      if (ports === cur.ports && cur === before) return s;
      return { terminals: { ...s.terminals, [tabId]: { ...cur, ports, notice } } };
    }),
  commandEnded: (tabId, sessionId, command, checked, at = Date.now()) =>
    set((s) => {
      const cur = terminalPorts(s.terminals, tabId, sessionId);
      if (!cur?.ports.some((p) => p.command === command)) return s;
      const ports = checked
        ? cur.ports.map((p) => (p.command === command ? { ...p, command: null, ended: at } : p))
        : cur.ports.filter((p) => p.command !== command);
      return { terminals: { ...s.terminals, [tabId]: withPorts(cur, ports) } };
    }),
  listening: (tabId, sessionId, read, now = Date.now()) =>
    set((s) => {
      const cur = terminalPorts(s.terminals, tabId, sessionId);
      if (!cur) return s;
      let changed = false;
      const ports: DetectedPort[] = [];
      for (const p of cur.ports) {
        // A running command's port is its own; one whose command ended after this read
        // waits for the next.
        if (p.command !== null || (p.ended !== null && read.at < p.ended)) {
          ports.push(p);
          continue;
        }
        if (read.ports === null) {
          // Nothing tells that it still listens: a port of an ended command goes.
          if (p.ended !== null) changed = true;
          else ports.push(p);
          continue;
        }
        if (read.ports.includes(p.port)) {
          // Still listened on after its command ended: kept as one found without a command.
          if (p.ended !== null) {
            ports.push({ ...p, ended: null });
            changed = true;
          } else ports.push(p);
          continue;
        }
        if (p.ended === null && now - p.seen < GRACE_MS) ports.push(p);
        else changed = true;
      }
      if (!changed) return s;
      return { terminals: { ...s.terminals, [tabId]: withPorts(cur, ports) } };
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

/** Whether a terminal has ports only the machine's listening ports can tell are still there. */
export function needsListening(t: TerminalPorts | null): boolean {
  return t?.ports.some((p) => p.command === null) ?? false;
}
