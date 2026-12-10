// SPDX-License-Identifier: GPL-3.0-or-later
/** What the containers picker shows: containers grouped and filtered, runtimes that need a word. */
import type { Container, Host, Pod, PodContainer, RuntimeStatus } from '@/lib/ipc';

import { hostProtocol } from '../hosts/model';

/** Whether a saved host can have containers looked for on it (it connects over SSH). */
export function hostHasShell(h: Host): boolean {
  return hostProtocol(h) !== 'telnet';
}

/** Words of `query` (lowercase): each must occur in one of a thing's texts for it to match. */
function words(query: string): string[] {
  return query.toLowerCase().split(/\s+/).filter(Boolean);
}

function matches(texts: (string | null | undefined)[], query: string): boolean {
  const ws = words(query);
  if (ws.length === 0) return true;
  const hay = texts
    .filter((x): x is string => Boolean(x))
    .join('\n')
    .toLowerCase();
  return ws.every((w) => hay.includes(w));
}

/** A Docker or Podman container matches `query`: by name, image, Compose project, ports… */
export function containerMatches(c: Container, query: string): boolean {
  return matches(
    [c.name, c.id.slice(0, 12), c.image, c.project, c.service, c.pod, c.status, c.ports, c.state],
    query,
  );
}

/** A pod matches `query`: by name, namespace, workload, node or one of its containers. */
export function podMatches(p: Pod, query: string): boolean {
  return matches(
    [
      p.name,
      p.namespace,
      p.phase,
      p.workload?.name,
      p.workload?.kind,
      p.node,
      ...p.containers.flatMap((c) => [c.name, c.image]),
    ],
    query,
  );
}

/** Containers of one Compose project (`project` null: those of none). */
export interface ContainerGroup {
  key: string;
  project: string | null;
  containers: Container[];
}

/**
 * The containers that match `query`, grouped by Compose project (per runtime). Groups and the
 * containers in them keep the order they came in (running ones first), so a group comes where
 * its first container would.
 */
export function groupContainers(containers: readonly Container[], query = ''): ContainerGroup[] {
  const groups = new Map<string, ContainerGroup>();
  for (const c of containers) {
    if (!containerMatches(c, query)) continue;
    const project = c.project ?? null;
    const key = project === null ? '' : `${c.runtime}:${project}`;
    let g = groups.get(key);
    if (!g) {
      g = { key, project, containers: [] };
      groups.set(key, g);
    }
    g.containers.push(c);
  }
  return [...groups.values()];
}

/** Whether a shell can be opened in (and the files read of) a container in this state. */
export function containerIsRunning(c: Container): boolean {
  return c.state === 'running';
}

/** The runtimes the picker tells about, and whether none at all can be used. */
export function runtimeNotes(runtimes: readonly RuntimeStatus[]): {
  shown: RuntimeStatus[];
  noneAvailable: boolean;
} {
  const noneAvailable = !runtimes.some((r) => r.availability === 'available');
  return {
    // A runtime that is not installed is only worth a word when nothing else is there.
    shown: runtimes.filter(
      (r) => r.availability !== 'available' && (noneAvailable || r.availability !== 'missing'),
    ),
    noneAvailable,
  };
}

/** The container of a pod that opens when none is chosen. */
export function defaultPodContainer(p: Pod): PodContainer | undefined {
  return p.containers.find((c) => c.default) ?? p.containers[0];
}

/**
 * The container of a pod to open: `chosen` if it is one of it, else its default. `name` is null
 * for the default container (the core then picks it, as `kubectl` does).
 */
export function podContainer(
  p: Pod,
  chosen: string | undefined,
): { container: PodContainer | undefined; name: string | null } {
  const fallback = defaultPodContainer(p);
  const picked = p.containers.find((c) => c.name === chosen) ?? fallback;
  return { container: picked, name: picked && picked !== fallback ? picked.name : null };
}

/** How many of a pod's containers are ready, as `kubectl get pods` shows it (`1/2`). */
export function podReady(p: Pod): string {
  return `${p.containers.filter((c) => c.ready).length}/${p.containers.length}`;
}
