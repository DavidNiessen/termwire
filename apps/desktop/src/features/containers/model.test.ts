// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, it } from 'vitest';

import type { Container, ContainerRef, Pod } from '@/lib/ipc';

import {
  containerKey,
  containerSlug,
  hostPlace,
  LOCAL_PLACE,
  readContainerAction,
  readPlacedContainer,
  refOfContainer,
  refOfPod,
  sameContainer,
} from './model';

const web: ContainerRef = {
  runtime: 'docker',
  target: 'web',
  label: 'web',
  sudo: false,
  context: null,
  namespace: null,
  container: null,
  workload: null,
  user: null,
};

const pod = (containers: string[]): Pod => ({
  name: 'api-7f9-abc',
  namespace: 'shop',
  phase: 'Running',
  terminating: false,
  containers: containers.map((name, i) => ({
    name,
    image: `${name}:1`,
    ready: true,
    running: true,
    default: i === 0,
  })),
  workload: { kind: 'Deployment', name: 'api' },
  node: 'n1',
  created: null,
});

describe('container keys', () => {
  it('match the key the core computes', () => {
    // `container_key` in src-tauri/src/commands/containers.rs asserts the same string.
    expect(containerKey({ place: LOCAL_PLACE, container: web })).toBe(
      '["local","docker","web",false,null,null,null,null]',
    );
  });

  it('ignore the label but not the place, user or container', () => {
    const here = { place: LOCAL_PLACE, container: web };
    expect(sameContainer(here, { ...here, container: { ...web, label: 'renamed' } })).toBe(true);
    expect(sameContainer(here, { place: hostPlace('h1'), container: web })).toBe(false);
    expect(sameContainer(here, { ...here, container: { ...web, user: 'root' } })).toBe(false);
  });

  it('give a stable slug of letters and digits', () => {
    const slug = containerSlug({ place: hostPlace('h1'), container: web });
    expect(slug).toMatch(/^[0-9a-f]{16}$/);
    expect(containerSlug({ place: hostPlace('h1'), container: web })).toBe(slug);
    expect(containerSlug({ place: hostPlace('h2'), container: web })).not.toBe(slug);
  });
});

describe('references', () => {
  it('keep Docker containers by name, or by id when they have none', () => {
    const c: Container = {
      runtime: 'podman',
      id: '0123456789abcdef0123',
      name: '',
      image: 'alpine',
      state: 'running',
      status: 'Up',
      ports: '',
      project: null,
      service: null,
      pod: null,
      sudo: true,
    };
    expect(refOfContainer(c)).toMatchObject({
      target: c.id,
      label: '0123456789ab',
      sudo: true,
    });
    expect(refOfContainer({ ...c, name: 'db' })).toMatchObject({ target: 'db', label: 'db' });
  });

  it('keep pods with their workload, naming the container only when there are several', () => {
    expect(refOfPod(pod(['api']), 'prod', 'api')).toMatchObject({
      runtime: 'kubernetes',
      target: 'api-7f9-abc',
      label: 'api-7f9-abc',
      context: 'prod',
      namespace: 'shop',
      container: 'api',
      workload: { kind: 'Deployment', name: 'api' },
    });
    expect(refOfPod(pod(['api', 'sidecar']), null, 'sidecar').label).toBe('api-7f9-abc/sidecar');
  });
});

describe('reading saved containers', () => {
  it('reads what was saved', () => {
    const saved = JSON.parse(
      JSON.stringify({ place: hostPlace('h1'), container: refOfPod(pod(['a']), 'c', null) }),
    ) as unknown;
    expect(readPlacedContainer(saved)).toEqual(saved);
    expect(readContainerAction({ type: 'logs' })).toEqual({ type: 'logs' });
    expect(readContainerAction({ type: 'shell', shell: 'zsh' })).toEqual({
      type: 'shell',
      shell: 'zsh',
    });
    expect(readContainerAction({ type: 'shell' })).toEqual({ type: 'shell', shell: null });
  });

  it('refuses what it does not understand', () => {
    for (const bad of [
      null,
      'web',
      { place: { type: 'local' } },
      { place: { type: 'cloud' }, container: web },
      { place: { type: 'host', hostId: '' }, container: web },
      { place: LOCAL_PLACE, container: { ...web, runtime: 'lxc' } },
      { place: LOCAL_PLACE, container: { ...web, target: '' } },
      { place: LOCAL_PLACE, container: { ...web, namespace: 3 } },
    ]) {
      expect(readPlacedContainer(bad)).toBeNull();
    }
    expect(readContainerAction({ type: 'exec' })).toBeNull();
    expect(readContainerAction(undefined)).toBeNull();
  });

  it('fills in what older or partial saves leave out', () => {
    const read = readPlacedContainer({
      place: LOCAL_PLACE,
      container: { runtime: 'docker', target: 'web', label: '', workload: { kind: 1 } },
    });
    expect(read?.container).toEqual({ ...web, label: 'web' });
  });
});
