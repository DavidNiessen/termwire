// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * The containers the browser mock finds: on this device Docker with a Compose project, a
 * container of its own and an exited one, and a Kubernetes cluster with two contexts; on a saved
 * host Docker through `sudo -n` and no cluster.
 */
import type {
  ContainerPlace,
  Container_Serialize as Container,
  Discovery_Serialize as Discovery,
  Namespaces,
  Pod_Serialize as Pod,
  RuntimeStatus_Serialize as RuntimeStatus,
} from './bindings';

type Handler = (args: Record<string, unknown>) => unknown;

const fail = (code: string, message: string) => ({ code, message });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function container(c: Partial<Container> & Pick<Container, 'id' | 'name' | 'image'>): Container {
  return {
    runtime: 'docker',
    state: 'running',
    status: 'Up 2 hours',
    ports: '',
    project: null,
    service: null,
    pod: null,
    sudo: false,
    ...c,
  };
}

function dockerContainers(sudo: boolean): Container[] {
  return [
    container({
      id: 'a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f9',
      name: 'shop-web-1',
      image: 'nginx:1.27-alpine',
      status: 'Up 3 hours',
      ports: '0.0.0.0:8080->80/tcp',
      project: 'shop',
      service: 'web',
      sudo,
    }),
    container({
      id: 'b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f9a1',
      name: 'shop-api-1',
      image: 'python:3.12-slim',
      status: 'Up 3 hours (healthy)',
      ports: '8000/tcp',
      project: 'shop',
      service: 'api',
      sudo,
    }),
    container({
      id: 'c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f9a1b2',
      name: 'redis-cache',
      image: 'redis:7',
      status: 'Up 5 days',
      ports: '127.0.0.1:6379->6379/tcp',
      sudo,
    }),
    container({
      id: 'd4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f9a1b2c3',
      name: 'shop-migrate-1',
      image: 'python:3.12-slim',
      state: 'exited',
      status: 'Exited (0) 3 hours ago',
      project: 'shop',
      service: 'migrate',
      sudo,
    }),
  ];
}

function status(
  runtime: RuntimeStatus['runtime'],
  availability: RuntimeStatus['availability'],
  extra: Partial<RuntimeStatus> = {},
): RuntimeStatus {
  return { runtime, availability, sudo: false, message: null, ...extra };
}

function discover(place: ContainerPlace): Discovery {
  if (place.type === 'local') {
    return {
      runtimes: [
        status('docker', 'available'),
        status('podman', 'missing'),
        status('kubernetes', 'available'),
      ],
      containers: dockerContainers(false),
      kubernetes: { contexts: ['kind-dev', 'prod-eu'], current: 'kind-dev' },
    };
  }
  return {
    runtimes: [
      status('docker', 'available', { sudo: true }),
      status('podman', 'missing'),
      status('kubernetes', 'missing'),
    ],
    containers: dockerContainers(true),
    kubernetes: null,
  };
}

const NAMESPACES: Record<string, Namespaces> = {
  'kind-dev': { names: ['default', 'kube-system', 'shop'], current: 'shop' },
  // A context where the user may not list namespaces (only use their own).
  'prod-eu': { names: [], current: 'team-a' },
};

const minutesAgo = (m: number) => new Date(Date.now() - m * 60_000).toISOString();

const PODS: Record<string, Pod[]> = {
  'kind-dev': [
    {
      name: 'api-7d9f8b6c5d-x2kqp',
      namespace: 'shop',
      phase: 'Running',
      terminating: false,
      containers: [
        { name: 'api', image: 'shop/api:1.4.2', ready: true, running: true, default: true },
        {
          name: 'envoy',
          image: 'envoyproxy/envoy:v1.31',
          ready: true,
          running: true,
          default: false,
        },
      ],
      workload: { kind: 'Deployment', name: 'api' },
      node: 'kind-dev-control-plane',
      created: minutesAgo(180),
    },
    {
      name: 'worker-0',
      namespace: 'shop',
      phase: 'Running',
      terminating: false,
      containers: [
        { name: 'worker', image: 'shop/worker:1.4.2', ready: true, running: true, default: true },
      ],
      workload: { kind: 'StatefulSet', name: 'worker' },
      node: 'kind-dev-control-plane',
      created: minutesAgo(175),
    },
    {
      name: 'coredns-5d78c9869d-8k2lm',
      namespace: 'kube-system',
      phase: 'Running',
      terminating: false,
      containers: [
        {
          name: 'coredns',
          image: 'coredns/coredns:1.11.1',
          ready: true,
          running: true,
          default: true,
        },
      ],
      workload: { kind: 'Deployment', name: 'coredns' },
      node: 'kind-dev-control-plane',
      created: minutesAgo(4000),
    },
  ],
  'prod-eu': [
    {
      name: 'billing-6f7c9d8b4-qq7wz',
      namespace: 'team-a',
      phase: 'Running',
      terminating: false,
      containers: [
        {
          name: 'billing',
          image: 'team-a/billing:2.0.0',
          ready: true,
          running: true,
          default: true,
        },
      ],
      workload: { kind: 'Deployment', name: 'billing' },
      node: 'ip-10-0-3-17',
      created: minutesAgo(1440),
    },
  ],
};

function contextOf(a: Record<string, unknown>): string {
  return typeof a.context === 'string' ? a.context : 'kind-dev';
}

function needCluster(place: ContainerPlace): void {
  if (place.type !== 'local') throw fail('notFound', 'kubectl: command not found');
}

export const containerHandlers: Record<string, Handler> = {
  containers_discover: async (a) => {
    // As the core: the tools take a moment to answer.
    await sleep(250);
    return discover(a.place as ContainerPlace);
  },
  containers_namespaces: async (a) => {
    needCluster(a.place as ContainerPlace);
    await sleep(120);
    const ns = NAMESPACES[contextOf(a)];
    if (!ns) throw fail('notFound', `context "${contextOf(a)}" does not exist`);
    return ns;
  },
  containers_pods: async (a) => {
    needCluster(a.place as ContainerPlace);
    await sleep(150);
    const context = contextOf(a);
    const pods = PODS[context];
    if (!pods) throw fail('notFound', `context "${context}" does not exist`);
    const namespace = typeof a.namespace === 'string' ? a.namespace : null;
    // In prod-eu the user may only see their own namespace.
    if (context === 'prod-eu' && namespace !== 'team-a') {
      throw fail(
        'invalid',
        `pods is forbidden: User "you" cannot list resource "pods" in ${namespace === null ? 'the cluster scope' : `the namespace "${namespace}"`}`,
      );
    }
    return pods.filter((p) => namespace === null || p.namespace === namespace);
  },
};
