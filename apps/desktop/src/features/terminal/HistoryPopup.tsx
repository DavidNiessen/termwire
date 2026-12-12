// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * The command history at the prompt: ↑ at an empty prompt (or Ctrl+R) opens the commands run
 * before, the most recent nearest the prompt. Typing filters them, ↑/↓ choose, Shift+Delete
 * removes the chosen one from the history and Esc leaves the prompt as it was.
 *
 * Opened with ↑ (`onPreview`), the chosen command is on the prompt all along, as the shell's ↑
 * puts it there: Enter runs it and Tab keeps it. Opened with Ctrl+R, the prompt changes once
 * one is chosen: Enter or Tab puts it there (a second Enter runs it), Mod+Enter runs it at once.
 *
 * The popup stays small (`ROWS` rows, at most `MAX_SHARE` of the pane): all of the history is
 * in it, the list scrolls, older commands load as it gets near them, and only the rows in view
 * are drawn.
 */
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import type { Terminal } from '@xterm/xterm';
import { Search, SquareTerminal, X } from 'lucide-react';
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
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
  type StoredCommand,
} from './historyRank';

/** Rows shown at most before the list scrolls. */
const ROWS = 8;
/** At most this share of the pane's height. */
const MAX_SHARE = 0.4;
/** Row height in px (`h-[30px]`). */
const ROW_PX = 30;
/** The list's padding above and below its rows (`py-1`). */
const PAD_PX = 4;
/** The header with the filter, the list's padding and the hint line. */
const CHROME_PX = 36 + 2 * PAD_PX + 25;
/** Never smaller than this (three rows), where there is the room. */
const MIN_PX = 3 * ROW_PX + CHROME_PX;
/** Widest the popup gets (`36rem`). */
const WIDTH_PX = 576;
/** Rows drawn beyond those in view, so a scroll shows no empty rows first. */
const OVERSCAN = 6;
/** Stored commands loaded at first (all of them once the list gets near its oldest). */
const PAGE = 2000;
/** The most the history is asked for (all of it: the core keeps fewer). */
const ALL = 100_000;

/** No stored commands (yet): the same list each time, as the list is worked out from it. */
const NONE: StoredCommand[] = [];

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
  const height = historyHeight(pane.height);
  const placement = placePopup({ cursor, pane, height, width: WIDTH_PX });
  return { ...placement, maxHeight: Math.min(placement.maxHeight, height) };
}

/** The popup's tallest in a pane `pane` px high: `ROWS` rows, at most `MAX_SHARE` of it. */
export function historyHeight(pane: number): number {
  return Math.min(ROWS * ROW_PX + CHROME_PX, Math.max(MIN_PX, Math.floor(pane * MAX_SHARE)));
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
  onPreview,
  onInsert,
  onRun,
  onCancel,
  onClose,
}: {
  hostId: string | null;
  /** The session's finished commands, oldest first. */
  session: SessionCommand[];
  /** The prompt's directory: commands that ran elsewhere name theirs. */
  cwd: string | null;
  initialQuery: string;
  placement: Placement;
  /**
   * Shows the chosen command on the prompt while the list is open (`null`: none is chosen, the
   * prompt as it was). Given, Enter runs the chosen command (without, it puts it on the prompt).
   */
  onPreview?: (command: string | null) => void;
  /** Puts the command on the prompt and closes the list. */
  onInsert: (command: string) => void;
  /** Runs the command and closes the list. */
  onRun: (command: string) => void;
  /** Closes the list with the prompt as it was when the list opened (Esc). */
  onCancel: () => void;
  /** Closes the list with the prompt as it is now (the list lost the focus). */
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
  /** Where the pointer last moved over the list. */
  const pointerRef = useRef<{ x: number; y: number } | null>(null);
  /**
   * All of the stored history once the list gets near the oldest command loaded, or a filter
   * is typed (the most used `PAGE` commands before, which open the popup quickly).
   */
  const [everything, setEverything] = useState(false);
  const wanted = everything || query.trim() ? ALL : PAGE;
  const { data: stored = NONE, isLoading } = useQuery({
    queryKey: ['history', hostId, 'popup', wanted],
    queryFn: () => commands.historyList(hostId, wanted),
    staleTime: 10_000,
    placeholderData: keepPreviousData,
  });
  const all = useMemo(() => mergeHistory(session, stored, removed), [session, stored, removed]);
  const results = useMemo(() => rankHistory(all, query), [all, query]);
  const index = Math.min(selected, Math.max(0, results.length - 1));
  const current = results[index];
  const shown = current?.command ?? null;

  // The chosen command on the prompt (opened with ↑), as the choice or the filter changes it.
  useEffect(() => {
    onPreview?.(shown);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only a new choice is shown
  }, [shown]);
  const { above } = placement;
  const total = results.length;
  /** The row of entry `i` (and the entry of row `p`): the most recent next to the prompt. */
  const rowOf = (i: number) => (above ? total - 1 - i : i);
  /** The part of the list in view (its scroll offset and height), for the rows to draw. */
  const [view, setView] = useState({ top: 0, height: ROWS * ROW_PX });
  /** The chosen command as last shown, and how far below the list's top its row was. */
  const shownRef = useRef<{
    results: HistoryEntry[];
    query: string;
    command: string;
    offset: number;
  } | null>(null);
  const [now] = useState(Date.now);
  const relative = useMemo(
    () => new Intl.RelativeTimeFormat(i18n.language, { numeric: 'auto', style: 'narrow' }),
    [i18n.language],
  );

  // The chosen row stays in view, scrolled to as little as needed (as `scrollIntoView` with
  // `block: 'nearest'` does, also for a row that is not drawn yet).
  useLayoutEffect(() => {
    const list = listRef.current;
    if (!list || total === 0) return;
    const was = shownRef.current;
    let i = index;
    // More of the history came (the filter as it was): the chosen command stays chosen, its
    // row where it was in view.
    if (was && was.results !== results && was.query === query) {
      const found = results.findIndex((e) => e.command === was.command);
      if (found >= 0) {
        i = found;
        if (found !== index) setSelected(found);
        list.scrollTop = PAD_PX + rowOf(found) * ROW_PX - was.offset;
      }
    }
    const p = rowOf(i);
    // With the list's padding at its first and last row.
    const top = p === 0 ? 0 : PAD_PX + p * ROW_PX;
    const bottom = PAD_PX + (p + 1) * ROW_PX + (p === total - 1 ? PAD_PX : 0);
    if (top < list.scrollTop) list.scrollTop = top;
    else if (bottom > list.scrollTop + list.clientHeight) {
      list.scrollTop = bottom - list.clientHeight;
    }
    shownRef.current = {
      results,
      query,
      command: results[i]?.command ?? '',
      offset: PAD_PX + p * ROW_PX - list.scrollTop,
    };
    setView({ top: list.scrollTop, height: list.clientHeight });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `rowOf` follows `total` and `above`
  }, [index, results, query, total, above]);

  /** The rows drawn: those in view and a few around them. */
  const first = Math.max(0, Math.floor((view.top - PAD_PX) / ROW_PX) - OVERSCAN);
  const last = Math.min(total, Math.ceil((view.top + view.height) / ROW_PX) + OVERSCAN);
  /** Row `p` is near the oldest command loaded: all of the history (there may be more). */
  const reach = (p: number) => {
    if (everything || stored.length < PAGE) return;
    if ((above ? p : total - 1 - p) < 2 * ROWS) setEverything(true);
  };

  /** Moves the selection towards older commands (`1`) or newer ones (`-1`). */
  const step = (by: number) => {
    if (by === -1 && index === 0) {
      // Back past the most recent: the prompt as it was, as the shell's ↓ does.
      onCancel();
      return;
    }
    const next = Math.max(0, Math.min(total - 1, index + by));
    setSelected(next);
    reach(rowOf(next));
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
        'glass-pop animate-fade-in rounded-menu absolute z-30 flex w-[min(36rem,calc(100%-1rem))] flex-col overflow-hidden border',
        above && '-translate-y-full',
      )}
      style={{ left: placement.left, top: placement.top, maxHeight: placement.maxHeight }}
      onMouseDown={(e) => {
        // Clicks keep the focus in the filter (it closes the popup when it loses it).
        if (e.target !== e.currentTarget.querySelector('input')) e.preventDefault();
      }}
    >
      <div className="border-border flex h-9 shrink-0 items-center gap-2 border-b px-2.5">
        <span className="text-subtle shrink-0 text-[12px] font-medium">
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
            /** Rows in view, for Page Up and Down. */
            const page = Math.max(1, Math.floor(view.height / ROW_PX) - 1);
            const key = e.key.toLowerCase();
            const older = above ? 'ArrowUp' : 'ArrowDown';
            const newer = above ? 'ArrowDown' : 'ArrowUp';
            let handled = true;
            if ((e.key === older && !mod) || (e.ctrlKey && key === 'r')) step(1);
            else if ((e.key === newer && !mod) || (e.ctrlKey && key === 's')) step(-1);
            else if (e.key === 'PageUp') step(above ? page : -page);
            else if (e.key === 'PageDown') step(above ? -page : page);
            else if ((e.key === 'Enter' || e.key === 'Tab') && current) {
              // Opened with ↑ the command is on the prompt already: Enter runs it.
              if (e.key === 'Enter' && (mod || e.shiftKey || onPreview)) onRun(current.command);
              else onInsert(current.command);
            } else if (e.key === 'Delete' && e.shiftKey && current) remove(current);
            else if (e.key === 'Escape' || (e.ctrlKey && key === 'g')) onCancel();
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
          {isLoading ? '…' : t('terminal.history.count', { count: total })}
        </span>
      </div>
      <div
        ref={listRef}
        id={`${base}-list`}
        role="listbox"
        aria-label={t('terminal.history.title')}
        className="min-h-0 flex-1 overflow-y-auto py-1 [overflow-anchor:none]"
        onScroll={(e) => {
          const list = e.currentTarget;
          setView({ top: list.scrollTop, height: list.clientHeight });
          reach(Math.floor((above ? list.scrollTop : list.scrollTop + list.clientHeight) / ROW_PX));
          const shown = shownRef.current;
          if (shown) shown.offset = PAD_PX + rowOf(index) * ROW_PX - list.scrollTop;
        }}
      >
        {total === 0 ? (
          <div className="text-subtle px-3 py-3 text-center text-[13px]">
            {query.trim() ? t('terminal.history.noMatch') : t('terminal.noHistory')}
          </div>
        ) : (
          <>
            {/* Only the rows in view are drawn; the space of the others is kept. */}
            <div aria-hidden style={{ height: first * ROW_PX }} />
            {Array.from({ length: last - first }, (_, k) => {
              const i = rowOf(first + k);
              const entry = results[i];
              if (!entry) return null;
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
                  aria-setsize={total}
                  aria-posinset={i + 1}
                  title={entry.command}
                  onMouseMove={(e) => {
                    // Only a pointer that moved: the list scrolling under it (to the row
                    // chosen with the keys) does not choose another.
                    const at = pointerRef.current;
                    pointerRef.current = { x: e.clientX, y: e.clientY };
                    if (at?.x !== e.clientX || at.y !== e.clientY) setSelected(i);
                  }}
                  onClick={() => onInsert(entry.command)}
                  onKeyDown={() => undefined}
                  className={cn(
                    'rounded-menu-item mx-1 flex h-[30px] shrink-0 cursor-pointer items-center gap-2 px-2 text-[13px]',
                    i === index ? 'bg-text/[0.08] text-text' : 'text-muted',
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
            })}
            <div aria-hidden style={{ height: (total - last) * ROW_PX }} />
          </>
        )}
      </div>
      <div className="text-subtle border-border shrink-0 border-t px-2.5 py-1 text-[11px] leading-snug">
        {onPreview
          ? t('terminal.history.hintBrowse')
          : t('terminal.history.hint', { run: formatShortcut(platform, 'Mod+↵') })}
      </div>
    </div>
  );
}
