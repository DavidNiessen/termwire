// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Whether the editor's AI entries show and what choosing one does when the local AI is not
 * ready: builds without the local AI hide every entry; a missing model opens the offer to set
 * it up (`AiOffer`); the feature switched off points to Settings → Local AI. Nothing is ever
 * downloaded or switched on without the user saying so.
 */
import { useQuery } from '@tanstack/react-query';
import type { editor as MonacoEditor } from 'monaco-editor';
import { toast } from 'sonner';

import { commands, errorMessage, type AiStatus } from '@/lib/ipc';
import i18n from '@/lib/i18n';
import { queryClient } from '@/lib/queries';
import { useApp } from '@/stores/app';

import { requestAiSetup } from '../../ai/AiOffer';
import type { AiSettings } from '../../ai/settings';
import { aiCompiledOut, aiReadiness } from './codeAi';

/** Monaco context key: the AI entries of the editor's context menu show. */
export const AI_CONTEXT_KEY = 'termwireAiAvailable';

const STATUS_KEY = ['aiStatus'];

/** `true` once known that this build has the local AI, `false` once known it has not. */
let built: boolean | null = null;
const keys = new Set<MonacoEditor.IContextKey<boolean>>();
let checking: Promise<void> | null = null;

function learn(status: AiStatus): void {
  built = !aiCompiledOut(status);
  for (const k of keys) k.set(built);
}

/** Asks the core once whether the local AI is built in (for the context menus). */
function checkBuilt(): void {
  checking ??= commands.aiStatus().then(learn, () => undefined);
}

/** Shows the editor's AI context menu entries once the local AI is known to be built in. */
export function trackAiContextKey(ed: MonacoEditor.IStandaloneCodeEditor): void {
  const key = ed.createContextKey<boolean>(AI_CONTEXT_KEY, built ?? false);
  keys.add(key);
  ed.onDidDispose(() => keys.delete(key));
  checkBuilt();
}

/** Whether the local AI is known to be built in (for providers that run synchronously). */
export function aiBuiltIn(): boolean {
  checkBuilt();
  return built === true;
}

/** Whether the editor's AI entries show (palette, Problems panel). */
export function useAiShown(): boolean {
  const status = useQuery({ queryKey: STATUS_KEY, queryFn: () => commands.aiStatus() }).data;
  return status !== undefined && !aiCompiledOut(status);
}

function openAiSettings(): void {
  useApp.getState().setSection('settings');
}

/**
 * Checks that the local AI can answer now. If it cannot, tells the user what to do (offers
 * the download, or points to the settings) and returns `false`.
 */
export async function ensureAiReady(): Promise<boolean> {
  let status: AiStatus;
  let enabled: boolean;
  try {
    const [s, settings] = await Promise.all([commands.aiStatus(), commands.getSettings('ai')]);
    status = s;
    enabled = Boolean((settings as Partial<AiSettings> | null)?.enabled);
  } catch (e) {
    toast.error(errorMessage(e));
    return false;
  }
  queryClient.setQueryData(STATUS_KEY, status);
  learn(status);
  const t = i18n.t.bind(i18n);
  const settingsAction = { label: t('editorAi.openSettings'), onClick: openAiSettings };
  switch (aiReadiness(status, enabled)) {
    case 'ready':
      return true;
    case 'setup':
      requestAiSetup();
      return false;
    case 'disabled':
      toast(t('editorAi.disabled'), { action: settingsAction });
      return false;
    case 'downloading':
      toast.info(t('editorAi.downloading'));
      return false;
    case 'error':
      toast.error(status.error ?? t('ai.state.error'), { action: settingsAction });
      return false;
    case 'unavailable':
      return false;
  }
}
