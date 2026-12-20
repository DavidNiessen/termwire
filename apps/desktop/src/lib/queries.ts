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
  type VaultChanged,
} from './ipc';
import { queueSettings, readSettings } from './settingsWrites';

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

/**
 * The queries a vault change makes stale: those of its kind, and for a settings document
 * only those of that document (some change all the time, e.g. the open tabs). Everything
 * for a kind this does not know.
 */
export function changedQueries(e: VaultChanged): { queryKey: string[] } | undefined {
  if (e.kind === 'settings' && e.name !== undefined) return { queryKey: ['settings', e.name] };
  const key = kindToKey[e.kind];
  return key ? { queryKey: key } : undefined;
}

/** Keeps the query cache in sync with changes made anywhere (other windows, sync, imports). */
export function useVaultEvents(enabled: boolean): void {
  const qc = useQueryClient();
  useEffect(() => {
    if (!enabled) return;
    let unlisten: (() => void) | undefined;
    let cancelled = false;
    let unlistenRuns: (() => void) | undefined;
    void onVaultChanged((e) => {
      void qc.invalidateQueries(changedQueries(e));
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

/** A change to a settings document: keys to merge in, or the whole document. */
type SettingsChange<T> = { patch: Partial<T> } | { value: T };

/** Typed settings document stored (encrypted) in the vault. */
export function useSettings<T extends object>(name: string, defaults: T) {
  const qc = useQueryClient();
  const key = ['settings', name];
  const withDefaults = (v: unknown): T => ({ ...defaults, ...((v ?? {}) as Partial<T>) });
  const query = useQuery({
    queryKey: key,
    // Not older than a change still being saved (see `change`).
    queryFn: async () => withDefaults(await readSettings(name)),
  });
  /**
   * Shows a change at once where the document is loaded, and saves it in the order made, one
   * write of the document after the other (see `settingsWrites`). Each change is merged into
   * the document as stored with the changes before it, never into the defaults shown while it
   * loads or could not be read: that would save them over the user's settings. A failed save
   * shows what is stored again.
   */
  const change = (c: SettingsChange<T>) => {
    const shown = qc.getQueryData<T>(key);
    if ('value' in c) qc.setQueryData(key, c.value);
    else if (shown) qc.setQueryData(key, { ...shown, ...c.patch });
    let saving = false;
    queueSettings(name, async () => {
      // The writes queued before are done. Read here, not through the query: its read waits
      // for this write.
      const base = qc.getQueryData<T>(key) ?? withDefaults(await commands.getSettings(name));
      const value = 'value' in c ? c.value : { ...base, ...c.patch };
      qc.setQueryData(key, value);
      saving = true;
      await commands.saveSettings(name, value, false);
    }).catch((e: unknown) => {
      toast.error(errorMessage(e));
      // What is shown goes back to what is stored (a document that could not be read shows
      // nothing of the change).
      if (saving) void qc.invalidateQueries({ queryKey: key });
    });
  };
  return {
    settings: query.data ?? defaults,
    loading: query.isLoading,
    update: (patch: Partial<T>) => change({ patch }),
    /** Saves `value` as the whole document (`update` merges, so it cannot remove a key). */
    replace: (value: T) => change({ value }),
  };
}
