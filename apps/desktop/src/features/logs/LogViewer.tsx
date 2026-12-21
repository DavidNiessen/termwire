// SPDX-License-Identifier: GPL-3.0-or-later
/** Read-only view of a recorded (decrypted on demand) session log. */
import { useQuery } from '@tanstack/react-query';
import { FitAddon } from '@xterm/addon-fit';
import { SearchAddon } from '@xterm/addon-search';
import { Terminal } from '@xterm/xterm';
import { RefreshCw, Search } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { Channel } from '@tauri-apps/api/core';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  commands,
  errorMessage,
  type LogContent,
  type LogEventDto,
  type LogReadEvent,
} from '@/lib/ipc';
import { useScheme } from '@/features/appearance/resolve';
import type { LogTab } from '@/stores/app';

import { linkHandler } from '../terminal/links';
import { findTheme } from '../terminal/themes';

/**
 * Applies one recorded event: output is written, and a resize changes the terminal's size as
 * it changed in the session. Output after a resize is laid out for the new size (ConPTY
 * paints the whole screen again at absolute positions), so it must not be written at the
 * size the recording started with.
 */
export function applyEvent(term: Pick<Terminal, 'write' | 'resize'>, e: LogEventDto): void {
  if (e.kind === 'o') term.write(e.data);
  else if (e.kind === 'r') {
    const size = parseSize(e.data);
    if (size) term.resize(size.cols, size.rows);
  }
}

/** `COLSxROWS` of a resize event. */
export function parseSize(data: string): { cols: number; rows: number } | null {
  const m = /^(\d{1,4})x(\d{1,4})$/.exec(data.trim());
  const cols = Number(m?.[1]);
  const rows = Number(m?.[2]);
  return cols > 0 && rows > 0 ? { cols, rows } : null;
}

/** A decrypted log: its summary and its events. */
export type LoadedLog = LogContent & { events: LogEventDto[] };

/**
 * Collects what `log_read` sends: the events come in chunks (one message of a whole long log
 * would hold up the IPC while it is encoded and parsed), then the summary.
 */
export function logCollector(done: (log: LoadedLog) => void): (m: LogReadEvent) => void {
  const events: LogEventDto[] = [];
  return (m) => {
    if (m.type === 'events') {
      // Not `push(...m.events)`: a chunk can hold more items than a call takes arguments.
      for (const e of m.events) events.push(e);
    } else {
      done({ ...m.content, events });
    }
  };
}

/** Reads (decrypts) a log. */
export function readLog(id: string): Promise<LoadedLog> {
  return new Promise((resolve, reject) => {
    const channel = new Channel<LogReadEvent>();
    channel.onmessage = logCollector(resolve);
    commands.logRead(id, channel).catch(reject);
  });
}

export function LogViewer({ tab }: { tab: LogTab }) {
  const { t } = useTranslation();
  const ref = useRef<HTMLDivElement>(null);
  const termRef = useRef<Terminal | null>(null);
  const searchRef = useRef<SearchAddon | null>(null);
  const scheme = useScheme();
  const schemeRef = useRef(scheme);
  const [query, setQuery] = useState(tab.search ?? '');
  // A match the tab was opened at: found once the log is on screen.
  const pendingSearch = useRef(tab.search ?? '');
  const log = useQuery({
    queryKey: ['log', tab.logId],
    queryFn: () => readLog(tab.logId),
  });

  // One terminal for the life of the tab: replacing it (e.g. when the colour scheme changes)
  // would leave it empty, as the recording is only written when it loads.
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const term = new Terminal({
      disableStdin: true,
      theme: findTheme(null, schemeRef.current).colors,
      fontFamily: "'JetBrains Mono', monospace",
      fontSize: 13,
      scrollback: 100_000,
      convertEol: false,
      // OSC 8 links in the recording open like the terminal's, never through window.open.
      linkHandler,
    });
    const fit = new FitAddon();
    const search = new SearchAddon();
    term.loadAddon(fit);
    term.loadAddon(search);
    term.open(el);
    fit.fit();
    termRef.current = term;
    searchRef.current = search;
    const ro = new ResizeObserver(() => fit.fit());
    ro.observe(el);
    return () => {
      ro.disconnect();
      term.dispose();
      termRef.current = null;
      searchRef.current = null;
    };
  }, []);

  useEffect(() => {
    schemeRef.current = scheme;
    const term = termRef.current;
    if (term) term.options.theme = findTheme(null, scheme).colors;
  }, [scheme]);

  useEffect(() => {
    const term = termRef.current;
    const data = log.data;
    if (!term || !data) return;
    term.reset();
    if (data.cols && data.rows) term.resize(data.cols, data.rows);
    for (const e of data.events) applyEvent(term, e);
    const find = pendingSearch.current;
    if (find) {
      pendingSearch.current = '';
      term.write('', () => searchRef.current?.findNext(find));
    }
  }, [log.data]);

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="border-border flex h-10 shrink-0 items-center gap-2 border-b px-3 pointer-coarse:h-12">
        <span className="text-subtle text-xs">
          {log.data ? t('logs.duration', { seconds: Math.round(log.data.duration ?? 0) }) : null}
        </span>
        <div className="relative ml-auto">
          <Search className="text-subtle absolute top-1/2 left-2 size-3.5 -translate-y-1/2" />
          <Input
            aria-label={t('logs.searchIn')}
            placeholder={t('logs.searchIn')}
            className="h-8 w-56 pl-7"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') searchRef.current?.findNext(query);
            }}
          />
        </div>
      </div>
      {log.isError ? (
        <p className="text-danger p-4 text-[13px]">{errorMessage(log.error)}</p>
      ) : null}
      {log.data?.recording ? (
        <div className="border-border text-subtle flex items-center gap-2 border-b px-3 py-1.5 text-xs">
          <span className="min-w-0 flex-1">{t('logs.recordingNote')}</span>
          <Button
            size="sm"
            variant="ghost"
            onClick={() => void log.refetch()}
            disabled={log.isFetching}
          >
            <RefreshCw className="size-4" />
            {t('logs.refresh')}
          </Button>
        </div>
      ) : log.data && !log.data.complete ? (
        <p className="border-border text-subtle border-b px-3 py-1.5 text-xs">
          {t('logs.incompleteNote')}
        </p>
      ) : null}
      <div
        ref={ref}
        className="terminal-host min-h-0 flex-1"
        style={{ background: findTheme(null, scheme).colors.background }}
      />
    </div>
  );
}
