// SPDX-License-Identifier: GPL-3.0-or-later
/** React Query hooks over the core's entity commands, invalidated by vault change events. */
import {
  QueryClient,
  useMutation,
  useQuery,
  useQueryClient,
  type UseQueryResult,
} from '@tanstack/react-query';
import { useEffect } from 'react';
import { toast } from 'sonner';

import {
  commands,
  errorMessage,
  onRunbookRun,
  onVaultChanged,
  type Group,
  type Host,
  type Identity,
  type KeyMeta,
  type KnownHost,
  type LogContent,
  type PortForwardRule,
  type Runbook,
  type RunbookRun,
  type Snippet,
  type SnippetPackage,
} from './ipc';

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: { staleTime: Infinity, refetchOnWindowFocus: false, retry: false },
    mutations: {
      onError: (e) => {
        toast.error(errorMessage(e));
      },
    },
  },
});

const kindToKey: Record<string, string[]> = {
  host: ['hosts'],
  group: ['groups'],
  identity: ['identities'],
  key: ['keys'],
  snippet: ['snippets'],
  runbook: ['runbooks'],
  runbookRun: ['runbookRuns'],
  package: ['packages'],
  forward: ['forwards'],
  knownHost: ['knownHosts'],
  settings: ['settings'],
  history: ['history'],
  log: ['logs'],
};

/** Keeps the query cache in sync with changes made anywhere (other windows, sync, imports). */
export function useVaultEvents(enabled: boolean): void {
  const qc = useQueryClient();
  useEffect(() => {
    if (!enabled) return;
    let unlisten: (() => void) | undefined;
    let cancelled = false;
    let unlistenRuns: (() => void) | undefined;
    void onVaultChanged((e) => {
      const key = kindToKey[e.kind];
      void qc.invalidateQueries(key ? { queryKey: key } : undefined);
      // Open logs that were still being recorded may have ended or grown, and output searched
      // before may have changed (a log ended, or went).
      if (e.kind === 'log') {
        void qc.invalidateQueries({ queryKey: ['logSearch'] });
        void qc.invalidateQueries({
          queryKey: ['log'],
          predicate: (q) => (q.state.data as LogContent | undefined)?.recording === true,
        });
      }
    }).then((u) => {
      if (cancelled) u();
      else unlisten = u;
    });
    // Runs in progress update the cached list in place.
    void onRunbookRun((run) => {
      qc.setQueryData<RunbookRun[]>(['runbookRuns'], (old) =>
        old ? [run, ...old.filter((r) => r.id !== run.id)] : old,
      );
    }).then((u) => {
      if (cancelled) u();
      else unlistenRuns = u;
    });
    return () => {
      cancelled = true;
      unlisten?.();
      unlistenRuns?.();
    };
  }, [qc, enabled]);
}

function useList<T>(key: string, fn: () => Promise<T[]>): UseQueryResult<T[]> {
  return useQuery({ queryKey: [key], queryFn: fn });
}

export const useHosts = () => useList<Host>('hosts', () => commands.listHosts());
export const useGroups = () => useList<Group>('groups', () => commands.listGroups());
export const useIdentities = () => useList<Identity>('identities', () => commands.listIdentities());
export const useKeys = () => useList<KeyMeta>('keys', () => commands.listKeys());
export const useSnippets = () => useList<Snippet>('snippets', () => commands.listSnippets());
export const usePackages = () => useList<SnippetPackage>('packages', () => commands.listPackages());
export const useRunbooks = () => useList<Runbook>('runbooks', () => commands.listRunbooks());
export const useRunbookRuns = () =>
  useList<RunbookRun>('runbookRuns', () => commands.listRunbookRuns(null));
export const useForwards = () =>
  useList<PortForwardRule>('forwards', () => commands.listForwards());
export const useKnownHosts = () =>
  useList<KnownHost>('knownHosts', () => commands.listKnownHosts());

function useSave<T>(key: string, fn: (e: T) => Promise<T>) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: fn,
    onSuccess: () => qc.invalidateQueries({ queryKey: [key] }),
  });
}

function useDelete(key: string, fn: (id: string) => Promise<boolean>, also: string[] = []) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: fn,
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: [key] });
      for (const k of also) await qc.invalidateQueries({ queryKey: [k] });
    },
  });
}

export const useSaveHost = () => useSave<Host>('hosts', (e) => commands.saveHost(e));
export const useDeleteHost = () =>
  useDelete('hosts', (id) => commands.deleteHost(id), ['forwards']);
export const useSaveGroup = () => useSave<Group>('groups', (e) => commands.saveGroup(e));
export const useDeleteGroup = () =>
  useDelete('groups', (id) => commands.deleteGroup(id), ['hosts']);
export const useSaveIdentity = () =>
  useSave<Identity>('identities', (e) => commands.saveIdentity(e));
export const useDeleteIdentity = () => useDelete('identities', (id) => commands.deleteIdentity(id));
export const useSaveKey = () => useSave<KeyMeta>('keys', (e) => commands.saveKeyMeta(e));
export const useDeleteKey = () => useDelete('keys', (id) => commands.deleteKeyMeta(id));
export const useSaveSnippet = () => useSave<Snippet>('snippets', (e) => commands.saveSnippet(e));
export const useDeleteSnippet = () => useDelete('snippets', (id) => commands.deleteSnippet(id));
export const useSaveRunbook = () => useSave<Runbook>('runbooks', (e) => commands.saveRunbook(e));
export const useDeleteRunbook = () =>
  useDelete('runbooks', (id) => commands.deleteRunbook(id), ['runbookRuns']);
export const useSavePackage = () =>
  useSave<SnippetPackage>('packages', (e) => commands.savePackage(e));
export const useDeletePackage = () =>
  useDelete('packages', (id) => commands.deletePackage(id), ['snippets']);
export const useSaveForward = () =>
  useSave<PortForwardRule>('forwards', (e) => commands.saveForward(e));
export const useDeleteForward = () => useDelete('forwards', (id) => commands.deleteForward(id));
export const useSaveKnownHost = () =>
  useSave<KnownHost>('knownHosts', (e) => commands.saveKnownHost(e));
export const useDeleteKnownHost = () =>
  useDelete('knownHosts', (id) => commands.deleteKnownHost(id));

/**
 * Saves of each settings document, one after the other: each one saves the document as it is
 * once the one before has been saved, so that none undoes another.
 */
const settingsSaves = new Map<string, Promise<unknown>>();

function serializeSave<R>(name: string, job: () => Promise<R>): Promise<R> {
  const run = (settingsSaves.get(name) ?? Promise.resolve()).then(job);
  const tail = run.catch(() => undefined);
  settingsSaves.set(name, tail);
  void tail.then(() => {
    if (settingsSaves.get(name) === tail) settingsSaves.delete(name);
  });
  return run;
}

/** A change to a settings document: keys to merge in, or the whole document. */
type SettingsChange<T> = { patch: Partial<T> } | { value: T };

/** Typed settings document stored (encrypted) in the vault. */
export function useSettings<T extends object>(name: string, defaults: T) {
  const qc = useQueryClient();
  const queryKey = ['settings', name];
  const queryFn = async () => {
    const v = await commands.getSettings(name);
    return { ...defaults, ...((v ?? {}) as Partial<T>) };
  };
  const query = useQuery({ queryKey, queryFn });
  const mutation = useMutation({
    mutationFn: (change: SettingsChange<T>) =>
      serializeSave(name, async () => {
        // Merged into the document as stored (with the changes before it), never into the
        // defaults shown while it loads: that would save them over the user's settings.
        const base = qc.getQueryData<T>(queryKey) ?? (await qc.query({ queryKey, queryFn }));
        const value = 'value' in change ? change.value : { ...base, ...change.patch };
        qc.setQueryData(queryKey, value);
        await commands.saveSettings(name, value, false);
        return value;
      }),
    onMutate: (change) => {
      // Shown at once when the document is there; otherwise once it has loaded.
      const current = qc.getQueryData<T>(queryKey);
      if ('value' in change) qc.setQueryData(queryKey, change.value);
      else if (current) qc.setQueryData(queryKey, { ...current, ...change.patch });
    },
    onError: (e) => {
      toast.error(errorMessage(e));
      // What is shown goes back to what is stored.
      void qc.invalidateQueries({ queryKey });
    },
  });
  return {
    settings: query.data ?? defaults,
    loading: query.isLoading,
    update: (patch: Partial<T>) => {
      mutation.mutate({ patch });
    },
    /** Saves `value` as the whole document (`update` merges, so it cannot remove a key). */
    replace: (value: T) => {
      mutation.mutate({ value });
    },
  };
}
