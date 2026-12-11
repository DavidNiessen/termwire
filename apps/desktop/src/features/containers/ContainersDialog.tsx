// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * The containers picker: the Docker and Podman containers and the Kubernetes pods on this device
 * or a saved host, to open a shell in, follow the logs of or browse the files of.
 */
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { FolderOpen, RefreshCw, ScrollText, SquareTerminal } from 'lucide-react';
import { useEffect, useId, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { Button } from '@/components/ui/button';
import { Badge, Select, Spinner } from '@/components/ui/controls';
import { Field, Input, SearchInput } from '@/components/ui/input';
import { Dialog } from '@/components/ui/overlay';
import { cn } from '@/lib/cn';
import { EMPTY } from '@/lib/empty';
import {
  commands,
  errorMessage,
  type Container,
  type ContainerPlace,
  type KubeContexts,
  type Pod,
  type RuntimeStatus,
} from '@/lib/ipc';
import { usePlatform } from '@/lib/platform';
import { useHosts } from '@/lib/queries';

import { openContainerFiles, openContainerLogs, openContainerShell } from './actions';
import {
  containerIsRunning,
  groupContainers,
  hostHasShell,
  podContainer,
  podMatches,
  podReady,
  runtimeNotes,
} from './list';
import {
  LOCAL_PLACE,
  RUNTIME_NAMES,
  hostPlace,
  placeKeyOf,
  refOfContainer,
  refOfPod,
  type PlacedContainer,
} from './model';
import { CONTAINERS_PICKER_EVENT, type ContainersPickerRequest } from './picker';

/** The shells offered besides the best one a container has (`''`). */
const SHELLS = ['bash', 'sh', 'zsh', 'ash'];

/** The namespace select's value for all namespaces (no namespace has this name). */
const ALL = '\u0000all';

function placeOfKey(key: string): ContainerPlace {
  return key.startsWith('host:') ? hostPlace(key.slice(5)) : LOCAL_PLACE;
}

export function ContainersDialog() {
  const { t } = useTranslation();
  const platform = usePlatform();
  const allHosts = useHosts().data ?? EMPTY;
  const hosts = useMemo(
    () =>
      allHosts
        .filter(hostHasShell)
        .sort((a, b) => a.label.localeCompare(b.label, undefined, { numeric: true })),
    [allHosts],
  );
  const [open, setOpen] = useState(false);
  /** The place asked for or chosen; `null`: the default one. */
  const [chosen, setChosen] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [shell, setShell] = useState('');
  const placeId = useId();
  const shellId = useId();

  useEffect(() => {
    const on = (e: Event) => {
      const hostId = (e as CustomEvent<ContainersPickerRequest | null>).detail?.hostId ?? null;
      setChosen(hostId ? placeKeyOf(hostPlace(hostId)) : null);
      setQuery('');
      setOpen(true);
    };
    window.addEventListener(CONTAINERS_PICKER_EVENT, on);
    return () => window.removeEventListener(CONTAINERS_PICKER_EVENT, on);
  }, []);

  const local = !platform.mobile;
  const keys = [...(local ? ['local'] : []), ...hosts.map((h) => placeKeyOf(hostPlace(h.id)))];
  const placeKey = chosen !== null && keys.includes(chosen) ? chosen : (keys[0] ?? null);

  return (
    <Dialog
      open={open}
      onOpenChange={setOpen}
      title={t('containers.title')}
      description={t('containers.description')}
      className="sm:w-[min(94vw,760px)]"
    >
      {placeKey === null ? (
        <p className="text-muted py-6 text-center text-[13px]">{t('containers.noPlaces')}</p>
      ) : (
        <div className="grid gap-3">
          <div className="flex flex-wrap items-end gap-2">
            <div className="flex min-w-[12rem] flex-[2_1_14rem] flex-col gap-1.5">
              <label htmlFor={placeId} className="text-text text-[12.5px] font-medium">
                {t('containers.place')}
              </label>
              <Select id={placeId} value={placeKey} onChange={(e) => setChosen(e.target.value)}>
                {local ? <option value="local">{t('containers.thisDevice')}</option> : null}
                {hosts.map((h) => (
                  <option key={h.id} value={placeKeyOf(hostPlace(h.id))}>
                    {h.label}
                  </option>
                ))}
              </Select>
            </div>
            <div className="flex min-w-[8rem] flex-[1_1_8rem] flex-col gap-1.5">
              <label htmlFor={shellId} className="text-text text-[12.5px] font-medium">
                {t('containers.shell')}
              </label>
              <Select id={shellId} value={shell} onChange={(e) => setShell(e.target.value)}>
                <option value="">{t('containers.shellAuto')}</option>
                {SHELLS.map((s) => (
                  <option key={s} value={s}>
                    {s}
                  </option>
                ))}
              </Select>
            </div>
          </div>
          <SearchInput
            value={query}
            onValueChange={setQuery}
            placeholder={t('containers.filter')}
            aria-label={t('containers.filter')}
            autoFocus
          />
          <PlaceView
            key={placeKey}
            placeKey={placeKey}
            query={query}
            shell={shell || null}
            onDone={() => setOpen(false)}
          />
        </div>
      )}
    </Dialog>
  );
}

interface PlaceViewProps {
  placeKey: string;
  query: string;
  shell: string | null;
  onDone: () => void;
}

/** What is found on one place: its runtimes, containers and Kubernetes pods. */
function PlaceView({ placeKey, query, shell, onDone }: PlaceViewProps) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const place = useMemo(() => placeOfKey(placeKey), [placeKey]);
  const discovery = useQuery({
    queryKey: ['containers', placeKey, 'discover'],
    queryFn: () => commands.containersDiscover(place),
    // Containers come and go: looked for again each time the picker opens.
    staleTime: 0,
  });
  const refreshing = discovery.isFetching;
  const refresh = () => void qc.invalidateQueries({ queryKey: ['containers', placeKey] });

  const open = (p: PlacedContainer, what: 'shell' | 'logs' | 'files') => {
    onDone();
    if (what === 'shell') openContainerShell(p, shell);
    else if (what === 'logs') openContainerLogs(p);
    else openContainerFiles(p);
  };

  const data = discovery.data;
  return (
    <div className="grid gap-3">
      <div className="flex min-h-9 items-center justify-between gap-2">
        <p className="text-muted flex items-center gap-2 text-[12.5px]" aria-live="polite">
          {refreshing ? (
            <>
              <Spinner className="size-3.5" />
              {t('containers.looking')}
            </>
          ) : data ? (
            t('containers.found', { count: data.containers.length })
          ) : null}
        </p>
        <Button size="sm" variant="ghost" onClick={refresh} disabled={refreshing}>
          <RefreshCw className={cn('size-4', refreshing && 'animate-spin')} />
          {t('containers.refresh')}
        </Button>
      </div>
      {discovery.isError ? (
        <p
          className="text-danger bg-danger-soft rounded-[var(--radius-control)] px-3 py-2 text-[13px]"
          role="alert"
        >
          {t('containers.failed', { error: errorMessage(discovery.error) })}
        </p>
      ) : null}
      {data ? (
        <>
          <RuntimeNotes runtimes={data.runtimes} />
          <ContainerList
            containers={data.containers}
            runtimes={data.runtimes}
            query={query}
            onOpen={(c, what) => open({ place, container: refOfContainer(c) }, what)}
          />
          {data.kubernetes ? (
            <KubeSection
              place={place}
              placeKey={placeKey}
              kube={data.kubernetes}
              query={query}
              onOpen={open}
            />
          ) : null}
        </>
      ) : null}
    </div>
  );
}

/** The runtimes that cannot be used here, each with why. */
function RuntimeNotes({ runtimes }: { runtimes: RuntimeStatus[] }) {
  const { t } = useTranslation();
  const { shown, noneAvailable } = runtimeNotes(runtimes);
  if (shown.length === 0) return null;
  return (
    <div className="bg-text/[0.04] grid gap-1.5 rounded-[var(--radius-card)] px-3 py-2.5 text-[12.5px]">
      {noneAvailable ? <p className="font-medium">{t('containers.noRuntime')}</p> : null}
      <ul className="grid gap-1">
        {shown.map((r) => (
          <li key={r.runtime} className="text-muted">
            <span className="text-text font-medium">{RUNTIME_NAMES[r.runtime]}</span>
            {': '}
            {t(`containers.availability.${r.availability}`)}
            {r.message ? (
              <span
                className="text-subtle mt-0.5 block truncate font-mono text-[11.5px]"
                title={r.message}
              >
                {r.message}
              </span>
            ) : null}
          </li>
        ))}
      </ul>
    </div>
  );
}

type OpenWhat = 'shell' | 'logs' | 'files';

/** The Docker and Podman containers, by Compose project. */
function ContainerList({
  containers,
  runtimes,
  query,
  onOpen,
}: {
  containers: Container[];
  runtimes: RuntimeStatus[];
  query: string;
  onOpen: (c: Container, what: OpenWhat) => void;
}) {
  const { t } = useTranslation();
  const headingId = useId();
  const groups = groupContainers(containers, query);
  const usable = runtimes.some((r) => r.runtime !== 'kubernetes' && r.availability === 'available');
  // Which runtime a container is of is worth showing only where there are both.
  const both = new Set(containers.map((c) => c.runtime)).size > 1;
  if (!usable && containers.length === 0) return null;
  return (
    <section aria-labelledby={headingId} className="grid gap-1.5">
      <h3 id={headingId} className="text-subtle text-[12px] font-medium">
        {t('containers.containers')}
      </h3>
      {containers.length === 0 ? (
        <p className="text-muted py-2 text-[13px]">{t('containers.none')}</p>
      ) : groups.length === 0 ? (
        <p className="text-muted py-2 text-[13px]">{t('containers.noMatch', { query })}</p>
      ) : (
        groups.map((g) => (
          <div key={g.key} className="grid gap-0.5">
            {g.project !== null ? (
              <h4 className="text-muted mt-1 flex items-center gap-1.5 px-2.5 text-[12px] font-semibold">
                {g.project}
                <span className="text-subtle font-medium">{t('containers.compose')}</span>
              </h4>
            ) : null}
            <ul
              className={cn(
                'grid gap-0.5',
                g.project !== null && 'border-border ml-1 border-l pl-2',
              )}
            >
              {g.containers.map((c) => (
                <ContainerRow
                  key={`${c.runtime}:${c.id}`}
                  c={c}
                  showRuntime={both}
                  onOpen={onOpen}
                />
              ))}
            </ul>
          </div>
        ))
      )}
    </section>
  );
}

function ContainerRow({
  c,
  showRuntime,
  onOpen,
}: {
  c: Container;
  showRuntime: boolean;
  onOpen: (c: Container, what: OpenWhat) => void;
}) {
  const { t } = useTranslation();
  const running = containerIsRunning(c);
  const name = c.name || c.id.slice(0, 12);
  const details = [c.image, c.status, c.ports, c.pod ? t('containers.inPod', { pod: c.pod }) : null]
    .filter(Boolean)
    .join(' · ');
  return (
    <li
      className="hover:bg-text/[0.05] flex flex-wrap items-center gap-x-3 gap-y-1.5 rounded-[var(--radius-tab)] px-2.5 py-1.5"
      data-container={name}
    >
      <StateDot on={running} />
      <div className="min-w-0 flex-[1_1_14rem]">
        <div className="flex min-w-0 items-center gap-1.5">
          <span className="truncate text-[13px] font-semibold">{name}</span>
          {showRuntime ? <Badge>{RUNTIME_NAMES[c.runtime]}</Badge> : null}
          {c.sudo ? (
            <span title={t('containers.sudoHint')}>
              <Badge tone="warning">sudo</Badge>
            </span>
          ) : null}
        </div>
        <div className="text-subtle truncate text-xs" title={details}>
          {details}
        </div>
      </div>
      <Actions name={name} running={running} onOpen={(what) => onOpen(c, what)} />
    </li>
  );
}

function StateDot({ on }: { on: boolean }) {
  return (
    <span
      aria-hidden
      className={cn('size-2 shrink-0 rounded-full', on ? 'bg-success' : 'bg-text/25')}
    />
  );
}

/** Shell, logs and files of a container (a shell and its files only while it runs). */
function Actions({
  name,
  running,
  onOpen,
}: {
  name: string;
  running: boolean;
  onOpen: (what: OpenWhat) => void;
}) {
  const { t } = useTranslation();
  const notRunning = running ? undefined : t('containers.notRunning');
  return (
    <div className="flex shrink-0 gap-1">
      <Button
        size="sm"
        variant="secondary"
        disabled={!running}
        aria-label={t('containers.shellIn', { name })}
        title={notRunning}
        onClick={() => onOpen('shell')}
      >
        <SquareTerminal className="size-3.5" />
        {t('containers.shellAction')}
      </Button>
      <Button
        size="sm"
        variant="ghost"
        aria-label={t('containers.logsOf', { name })}
        onClick={() => onOpen('logs')}
      >
        <ScrollText className="size-3.5" />
        {t('containers.logsAction')}
      </Button>
      <Button
        size="sm"
        variant="ghost"
        disabled={!running}
        aria-label={t('containers.filesOf', { name })}
        title={notRunning}
        onClick={() => onOpen('files')}
      >
        <FolderOpen className="size-3.5" />
        {t('containers.filesAction')}
      </Button>
    </div>
  );
}

/** The pods of a Kubernetes context and namespace. */
function KubeSection({
  place,
  placeKey,
  kube,
  query,
  onOpen,
}: {
  place: ContainerPlace;
  placeKey: string;
  kube: KubeContexts;
  query: string;
  onOpen: (p: PlacedContainer, what: OpenWhat) => void;
}) {
  const { t } = useTranslation();
  const headingId = useId();
  const [context, setContext] = useState<string | null>(kube.current ?? kube.contexts[0] ?? null);
  /** `undefined`: the context's own namespace; `null`: all of them. */
  const [ns, setNs] = useState<string | null | undefined>(undefined);
  /** What is typed where namespaces cannot be listed (`null`: nothing yet). */
  const [draft, setDraft] = useState<string | null>(null);
  const namespaces = useQuery({
    queryKey: ['containers', placeKey, 'namespaces', context],
    queryFn: () => commands.containersNamespaces(place, context),
    staleTime: 0,
  });
  const namespace = ns === undefined ? (namespaces.data?.current ?? null) : ns;
  const pods = useQuery({
    queryKey: ['containers', placeKey, 'pods', context, namespace],
    queryFn: () => commands.containersPods(place, context, namespace),
    enabled: ns !== undefined || !namespaces.isPending,
    staleTime: 0,
  });
  const names = namespaces.data?.names ?? [];
  const listed = namespace === null || names.includes(namespace) ? names : [namespace, ...names];
  const shown = (pods.data ?? EMPTY).filter((p: Pod) => podMatches(p, query));
  const commit = () => {
    if (draft === null) return;
    setNs(draft.trim() || null);
  };

  return (
    <section aria-labelledby={headingId} className="grid gap-2">
      <h3 id={headingId} className="text-subtle mt-2 text-[12px] font-medium">
        {RUNTIME_NAMES.kubernetes}
      </h3>
      <div className="grid gap-2 sm:grid-cols-2">
        <Field label={t('containers.context')}>
          {(id) => (
            <Select
              id={id}
              value={context ?? ''}
              onChange={(e) => {
                setContext(e.target.value || null);
                setNs(undefined);
                setDraft(null);
              }}
            >
              {kube.contexts.length === 0 ? (
                <option value="">{t('containers.currentContext')}</option>
              ) : null}
              {kube.contexts.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field
          label={t('containers.namespace')}
          error={namespaces.isError ? errorMessage(namespaces.error) : undefined}
          hint={
            namespaces.isSuccess && names.length === 0 ? t('containers.namespaceHint') : undefined
          }
        >
          {(id) =>
            namespaces.isSuccess && names.length === 0 ? (
              <Input
                id={id}
                value={draft ?? namespace ?? ''}
                placeholder={t('containers.allNamespaces')}
                onChange={(e) => setDraft(e.target.value)}
                onBlur={commit}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    commit();
                  }
                }}
              />
            ) : (
              <Select
                id={id}
                value={namespace ?? ALL}
                disabled={namespaces.isPending}
                onChange={(e) => setNs(e.target.value === ALL ? null : e.target.value)}
              >
                <option value={ALL}>{t('containers.allNamespaces')}</option>
                {listed.map((n) => (
                  <option key={n} value={n}>
                    {n}
                  </option>
                ))}
              </Select>
            )
          }
        </Field>
      </div>
      {pods.isError ? (
        <p
          className="text-danger bg-danger-soft rounded-[var(--radius-control)] px-3 py-2 text-[13px]"
          role="alert"
        >
          {t('containers.podsFailed', { error: errorMessage(pods.error) })}
        </p>
      ) : pods.isPending ? (
        <p className="text-muted flex items-center gap-2 py-2 text-[13px]">
          <Spinner className="size-3.5" />
          {t('containers.loadingPods')}
        </p>
      ) : pods.data.length === 0 ? (
        <p className="text-muted py-2 text-[13px]">{t('containers.noPods')}</p>
      ) : shown.length === 0 ? (
        <p className="text-muted py-2 text-[13px]">{t('containers.noMatch', { query })}</p>
      ) : (
        <ul className="grid gap-0.5">
          {shown.map((p) => (
            <PodRow
              key={`${p.namespace}/${p.name}`}
              pod={p}
              showNamespace={namespace === null}
              onOpen={(container, what) =>
                onOpen({ place, container: refOfPod(p, context, container) }, what)
              }
            />
          ))}
        </ul>
      )}
    </section>
  );
}

const PHASE_TONE: Record<string, 'success' | 'warning' | 'danger' | 'neutral'> = {
  Running: 'success',
  Pending: 'warning',
  Failed: 'danger',
  Unknown: 'danger',
};

function PodRow({
  pod,
  showNamespace,
  onOpen,
}: {
  pod: Pod;
  showNamespace: boolean;
  onOpen: (container: string | null, what: OpenWhat) => void;
}) {
  const { t } = useTranslation();
  const [chosen, setChosen] = useState<string | undefined>(undefined);
  const { container, name } = podContainer(pod, chosen);
  const running = pod.phase === 'Running' && (container?.running ?? false);
  const label = name ? `${pod.name}/${name}` : pod.name;
  const details = [
    showNamespace ? pod.namespace : null,
    pod.workload ? `${pod.workload.kind}/${pod.workload.name}` : null,
    t('containers.ready', { ready: podReady(pod) }),
    pod.node,
  ]
    .filter(Boolean)
    .join(' · ');
  return (
    <li
      className="hover:bg-text/[0.05] flex flex-wrap items-center gap-x-3 gap-y-1.5 rounded-[var(--radius-tab)] px-2.5 py-1.5"
      data-pod={pod.name}
    >
      <StateDot on={pod.phase === 'Running'} />
      <div className="min-w-0 flex-[1_1_14rem]">
        <div className="flex min-w-0 items-center gap-1.5">
          <span className="truncate text-[13px] font-semibold">{pod.name}</span>
          <Badge tone={PHASE_TONE[pod.phase] ?? 'neutral'}>{pod.phase}</Badge>
          {pod.terminating ? <Badge tone="warning">{t('containers.terminating')}</Badge> : null}
        </div>
        <div className="text-subtle truncate text-xs" title={details}>
          {details}
        </div>
      </div>
      {pod.containers.length > 1 ? (
        <Select
          aria-label={t('containers.podContainer', { pod: pod.name })}
          className="h-7 w-auto min-w-[8rem] text-[12.5px] pointer-coarse:h-10"
          value={container?.name ?? ''}
          onChange={(e) => setChosen(e.target.value)}
        >
          {pod.containers.map((c) => (
            <option key={c.name} value={c.name}>
              {c.default ? t('containers.defaultContainer', { name: c.name }) : c.name}
            </option>
          ))}
        </Select>
      ) : null}
      <Actions name={label} running={running} onOpen={(what) => onOpen(name, what)} />
    </li>
  );
}
