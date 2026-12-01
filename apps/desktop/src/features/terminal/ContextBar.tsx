// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * The terminal's context bar: working directory, git branch and how the last command went.
 * Shown when the shell reports its directory (shell integration).
 */
import { writeText } from '@tauri-apps/plugin-clipboard-manager';
import { CircleCheck, CircleX, FolderOpen, GitBranch } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';

import { cn } from '@/lib/cn';

import { formatDuration } from './blocks';
import {
  formatBytes,
  formatUptime,
  hasVitals,
  levelOf,
  loadPercent,
  usedPercent,
  type Level,
  type Vitals,
} from './vitals';

export interface TermContextView {
  cwd: string;
  gitHead: string | null;
  last: { exit: number | null; ms: number | null } | null;
}

/** `/home/me/src` → `~/src` (also `/Users/me`, `/root` and Windows' `C:\Users\me`). */
export function shortenHome(path: string): string {
  return path
    .replace(/^(\/home\/[^/]+|\/Users\/[^/]+|\/root)(?=\/|$)/, '~')
    .replace(/^[A-Za-z]:[\\/]Users[\\/][^\\/]+(?=[\\/]|$)/i, '~');
}

const LEVEL_CLASS: Record<Level, string> = {
  ok: '',
  warn: 'text-warning',
  high: 'text-danger',
};

/** Load, CPU, memory, disk and uptime of the host, each only when it is known. */
function VitalsView({ v }: { v: Vitals }) {
  const { t } = useTranslation();
  const mem = usedPercent(v.memoryTotal, v.memoryAvailable);
  const disk = usedPercent(v.diskTotal, v.diskAvailable);
  const load = loadPercent(v);
  const part = (key: string, text: string, title: string, percent: number | null) => (
    <span
      key={key}
      title={title}
      className={cn('shrink-0 tabular-nums', percent !== null && LEVEL_CLASS[levelOf(percent)])}
    >
      {text}
    </span>
  );
  return (
    <span
      data-testid="host-vitals"
      aria-label={t('terminal.vitals.label')}
      className="flex min-w-0 items-center gap-2.5 overflow-hidden font-mono"
    >
      {v.load !== null
        ? part(
            'load',
            t('terminal.vitals.load', { value: v.load.toFixed(2) }),
            t('terminal.vitals.loadTitle', { cpus: v.cpus ?? '?' }),
            load,
          )
        : null}
      {v.cpuPercent !== null
        ? part(
            'cpu',
            t('terminal.vitals.cpu', { value: Math.round(v.cpuPercent) }),
            t('terminal.vitals.cpu', { value: v.cpuPercent.toFixed(1) }),
            v.cpuPercent,
          )
        : null}
      {mem !== null && v.memoryTotal !== null && v.memoryAvailable !== null
        ? part(
            'mem',
            t('terminal.vitals.mem', { value: Math.round(mem) }),
            t('terminal.vitals.memTitle', {
              used: formatBytes(v.memoryTotal - v.memoryAvailable),
              total: formatBytes(v.memoryTotal),
            }),
            mem,
          )
        : null}
      {disk !== null && v.diskTotal !== null && v.diskAvailable !== null
        ? part(
            'disk',
            t('terminal.vitals.disk', { value: Math.round(disk) }),
            t('terminal.vitals.diskTitle', {
              free: formatBytes(v.diskAvailable),
              total: formatBytes(v.diskTotal),
            }),
            disk,
          )
        : null}
      {v.uptime !== null
        ? part(
            'up',
            t('terminal.vitals.up', { value: formatUptime(v.uptime) }),
            t('terminal.vitals.upTitle'),
            null,
          )
        : null}
    </span>
  );
}

export function ContextBar({
  view,
  vitals = null,
}: {
  view: TermContextView | null;
  vitals?: Vitals | null;
}) {
  const { t } = useTranslation();
  if (!view) {
    return hasVitals(vitals) ? (
      <div
        data-testid="context-bar"
        className="border-border/60 text-muted flex h-6 shrink-0 items-center gap-3 border-t px-3 text-[11.5px]"
      >
        <span className="flex-1" />
        <VitalsView v={vitals} />
      </div>
    ) : (
      <div className="h-6 shrink-0" aria-hidden />
    );
  }
  const failed = view.last?.exit !== null && view.last?.exit !== undefined && view.last.exit !== 0;
  return (
    <div
      data-testid="context-bar"
      className="border-border/60 text-muted flex h-6 shrink-0 items-center gap-3 border-t px-3 text-[11.5px]"
    >
      <button
        type="button"
        title={t('terminal.context.copyPath')}
        onClick={() =>
          void writeText(view.cwd).then(() => toast.success(t('terminal.block.copied')))
        }
        className="hover:text-text flex min-w-0 items-center gap-1.5 font-mono"
      >
        <FolderOpen className="size-3.5 shrink-0" aria-hidden />
        <span className="truncate">{shortenHome(view.cwd)}</span>
      </button>
      {view.gitHead ? (
        <span className="text-accent-text flex min-w-0 items-center gap-1 font-mono">
          <GitBranch className="size-3.5 shrink-0" aria-hidden />
          <span className="truncate">{view.gitHead}</span>
        </span>
      ) : null}
      <span className="flex-1" />
      {hasVitals(vitals) ? <VitalsView v={vitals} /> : null}
      {view.last ? (
        <span
          className={cn(
            'flex shrink-0 items-center gap-1',
            failed ? 'text-danger' : 'text-success',
          )}
        >
          {failed ? (
            <CircleX className="size-3.5" aria-hidden />
          ) : (
            <CircleCheck className="size-3.5" aria-hidden />
          )}
          {failed ? t('terminal.block.exit', { code: view.last.exit }) : t('terminal.context.ok')}
          {view.last.ms !== null ? (
            <span className="text-subtle">· {formatDuration(view.last.ms)}</span>
          ) : null}
        </span>
      ) : null}
    </div>
  );
}
