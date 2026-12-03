// SPDX-License-Identifier: GPL-3.0-or-later
/** Pure helpers for hosts and groups (tested in model.test.ts). */
import { emptyConfig, newId, type Group, type Host, type TerminalPrefs } from '@/lib/ipc';

export function newHost(group: string | null): Host {
  return {
    id: newId(),
    label: '',
    address: '',
    group,
    tags: [],
    config: emptyConfig(),
    os: 'unknown',
    favorite: false,
    notes: null,
    cloudId: null,
    createdAt: 0,
    updatedAt: 0,
    lastConnectedAt: null,
  };
}

export function newGroup(parent: string | null): Group {
  return {
    id: newId(),
    label: '',
    parent,
    config: emptyConfig(),
    integration: null,
    createdAt: 0,
    updatedAt: 0,
  };
}

/** Ancestors of a group from root to the group itself. */
export function groupPath(groups: Group[], id: string | null): Group[] {
  const byId = new Map(groups.map((g) => [g.id, g]));
  const path: Group[] = [];
  const seen = new Set<string>();
  let cur = id ? byId.get(id) : undefined;
  while (cur && !seen.has(cur.id)) {
    seen.add(cur.id);
    path.unshift(cur);
    cur = cur.parent ? byId.get(cur.parent) : undefined;
  }
  return path;
}

/** The terminal settings that apply to a host after group inheritance. */
export type InheritedTerminal = Pick<TerminalPrefs, 'theme' | 'fontSize'>;

/**
 * A host's terminal theme and font size, each resolved on its own: the host's value, else that
 * of the closest group above it that sets one, else `null` (the app's setting applies). Like the
 * core's `Resolver`, without its built-in defaults, so the app setting still counts.
 */
export function inheritedTerminal(host: Host, groups: Group[]): InheritedTerminal {
  const chain = [
    host.config.terminal,
    ...groupPath(groups, host.group)
      .reverse()
      .map((g) => g.config.terminal),
  ];
  const first = <T>(values: (T | null | undefined)[]): T | null =>
    values.find((v) => v !== null && v !== undefined) ?? null;
  return {
    theme: first(chain.map((t) => t.theme)),
    fontSize: first(chain.map((t) => t.fontSize)),
  };
}

/** Whether `groupId` is `ancestor` or one of its descendants. */
export function isWithin(
  groups: Group[],
  groupId: string | null | undefined,
  ancestor: string,
): boolean {
  return groupPath(groups, groupId ?? null).some((g) => g.id === ancestor);
}

/** Hosts visible in a group view: the group's hosts *and* those of all subgroups. */
export function hostsInView(
  hosts: Host[],
  groups: Group[],
  current: string | null,
  query: string,
  tags: string[],
): Host[] {
  const q = query.trim().toLowerCase();
  const terms = q ? q.split(/\s+/) : [];
  return hosts
    .filter((h) => (current ? isWithin(groups, h.group, current) : true))
    .filter((h) => tags.every((t) => h.tags.some((x) => x.toLowerCase() === t.toLowerCase())))
    .filter((h) =>
      terms.every(
        (term) =>
          h.label.toLowerCase().includes(term) ||
          h.address.toLowerCase().includes(term) ||
          h.tags.some((t) => t.toLowerCase().includes(term)),
      ),
    )
    .sort(
      (a, b) =>
        Number(b.favorite) - Number(a.favorite) ||
        a.label.localeCompare(b.label, undefined, { numeric: true, sensitivity: 'base' }),
    );
}

export function childGroups(groups: Group[], parent: string | null): Group[] {
  return groups
    .filter((g) => (g.parent ?? null) === parent)
    .sort((a, b) => a.label.localeCompare(b.label, undefined, { numeric: true }));
}

/** Counts hosts per group including subgroups. */
export function hostCounts(hosts: Host[], groups: Group[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const h of hosts) {
    for (const g of groupPath(groups, h.group ?? null)) {
      counts.set(g.id, (counts.get(g.id) ?? 0) + 1);
    }
  }
  return counts;
}

export function allTags(hosts: Host[]): string[] {
  const set = new Map<string, string>();
  for (const h of hosts) for (const t of h.tags) set.set(t.toLowerCase(), t);
  return [...set.values()].sort((a, b) => a.localeCompare(b));
}

/** Username shown on a host card (inline credential or identity). */
export function displayUser(h: Host): string | null {
  const c = h.config.ssh.credential;
  if (c?.type === 'inline') return c.username ?? null;
  return null;
}

/** The protocol a host connects with by default. */
export function hostProtocol(h: Host): 'ssh' | 'mosh' | 'telnet' {
  if (h.config.mosh.enabled) return 'mosh';
  if (h.config.telnet.enabled && h.config.ssh.enabled === false) return 'telnet';
  return 'ssh';
}

/** `user@address[:port]`, the way the host would be typed on a command line. */
export function hostTarget(h: Host): string {
  const u = displayUser(h);
  const port = h.config.ssh.port;
  return `${u ? `${u}@` : ''}${h.address}${port && port !== 22 ? `:${String(port)}` : ''}`;
}

/** Second line of a host card: protocol, user and tags. */
export function hostSubtitle(h: Host): string {
  const parts: string[] = [hostProtocol(h)];
  const u = displayUser(h);
  if (u) parts.push(u);
  parts.push(...h.tags);
  return parts.join(', ');
}
