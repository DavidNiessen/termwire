// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * The Logs view: every recorded session, searched by name and by what was printed in it,
 * filtered by kind, host or terminal, device, time and bookmark, and sorted.
 */
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Bookmark,
  BookmarkCheck,
  Container,
  Download,
  History,
  Loader2,
  Network,
  Search,
  Server,
  SquareTerminal,
  Trash2,
  Usb,
  Wifi,
  X,
} from 'lucide-react';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';

import { askConfirm, askText } from '@/components/ask';
import { OsIcon } from '@/components/OsIcon';
import { Button } from '@/components/ui/button';
import { Select } from '@/components/ui/controls';
import { SearchInput } from '@/components/ui/input';
import { EmptyState, PageHeader } from '@/components/ui/misc';
import { ContextMenu } from '@/components/ui/overlay';
import { cn } from '@/lib/cn';
import { EMPTY } from '@/lib/empty';
import { commands, errorMessage, newId, type LogInfo, type LogSearchHit } from '@/lib/ipc';
import { useHosts } from '@/lib/queries';
import { useApp } from '@/stores/app';

import {
  KINDS,
  NO_FILTERS,
  SORTS,
  applyFilters,
  filtering,
  kindOf,
  matchesText,
  sortLogs,
  sources,
  type KindFilter,
  type LogFilters,
  type SortBy,
  type TimeFilter,
} from './filter';

/** The search looks into the output once it has this many characters. */
const MIN_OUTPUT_QUERY = 2;
/** How often the output of logs being recorded is searched again while a search shows (ms). */
const LIVE_SEARCH_REFRESH = 10_000;
/** Matching lines shown under a log. */
const SHOWN_MATCHES = 3;

function formatRange(start: number, end: number | null): string {
  const s = new Date(start);
  const time = (d: Date) => d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
  if (!end) return `${s.toLocaleDateString()} ${time(s)}`;
  const e = new Date(end);
  const days = Math.floor(
    (e.setHours(0, 0, 0, 0) - new Date(start).setHours(0, 0, 0, 0)) / 86_400_000,
  );
  return `${s.toLocaleDateString()} ${time(s)} – ${time(new Date(end))}${days > 0 ? ` (+${String(days)}d)` : ''}`;
}

function useDebounced<T>(value: T, ms: number): T {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setDebounced(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return debounced;
}

const KIND_ICONS: Record<KindFilter, ReactNode> = {
  ssh: <Server className="size-4" />,
  mosh: <Wifi className="size-4" />,
  telnet: <Network className="size-4" />,
  serial: <Usb className="size-4" />,
  local: <SquareTerminal className="size-4" />,
  container: <Container className="size-4" />,
  other: <History className="size-4" />,
};

const TIMES: TimeFilter[] = ['any', 'today', 'week', 'month'];

/** `line` with every occurrence of `query` marked. */
function Highlighted({ line, query }: { line: string; query: string }) {
  const q = query.trim().toLowerCase();
  if (!q) return <>{line}</>;
  const parts: ReactNode[] = [];
  const lower = line.toLowerCase();
  let at = 0;
  for (let i = lower.indexOf(q); i >= 0; i = lower.indexOf(q, i + q.length)) {
    parts.push(line.slice(at, i));
    parts.push(
      <mark key={i} className="bg-warning-soft text-text rounded-[2px]">
        {line.slice(i, i + q.length)}
      </mark>,
    );
    at = i + q.length;
  }
  parts.push(line.slice(at));
  return <>{parts}</>;
}

export function LogsView() {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const hosts = useHosts().data ?? EMPTY;
  const logs = useQuery({ queryKey: ['logs'], queryFn: () => commands.listLogs() }).data ?? EMPTY;
  const openTab = useApp((s) => s.openTab);
  const sortBy = useApp((s) => s.logsSortBy);
  const setSortBy = useApp((s) => s.setLogsSortBy);
  const [filters, setFilters] = useState<LogFilters>(NO_FILTERS);
  const set = (patch: Partial<LogFilters>) => setFilters((f) => ({ ...f, ...patch }));

  const hostOf = (l: LogInfo) => (l.hostId ? hosts.find((h) => h.id === l.hostId) : undefined);
  /** The current name of a saved host, else the label the log was recorded under. */
  const labelOf = (l: LogInfo) => hostOf(l)?.label ?? l.hostLabel;

  // "Today" and the time filters move on with the clock.
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(timer);
  }, []);
  const filtered = useMemo(() => applyFilters(logs, filters, now), [logs, filters, now]);

  // The output of the filtered logs is searched in the core, a moment after typing stops.
  const query = useDebounced(filters.query.trim(), 300);
  const searchOutput = query.length >= MIN_OUTPUT_QUERY;
  const ids = useMemo(() => filtered.map((l) => l.id), [filtered]);
  // Logs being recorded grow without telling: their output is searched again now and then.
  const live = filtered.some((l) => l.recording);
  const output = useQuery({
    queryKey: ['logSearch', query, ids],
    queryFn: () => commands.logsSearch(query, ids),
    enabled: searchOutput && ids.length > 0,
    refetchInterval: live ? LIVE_SEARCH_REFRESH : false,
  });
  const hits = useMemo(
    () => new Map<string, LogSearchHit>((output.data ?? []).map((h) => [h.id, h])),
    [output.data],
  );
  // Searching again in the background (live logs) shows the hits found so far meanwhile.
  const searching =
    filters.query.trim() !== query || (searchOutput && output.isFetching && !output.isRefetching);

  const shown = sortLogs(
    filtered.filter((l) => matchesText(l, filters.query) || (searchOutput && hits.has(l.id))),
    sortBy,
    labelOf,
  );
  const devices = useMemo(() => [...new Set(logs.map((l) => l.deviceName))].sort(), [logs]);
  const sourceOptions = useMemo(
    () => sources(logs, (l) => hosts.find((h) => h.id === l.hostId)?.label ?? l.hostLabel),
    [logs, hosts],
  );

  const open = (l: LogInfo, search?: string) =>
    openTab({ id: newId(), kind: 'log', title: labelOf(l), logId: l.id, search });
  const refresh = () => qc.invalidateQueries({ queryKey: ['logs'] });
  const deleteAll = async () => {
    const count = logs.filter((l) => !l.bookmarked && !l.recording).length;
    const ok = await askConfirm({
      title: t('logs.deleteAllTitle'),
      description: t('logs.deleteAllBody', { count }),
      confirm: t('logs.deleteAll'),
      danger: true,
    });
    if (!ok) return;
    try {
      const deleted = await commands.logDeleteAll();
      toast.success(t('logs.deletedAll', { count: deleted }));
    } catch (e) {
      toast.error(errorMessage(e));
    }
    await refresh();
  };
  const bookmark = async (id: string, bookmarked: boolean) => {
    const comment = bookmarked
      ? await askText({
          title: t('logs.bookmarkTitle'),
          label: t('logs.commentPrompt'),
          confirm: t('common.save'),
          allowEmpty: true,
        })
      : null;
    await commands
      .logBookmark(id, bookmarked, comment)
      .catch((e: unknown) => toast.error(errorMessage(e)));
    await refresh();
  };

  const row = (l: LogInfo) => {
    const host = hostOf(l);
    const hit = searchOutput ? hits.get(l.id) : undefined;
    const kind = kindOf(l);
    return (
      <li key={l.id} className="bg-surface-2 border-border rounded-[var(--radius-control)] border">
        <ContextMenu
          items={[
            { label: t('logs.open'), onSelect: () => open(l) },
            ...[true, false].map((redact) => ({
              label: t(redact ? 'logs.export' : 'logs.exportRaw'),
              icon: <Download />,
              onSelect: () =>
                void commands
                  .logExport(l.id, redact)
                  .then(() => toast.success(t('logs.exported')))
                  .catch((e: unknown) => toast.error(errorMessage(e))),
            })),
            { separator: true },
            {
              label: t('common.delete'),
              icon: <Trash2 />,
              danger: true,
              disabled: l.bookmarked || l.recording,
              onSelect: () => void commands.logDelete(l.id).then(refresh),
            },
          ]}
        >
          {/* Opening the log and its bookmark are buttons side by side (not one in the other). */}
          <div className="hover:bg-text/[0.05] flex items-center rounded-[calc(var(--radius-control)-1px)] transition-colors duration-150">
            <button
              type="button"
              onClick={() => open(l, hit ? query : undefined)}
              className="grid min-w-0 flex-1 grid-cols-[auto_1fr] items-center gap-3 rounded-[calc(var(--radius-control)-1px)] py-2 pl-3 text-left sm:grid-cols-[auto_1.4fr_1fr]"
            >
              <span className="text-subtle flex size-6 items-center justify-center">
                {host ? <OsIcon os={host.os} size="sm" /> : KIND_ICONS[kind]}
              </span>
              <div className="min-w-0">
                <div className="truncate text-[13px] font-medium">{labelOf(l)}</div>
                <div className="text-subtle truncate text-xs">
                  {l.recording ? (
                    <span className="text-accent-text">
                      {t('logs.recording')} · {formatRange(l.startedAt ?? 0, null)}
                    </span>
                  ) : (
                    formatRange(l.startedAt ?? 0, l.endedAt ?? null)
                  )}
                  {l.comment ? ` · ${l.comment}` : null}
                </div>
              </div>
              <div className="text-subtle hidden truncate text-xs sm:block">
                {t(`logs.kind.${kind}`)} · {l.deviceName}
              </div>
            </button>
            <button
              type="button"
              aria-label={l.bookmarked ? t('logs.unbookmark') : t('logs.bookmark')}
              title={l.bookmarked ? t('logs.unbookmark') : t('logs.bookmark')}
              onClick={() => void bookmark(l.id, !l.bookmarked)}
              className={cn(
                'hover:bg-text/[0.07] mr-1.5 ml-1 flex size-7 shrink-0 items-center justify-center rounded-[var(--radius-tab)] pointer-coarse:size-10',
                l.bookmarked ? 'text-accent-text' : 'text-subtle hover:text-text',
              )}
            >
              {l.bookmarked ? (
                <BookmarkCheck className="size-4" />
              ) : (
                <Bookmark className="size-4" />
              )}
            </button>
          </div>
        </ContextMenu>
        {hit ? (
          <ul
            aria-label={t('logs.matchesIn', { name: labelOf(l) })}
            className="grid gap-0.5 px-3 pb-2 sm:pl-[3.25rem]"
          >
            {hit.matches.slice(0, SHOWN_MATCHES).map((m, i) => (
              <li key={i}>
                <button
                  type="button"
                  onClick={() => open(l, query)}
                  className="hover:bg-text/[0.05] text-muted block w-full truncate rounded-[5px] px-2 py-0.5 text-left font-mono text-xs"
                >
                  <Highlighted line={m.line} query={query} />
                </button>
              </li>
            ))}
            {hit.total > SHOWN_MATCHES ? (
              <li className="text-subtle px-2 text-xs">
                {t('logs.moreMatches', { count: hit.total - SHOWN_MATCHES })}
              </li>
            ) : null}
          </ul>
        ) : null}
      </li>
    );
  };

  return (
    <div className="flex h-full min-h-0 flex-col">
      <PageHeader
        title={t('nav.logs')}
        description={t('logs.description')}
        className="px-4 pt-4 sm:px-6 sm:pt-5"
      />
      <div className="grid gap-2 px-4 pt-4 sm:px-6">
        <div className="flex flex-wrap items-center gap-2">
          <SearchInput
            className="basis-full sm:max-w-md sm:flex-1 sm:basis-auto"
            aria-label={t('common.search')}
            placeholder={t('logs.search')}
            value={filters.query}
            onValueChange={(query) => set({ query })}
          />
          <label className="text-subtle flex min-w-0 flex-1 items-center gap-2 text-xs sm:flex-none">
            {t('logs.sortBy')}
            <Select
              aria-label={t('logs.sortBy')}
              className="w-full sm:w-44"
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value as SortBy)}
            >
              {SORTS.map((by) => (
                <option key={by} value={by}>
                  {t(`logs.sort.${by}`)}
                </option>
              ))}
            </Select>
          </label>
          <Button
            variant="ghost"
            className="text-danger sm:ml-auto"
            disabled={!logs.some((l) => !l.bookmarked && !l.recording)}
            onClick={() => void deleteAll()}
          >
            <Trash2 className="size-4" />
            {t('logs.deleteAll')}
          </Button>
        </div>
        <div className="grid grid-cols-2 items-center gap-2 sm:flex sm:flex-wrap">
          <Select
            aria-label={t('logs.filterKind')}
            className="w-full sm:w-40"
            value={filters.kind}
            onChange={(e) => set({ kind: e.target.value as LogFilters['kind'] })}
          >
            <option value="all">{t('logs.allKinds')}</option>
            {KINDS.map((k) => (
              <option key={k} value={k}>
                {t(`logs.kind.${k}`)}
              </option>
            ))}
          </Select>
          <Select
            aria-label={t('logs.filterSource')}
            className="w-full sm:w-52"
            value={filters.source}
            onChange={(e) => set({ source: e.target.value })}
          >
            <option value="all">{t('logs.allSources')}</option>
            {sourceOptions.map((s) => (
              <option key={s.key} value={s.key}>
                {s.label}
              </option>
            ))}
          </Select>
          {devices.length > 1 ? (
            <Select
              aria-label={t('logs.filterDevice')}
              className="w-full sm:w-44"
              value={filters.device}
              onChange={(e) => set({ device: e.target.value })}
            >
              <option value="all">{t('logs.allDevices')}</option>
              {devices.map((d) => (
                <option key={d} value={d}>
                  {d}
                </option>
              ))}
            </Select>
          ) : null}
          <Select
            aria-label={t('logs.filterTime')}
            className="w-full sm:w-40"
            value={filters.time}
            onChange={(e) => set({ time: e.target.value as TimeFilter })}
          >
            {TIMES.map((time) => (
              <option key={time} value={time}>
                {t(`logs.time.${time}`)}
              </option>
            ))}
          </Select>
          <Button
            variant={filters.bookmarkedOnly ? 'accent' : 'secondary'}
            aria-pressed={filters.bookmarkedOnly}
            onClick={() => set({ bookmarkedOnly: !filters.bookmarkedOnly })}
          >
            <Bookmark className="size-4" />
            {t('logs.savedOnly')}
          </Button>
          {filtering(filters) ? (
            <Button
              variant="ghost"
              onClick={() => setFilters({ ...NO_FILTERS, query: filters.query })}
            >
              <X className="size-4" />
              {t('logs.clearFilters')}
            </Button>
          ) : null}
        </div>
        <p className="text-subtle flex items-center gap-2 text-xs" aria-live="polite">
          {t('logs.count', { count: shown.length })}
          {searching ? (
            <>
              <Loader2 className="size-3.5 animate-spin" />
              {t('logs.searchingOutput')}
            </>
          ) : null}
        </p>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-4 pt-3 pb-8 sm:px-6">
        {logs.length === 0 ? (
          <EmptyState
            icon={<History />}
            title={t('logs.empty')}
            description={t('logs.emptyDescription')}
          />
        ) : shown.length === 0 ? (
          <EmptyState
            icon={<Search />}
            title={t('logs.noMatch')}
            description={t('logs.noMatchDescription')}
          />
        ) : (
          <ul aria-label={t('nav.logs')} className="grid gap-1">
            {shown.map(row)}
          </ul>
        )}
      </div>
    </div>
  );
}
