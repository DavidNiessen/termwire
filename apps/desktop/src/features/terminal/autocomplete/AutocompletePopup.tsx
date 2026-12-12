// SPDX-License-Identifier: GPL-3.0-or-later
import {
  Braces,
  CornerDownRight,
  File,
  Flag,
  Folder,
  History,
  ListTree,
  SquareTerminal,
  Variable,
  type LucideIcon,
} from 'lucide-react';
import { useId, useLayoutEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';

import { cn } from '@/lib/cn';
import type { CompletionItem } from '@/lib/ipc';

import type { PopupView } from './controller';
import { highlightRuns, matchIndexes, queryFor } from './match';

function iconFor(item: CompletionItem): LucideIcon {
  switch (item.kind) {
    case 'path':
      return item.label.endsWith('/') ? Folder : File;
    case 'command':
      return SquareTerminal;
    case 'subcommand':
      return ListTree;
    case 'option':
      return Flag;
    case 'snippet':
      return Braces;
    case 'history':
      return History;
    case 'value':
      return item.label.startsWith('$') ? Variable : CornerDownRight;
  }
}

const ICON_COLOR: Record<CompletionItem['kind'], string> = {
  path: 'text-info',
  command: 'text-success',
  subcommand: 'text-accent-text',
  option: 'text-warning',
  snippet: 'text-accent-text',
  history: 'text-subtle',
  value: 'text-info',
};

/**
 * The suggestion list at the terminal cursor. Mouse presses do not take focus from the
 * terminal, so typing continues while it is open.
 */
export function AutocompletePopup({
  view,
  onPick,
  onHover,
}: {
  view: PopupView;
  onPick: (index: number) => void;
  onHover: (index: number) => void;
}) {
  const { t } = useTranslation();
  // Each terminal pane has its own popup, so option ids need a per-instance prefix.
  const base = useId();
  const active = `${base}-${view.selected}`;
  const selected = view.items[view.selected];
  const listRef = useRef<HTMLDivElement>(null);
  // When the pane is short and the rows scroll, the selected one stays in sight.
  useLayoutEffect(() => {
    const list = listRef.current;
    const row = list?.children[view.selected] as HTMLElement | undefined;
    if (!list || !row) return;
    if (row.offsetTop < list.scrollTop) list.scrollTop = row.offsetTop;
    else if (row.offsetTop + row.offsetHeight > list.scrollTop + list.clientHeight)
      list.scrollTop = row.offsetTop + row.offsetHeight - list.clientHeight;
  }, [view.selected, view.items]);
  return (
    <div
      role="listbox"
      aria-label={t('terminal.autocomplete.label')}
      aria-activedescendant={active}
      tabIndex={-1}
      data-testid="autocomplete"
      data-placement={view.above ? 'above' : 'below'}
      className={cn(
        'glass-pop animate-fade-in rounded-menu absolute z-20 flex w-[min(28rem,calc(100%-1rem))] flex-col overflow-hidden border py-1',
        view.above && '-translate-y-full',
      )}
      style={{ left: view.left, top: view.top, maxHeight: view.maxHeight }}
      onMouseDown={(e) => e.preventDefault()}
    >
      <div ref={listRef} className="relative min-h-0 shrink overflow-y-auto">
        {view.items.map((item, i) => {
          const Icon = iconFor(item);
          const runs = highlightRuns(
            item.label,
            matchIndexes(item.label, queryFor(view.word, item.kind)),
          );
          return (
            <div
              key={`${item.kind}:${item.text}`}
              id={`${base}-${i}`}
              role="option"
              aria-selected={i === view.selected}
              tabIndex={-1}
              className={cn(
                'rounded-menu-item mx-1 flex h-[30px] items-center gap-2 px-2 text-[13px]',
                i === view.selected ? 'bg-text/[0.08] text-text' : 'text-muted',
              )}
              onMouseMove={() => onHover(i)}
              onClick={() => onPick(i)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') onPick(i);
              }}
            >
              <Icon className={cn('size-3.5 shrink-0', ICON_COLOR[item.kind])} aria-hidden />
              <span className="text-text min-w-0 shrink truncate font-mono">
                {runs.map((r, j) =>
                  r.hit ? (
                    <mark key={j} className="text-accent-text bg-transparent font-bold">
                      {r.text}
                    </mark>
                  ) : (
                    <span key={j}>{r.text}</span>
                  ),
                )}
              </span>
              {item.description ? (
                <span className="text-subtle min-w-0 flex-1 truncate text-right text-[12px]">
                  {item.description}
                </span>
              ) : (
                <span className="flex-1" />
              )}
              {/* Outlined, not filled: on the selected row a fill would be a third layer under
                  its text (the popover, the selection, the badge). */}
              <span className="text-muted border-border-strong shrink-0 rounded-[5px] border px-1.5 text-[11px]">
                {t(`terminal.autocomplete.kind.${item.kind}`)}
              </span>
            </div>
          );
        })}
      </div>
      {selected && (selected.description || selected.text !== selected.label) ? (
        <div className="border-border mt-1 shrink-0 border-t px-2.5 pt-1.5 pb-0.5">
          {selected.text !== selected.label ? (
            <div className="text-muted truncate font-mono text-[11px]">{selected.text}</div>
          ) : null}
          {selected.description ? (
            <div className="text-muted line-clamp-2 text-[12px]">{selected.description}</div>
          ) : null}
        </div>
      ) : null}
      <div className="text-subtle border-border mt-1 shrink-0 border-t px-2.5 pt-1 text-[11px] leading-snug">
        {t('terminal.autocomplete.hint')}
      </div>
    </div>
  );
}

/** The rest of the suggested command, drawn dimmed after the cursor. */
export function GhostText({
  text,
  left,
  top,
  height,
  fontFamily,
  fontSize,
  color,
  dimmed = false,
}: {
  text: string;
  left: number;
  top: number;
  height: number;
  fontFamily: string;
  fontSize: number;
  /** Its colour, readable on the terminal (see `mutedText`). */
  color: string;
  /** `color` is the terminal's text colour, to be drawn see-through (dimmer than it). */
  dimmed?: boolean;
}) {
  return (
    <div
      aria-hidden
      data-testid="ghost-text"
      className="pointer-events-none absolute z-10 overflow-hidden whitespace-pre"
      style={{
        left,
        top,
        height,
        lineHeight: `${height}px`,
        fontFamily,
        fontSize,
        color,
        opacity: dimmed ? 0.45 : undefined,
        maxWidth: `calc(100% - ${left}px)`,
      }}
    >
      {text}
    </div>
  );
}
