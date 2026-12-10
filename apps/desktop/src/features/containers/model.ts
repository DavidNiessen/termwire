// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Containers as tabs and file sources keep them: a place (this device or a saved host) and a
 * reference to a Docker or Podman container or a Kubernetes pod, which outlives the container
 * (a name for Docker, the workload for a pod).
 */
import type {
  Container,
  ContainerAction,
  ContainerPlace,
  ContainerRef,
  ContainerRuntime,
  FsSource,
  Pod,
} from '@/lib/ipc';
import i18n from '@/lib/i18n';

/** A container of a place: what container tabs, explorer panes and editor files keep. */
export interface PlacedContainer {
  place: ContainerPlace;
  container: ContainerRef;
}

export const LOCAL_PLACE: ContainerPlace = { type: 'local' };

/** The place of a saved host. */
export function hostPlace(hostId: string): ContainerPlace {
  return { type: 'host', hostId };
}

/** The saved host a place is, if any. */
export function hostOf(place: ContainerPlace): string | null {
  return place.type === 'host' ? place.hostId : null;
}

export function placeKeyOf(place: ContainerPlace): string {
  return place.type === 'local' ? 'local' : `host:${place.hostId}`;
}

/**
 * Names a container of a place for caches and comparisons, as the core does: the same key,
 * the same files. Its label (only shown) and workload (how it is found again) are left out.
 */
export function containerKey({ place, container: c }: PlacedContainer): string {
  return JSON.stringify([
    placeKeyOf(place),
    c.runtime,
    c.target,
    c.sudo,
    c.context,
    c.namespace,
    c.container,
    c.user,
  ]);
}

export function sameContainer(a: PlacedContainer, b: PlacedContainer): boolean {
  return containerKey(a) === containerKey(b);
}

/**
 * A short, stable name for a container made of letters and digits only (a URI authority):
 * two 32-bit FNV-1a hashes of its key.
 */
export function containerSlug(p: PlacedContainer): string {
  const key = containerKey(p);
  const fnv = (seed: number) => {
    let h = seed >>> 0;
    for (let i = 0; i < key.length; i++) {
      h ^= key.charCodeAt(i);
      h = Math.imul(h, 0x01000193) >>> 0;
    }
    return h.toString(16).padStart(8, '0');
  };
  return `${fnv(0x811c9dc5)}${fnv(0x050c5d1f)}`;
}

/** The title of a container tab: the container's name, and "logs" for its logs. */
export function containerTitle(label: string, action: ContainerAction): string {
  return action.type === 'logs' ? i18n.t('containers.logsTab', { name: label }) : label;
}

/** The file source of a container's files. */
export function containerSource(p: PlacedContainer): FsSource {
  return { type: 'container', place: p.place, container: p.container };
}

/** The reference a Docker or Podman container is kept by: its name, which survives recreating. */
export function refOfContainer(c: Container): ContainerRef {
  const named = c.name !== '';
  return {
    runtime: c.runtime,
    target: named ? c.name : c.id,
    label: named ? c.name : c.id.slice(0, 12),
    sudo: c.sudo,
    context: null,
    namespace: null,
    container: null,
    workload: null,
    user: null,
  };
}

/**
 * The reference a container of a pod is kept by: the pod, and its workload to find a running
 * pod of it when the pod is gone. `container` null: the pod's default container.
 */
export function refOfPod(pod: Pod, context: string | null, container: string | null): ContainerRef {
  return {
    runtime: 'kubernetes',
    target: pod.name,
    label: container && pod.containers.length > 1 ? `${pod.name}/${container}` : pod.name,
    sudo: false,
    context,
    namespace: pod.namespace,
    container,
    workload: pod.workload,
    user: null,
  };
}

export const RUNTIME_NAMES: Record<ContainerRuntime, string> = {
  docker: 'Docker',
  podman: 'Podman',
  kubernetes: 'Kubernetes',
};

const RUNTIMES: readonly ContainerRuntime[] = ['docker', 'podman', 'kubernetes'];

const optionalString = (v: unknown) => v === null || v === undefined || typeof v === 'string';

/**
 * Reads a container of a saved tab or file (persisted data, possibly from another version):
 * `null` unless it has the shape the core expects. The core checks the words themselves.
 */
export function readPlacedContainer(v: unknown): PlacedContainer | null {
  if (!v || typeof v !== 'object') return null;
  const { place, container } = v as { place?: unknown; container?: unknown };
  if (!place || typeof place !== 'object' || !container || typeof container !== 'object') {
    return null;
  }
  const p = place as { type?: unknown; hostId?: unknown };
  let readPlace: ContainerPlace;
  if (p.type === 'local') readPlace = LOCAL_PLACE;
  else if (p.type === 'host' && typeof p.hostId === 'string' && p.hostId) {
    readPlace = hostPlace(p.hostId);
  } else return null;
  const c = container as Record<string, unknown>;
  if (
    !RUNTIMES.includes(c.runtime as ContainerRuntime) ||
    typeof c.target !== 'string' ||
    !c.target ||
    typeof c.label !== 'string' ||
    !['context', 'namespace', 'container', 'user'].every((k) => optionalString(c[k]))
  ) {
    return null;
  }
  const w = c.workload as { kind?: unknown; name?: unknown } | null | undefined;
  const workload =
    w && typeof w === 'object' && typeof w.kind === 'string' && typeof w.name === 'string'
      ? { kind: w.kind, name: w.name }
      : null;
  const str = (k: string) => (typeof c[k] === 'string' ? c[k] : null);
  return {
    place: readPlace,
    container: {
      runtime: c.runtime as ContainerRuntime,
      target: c.target,
      label: c.label || c.target,
      sudo: c.sudo === true,
      context: str('context'),
      namespace: str('namespace'),
      container: str('container'),
      workload,
      user: str('user'),
    },
  };
}

/** Reads what a saved container tab showed: `null` unless it is a shell or its logs. */
export function readContainerAction(v: unknown): ContainerAction | null {
  if (!v || typeof v !== 'object') return null;
  const a = v as { type?: unknown; shell?: unknown };
  if (a.type === 'logs') return { type: 'logs' };
  if (a.type !== 'shell') return null;
  return { type: 'shell', shell: typeof a.shell === 'string' && a.shell ? a.shell : null };
}
