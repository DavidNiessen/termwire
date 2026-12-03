// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * The command history at the prompt, as in Warp: ↑ at an empty prompt (or Ctrl+R) opens the
 * commands run before, the most recent nearest the prompt. Typing filters them, ↑/↓ choose,
 * Enter or Tab puts the chosen one on the prompt (a second Enter runs it), Mod+Enter runs it
 * at once, Shift+Delete removes it from the history and Esc leaves the prompt as it was.
 */
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { Terminal } from '@xterm/xterm';
import { Search, SquareTerminal, X } from 'lucide-react';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { cn } from '@/lib/cn';
import { commands } from '@/lib/ipc';
import { formatShortcut, usePlatform } from '@/lib/platform';

import { highlightRuns, matchIndexes } from './autocomplete/match';
import { placePopup, type Placement } from './autocomplete/placement';
import {
  ago,
  mergeHistory,
  rankHistory,
  shortDir,
  type HistoryEntry,
  type SessionCommand,
} from './historyRank';

/** Rows shown before the list scrolls. */
const ROWS = 10;
/** Row height in px (`h-[30px]`). */
const ROW_PX = 30;
/** The header with the filter, the list's padding and the hint line. */
const CHROME_PX = 36 + 8 + 25;
/** Widest the popup gets (`36rem`). */
const WIDTH_PX = 576;
/** Entries listed at most. */
const MAX_LISTED = 500;

/**
 * Commands removed from the list (per host) and when: also those of the session, which stay
 * hidden until they run again.
 */
const removedByHost = new Map<string, Map<string, number>>();
const removedFor = (hostId: string | null): Map<string, number> => {
  const key = hostId ?? '';
  let map = removedByHost.get(key);
  if (!map) {
    map = new Map();
    removedByHost.set(key, map);
  }
  return map;
};

/**
 * Where the popup opens for a prompt whose line starts at `cursor` (relative to the pane):
 * above it when the prompt is low in the pane (the input pinned to the bottom), else below,
 * like the suggestion list.
 */
export function historyPlacement(
  cursor: { left: number; top: number; bottom: number },
  pane: { width: number; height: number },
): Placement {
  return placePopup({ cursor, pane, height: ROWS * ROW_PX + CHROME_PX, width: WIDTH_PX });
}

/**
 * Where the popup opens for the prompt of `term` in the pane `root`: at the start of the
 * command line (`input`, OSC 133;B), else at the cursor.
 */
export function placeHistory(
  term: Terminal,
  root: HTMLElement | null,
  input: { line: number; col: number } | null,
): Placement {
  const screen = term.element?.querySelector<HTMLElement>('.xterm-screen');
  if (!screen || !root) return { left: 8, top: 8, above: false, maxHeight: 400 };
  const sr = screen.getBoundingClientRect();
  const rr = root.getBoundingClientRect();
  const cw = sr.width / term.cols;
  const ch = sr.height / term.rows;
  const buf = term.buffer.active;
  const onScreen = input && input.line >= buf.baseY && input.line - buf.baseY < term.rows;
  const col = onScreen ? input.col : buf.cursorX;
  const row = onScreen ? input.line - buf.baseY : buf.cursorY;
  const top = sr.top - rr.top + row * ch;
  return historyPlacement(
    { left: sr.left - rr.left + col * cw, top, bottom: top + ch },
    { width: rr.width, height: rr.height },
  );
}

export function HistoryPopup({
  hostId,
  session,
  cwd,
  initialQuery,
  placement,
  onInsert,
  onRun,
  onClose,
}: {
  hostId: string | null;
  /** The session's finished commands, oldest first. */
  session: SessionCommand[];
  /** The prompt's directory: commands that ran elsewhere name theirs. */
  cwd: string | null;
  initialQuery: string;
  placement: Placement;
  onInsert: (command: string) => void;
  onRun: (command: string) => void;
  onClose: () => void;
}) {
  const { t, i18n } = useTranslation();
  const platform = usePlatform();
  const base = useId();
  const queryClient = useQueryClient();
  const [query, setQuery] = useState(initialQuery);
  const [selected, setSelected] = useState(0);
  const [removed, setRemoved] = useState(() => new Map(removedFor(hostId)));
  const listRef = useRef<HTMLDivElement>(null);
  const { data: stored = [], isLoading } = useQuery({
    queryKey: ['history', hostId, 'popup'],
    queryFn: () => commands.historyList(hostId, 2000),
    staleTime: 10_000,
  });
  const all = useMemo(() => mergeHistory(session, stored, removed), [session, stored, removed]);
  const results = useMemo(() => rankHistory(all, query).slice(0, MAX_LISTED), [all, query]);
  const index = Math.min(selected, Math.max(0, results.length - 1));
  const current = results[index];
  const { above } = placement;
  // The most recent next to the prompt: at the bottom when the list is above it.
  const shown = useMemo(
    () => results.map((entry, i) => ({ entry, i })).sort((a, b) => (above ? b.i - a.i : a.i - b.i)),
    [results, above],
  );
  const [now] = useState(Date.now);
  const relative = useMemo(
    () => new Intl.RelativeTimeFormat(i18n.language, { numeric: 'auto', style: 'narrow' }),
    [i18n.language],
  );

  useEffect(() => {
    listRef.current
      ?.querySelector<HTMLElement>(`[data-index="${String(index)}"]`)
      ?.scrollIntoView({ block: 'nearest' });
  }, [index, results]);

  /** Moves the selection towards older commands (`1`) or newer ones (`-1`). */
  const step = (by: number) => {
    if (by === -1 && index === 0) {
      // Back past the most recent: the prompt as it was, as the shell's ↓ does.
      onClose();
      return;
    }
    setSelected(Math.max(0, Math.min(results.length - 1, index + by)));
  };

  const remove = (entry: HistoryEntry) => {
    removedFor(hostId).set(entry.command, Date.now());
    setRemoved(new Map(removedFor(hostId)));
    // The session's commands are in the stored history as well (or soon will be).
    void commands
      .historyRemove(hostId, entry.command)
      .then(() => queryClient.invalidateQueries({ queryKey: ['history', hostId] }))
      .catch(() => undefined);
  };

  const hint = (e: HistoryEntry): string[] => {
    const parts: string[] = [];
    if (e.cwd && cwd && e.cwd !== cwd) parts.push(shortDir(e.cwd));
    if (e.at) {
      const { value, unit } = ago(e.at, now);
      parts.push(relative.format(unit === 'second' ? 0 : -value, unit));
    }
    return parts;
  };

  return (
    // The mouse handler only keeps the focus in the filter; the keyboard works there.
    // eslint-disable-next-line jsx-a11y/no-noninteractive-element-interactions
    <div
      role="dialog"
      aria-label={t('terminal.history.title')}
      data-testid="history-popup"
      data-placement={above ? 'above' : 'below'}
      className={cn(
        'glass-pop animate-fade-in absolute z-30 flex w-[min(36rem,calc(100%-1rem))] flex-col overflow-hidden rounded-xl border',
        above && '-translate-y-full',
      )}
      style={{ left: placement.left, top: placement.top, maxHeight: placement.maxHeight }}
      onMouseDown={(e) => {
        // Clicks keep the focus in the filter (it closes the popup when it loses it).
        if (e.target !== e.currentTarget.querySelector('input')) e.preventDefault();
      }}
    >
      <div className="border-border flex h-9 shrink-0 items-center gap-2 border-b px-2.5">
        <span className="text-subtle shrink-0 text-[11px] font-bold tracking-wider uppercase">
          {t('terminal.history.title')}
        </span>
        <Search className="text-subtle ml-1 size-3.5 shrink-0" aria-hidden />
        <input
          autoFocus
          role="combobox"
          aria-expanded
          aria-controls={`${base}-list`}
          aria-activedescendant={current ? `${base}-${String(index)}` : undefined}
          aria-label={t('terminal.history.filter')}
          placeholder={t('terminal.history.filter')}
          value={query}
          spellCheck={false}
          autoCapitalize="off"
          autoCorrect="off"
          onChange={(e) => {
            setQuery(e.target.value);
            setSelected(0);
          }}
          onKeyDown={(e) => {
            const mod = e.metaKey || e.ctrlKey;
            const key = e.key.toLowerCase();
            const older = above ? 'ArrowUp' : 'ArrowDown';
            const newer = above ? 'ArrowDown' : 'ArrowUp';
            let handled = true;
            if ((e.key === older && !mod) || (e.ctrlKey && key === 'r')) step(1);
            else if ((e.key === newer && !mod) || (e.ctrlKey && key === 's')) step(-1);
            else if (e.key === 'PageUp') step(above ? ROWS : -ROWS);
            else if (e.key === 'PageDown') step(above ? -ROWS : ROWS);
            else if ((e.key === 'Enter' || e.key === 'Tab') && current) {
              if (e.key === 'Enter' && (mod || e.shiftKey)) onRun(current.command);
              else onInsert(current.command);
            } else if (e.key === 'Delete' && e.shiftKey && current) remove(current);
            else if (e.key === 'Escape' || (e.ctrlKey && key === 'g')) onClose();
            else if (e.key === 'Tab' || e.key === 'Enter') onClose();
            else handled = false;
            if (handled) {
              e.preventDefault();
              e.stopPropagation();
            }
          }}
          onBlur={onClose}
          className="text-text placeholder:text-subtle h-full min-w-0 flex-1 bg-transparent font-mono text-[13px] outline-none"
        />
        <span className="text-subtle shrink-0 text-[11px]">
          {isLoading ? '…' : t('terminal.history.count', { count: results.length })}
        </span>
      </div>
      <div
        ref={listRef}
        id={`${base}-list`}
        role="listbox"
        aria-label={t('terminal.history.title')}
        className="min-h-0 flex-1 overflow-y-auto py-1"
      >
        {results.length === 0 ? (
          <div className="text-subtle px-3 py-3 text-center text-[13px]">
            {query.trim() ? t('terminal.history.noMatch') : t('terminal.noHistory')}
          </div>
        ) : (
          shown.map(({ entry, i }) => {
            const failed = entry.exit !== null && entry.exit !== 0;
            const parts = hint(entry);
            return (
              <div
                key={entry.command}
                id={`${base}-${String(i)}`}
                data-index={i}
                role="option"
                tabIndex={-1}
                aria-selected={i === index}
                title={entry.command}
                onMouseMove={() => setSelected(i)}
                onClick={() => onInsert(entry.command)}
                onKeyDown={() => undefined}
                className={cn(
                  'flex h-[30px] shrink-0 cursor-pointer items-center gap-2 px-2.5 text-[13px]',
                  i === index ? 'bg-accent-soft text-text' : 'text-muted',
                )}
              >
                <SquareTerminal
                  className={cn(
                    'size-3.5 shrink-0',
                    entry.session ? 'text-accent-text' : 'text-subtle',
                  )}
                  aria-hidden
                />
                <span className="min-w-0 flex-1 truncate font-mono">
                  {highlightRuns(entry.command, matchIndexes(entry.command, query.trim())).map(
                    (run, j) =>
                      run.hit ? (
                        <mark key={j} className="text-accent-text bg-transparent font-bold">
                          {run.text}
                        </mark>
                      ) : (
                        <span key={j}>{run.text}</span>
                      ),
                  )}
                </span>
                {failed ? (
                  <span
                    className="text-danger flex shrink-0 items-center gap-0.5 text-[11px]"
                    title={t('terminal.history.failed', { code: entry.exit })}
                  >
                    <X className="size-3" aria-hidden />
                    {entry.exit}
                  </span>
                ) : null}
                {parts.length ? (
                  <span className="text-subtle max-w-[40%] shrink-0 truncate text-[11px]">
                    {parts.join(' · ')}
                  </span>
                ) : null}
              </div>
            );
          })
        )}
      </div>
      <div className="text-subtle border-border shrink-0 truncate border-t px-2.5 py-1 text-[11px]">
        {t('terminal.history.hint', { run: formatShortcut(platform, 'Mod+↵') })}
      </div>
    </div>
  );
}
