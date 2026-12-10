// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, it } from 'vitest';

import type { Container, Pod, RuntimeStatus } from '@/lib/ipc';

import { newHost } from '../hosts/model';
import {
  containerIsRunning,
  containerMatches,
  groupContainers,
  hostHasShell,
  podContainer,
  podMatches,
  podReady,
  runtimeNotes,
} from './list';

function container(c: Partial<Container> & Pick<Container, 'name'>): Container {
  return {
    runtime: 'docker',
    id: `${c.name}0123456789abcdef`,
    image: 'alpine:3',
    state: 'running',
    status: 'Up 1 hour',
    ports: '',
    project: null,
    service: null,
    pod: null,
    sudo: false,
    ...c,
  };
}

// Running ones first, as the core sorts them.
const CONTAINERS = [
  container({ name: 'shop-web-1', image: 'nginx', project: 'shop', service: 'web' }),
  container({ name: 'redis', image: 'redis:7', ports: '6379/tcp' }),
  container({ name: 'shop-db-1', image: 'postgres:16', project: 'shop', service: 'db' }),
  container({ name: 'blog-web-1', project: 'blog', state: 'exited', status: 'Exited (0)' }),
  container({ name: 'old', state: 'exited', status: 'Exited (1)' }),
];

const POD: Pod = {
  name: 'api-7d9f-x2kqp',
  namespace: 'shop',
  phase: 'Running',
  terminating: false,
  containers: [
    { name: 'envoy', image: 'envoy', ready: true, running: true, default: false },
    { name: 'api', image: 'shop/api:1.4', ready: false, running: true, default: true },
  ],
  workload: { kind: 'Deployment', name: 'api' },
  node: 'node-1',
  created: null,
};

const status = (
  runtime: RuntimeStatus['runtime'],
  availability: RuntimeStatus['availability'],
): RuntimeStatus => ({ runtime, availability, sudo: false, message: null });

describe('containers picker lists', () => {
  it('groups containers by Compose project where their first one comes', () => {
    const groups = groupContainers(CONTAINERS);
    expect(groups.map((g) => g.project)).toEqual(['shop', null, 'blog']);
    expect(groups[0]?.containers.map((c) => c.name)).toEqual(['shop-web-1', 'shop-db-1']);
    expect(groups[1]?.containers.map((c) => c.name)).toEqual(['redis', 'old']);
  });

  it('keeps projects of the same name apart per runtime', () => {
    const groups = groupContainers([
      container({ name: 'a', project: 'x' }),
      container({ name: 'b', project: 'x', runtime: 'podman' }),
    ]);
    expect(groups).toHaveLength(2);
  });

  it('filters by every word, in names, images, projects and ports', () => {
    expect(groupContainers(CONTAINERS, 'shop').flatMap((g) => g.containers)).toHaveLength(2);
    expect(groupContainers(CONTAINERS, 'SHOP postgres')[0]?.containers[0]?.name).toBe('shop-db-1');
    expect(containerMatches(CONTAINERS[1]!, '6379')).toBe(true);
    expect(containerMatches(CONTAINERS[1]!, 'exited')).toBe(false);
    expect(groupContainers(CONTAINERS, 'nothing-like-it')).toEqual([]);
    expect(groupContainers(CONTAINERS, '   ').flatMap((g) => g.containers)).toHaveLength(5);
  });

  it('offers a shell only in running containers', () => {
    expect(containerIsRunning(CONTAINERS[0]!)).toBe(true);
    expect(containerIsRunning(CONTAINERS[4]!)).toBe(false);
    expect(containerIsRunning(container({ name: 'p', state: 'paused' }))).toBe(false);
  });

  it('matches pods by workload, namespace and container', () => {
    expect(podMatches(POD, 'deployment api')).toBe(true);
    expect(podMatches(POD, 'envoy')).toBe(true);
    expect(podMatches(POD, 'shop node-1')).toBe(true);
    expect(podMatches(POD, 'kube-system')).toBe(false);
  });

  it('picks the default container of a pod unless another is chosen', () => {
    expect(podContainer(POD, undefined)).toEqual({ container: POD.containers[1], name: null });
    expect(podContainer(POD, 'api').name).toBeNull();
    expect(podContainer(POD, 'envoy')).toEqual({ container: POD.containers[0], name: 'envoy' });
    expect(podContainer(POD, 'gone').name).toBeNull();
    expect(podReady(POD)).toBe('1/2');
  });

  it('tells about runtimes that cannot be used, missing ones only when nothing can', () => {
    const some = runtimeNotes([
      status('docker', 'available'),
      status('podman', 'missing'),
      status('kubernetes', 'unreachable'),
    ]);
    expect(some.noneAvailable).toBe(false);
    expect(some.shown.map((r) => r.runtime)).toEqual(['kubernetes']);

    const none = runtimeNotes([
      status('docker', 'permissionDenied'),
      status('podman', 'missing'),
      status('kubernetes', 'missing'),
    ]);
    expect(none.noneAvailable).toBe(true);
    expect(none.shown.map((r) => r.runtime)).toEqual(['docker', 'podman', 'kubernetes']);
  });

  it('looks for containers on hosts reached over SSH only', () => {
    const ssh = newHost(null);
    expect(hostHasShell(ssh)).toBe(true);
    const telnet = {
      ...ssh,
      config: {
        ...ssh.config,
        ssh: { ...ssh.config.ssh, enabled: false },
        telnet: { ...ssh.config.telnet, enabled: true },
      },
    };
    expect(hostHasShell(telnet)).toBe(false);
  });
});
