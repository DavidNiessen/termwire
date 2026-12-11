// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * The popup of IntelliJ's navigation at the cursor (or where it was clicked): the declarations or
 * implementations to choose from, or the usages of a symbol as they are found. Typing filters
 * the list (by file, folder or line), ↑/↓ and Page Up/Down move, Enter opens, Escape closes. A
 * usages popup can hand its search over to the explorer's Usages view.
 */
import { FileSymlink } from 'lucide-react';
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';

import { Spinner } from '@/components/ui/controls';
import { cn } from '@/lib/cn';

import { EntryIcon } from '../../files/fileIcons';
import { closeNavPopup, useNavPopup, type NavItem, type NavPopup } from './navigate';

const WIDTH = 640;
const MAX_HEIGHT = 380;
const MARGIN = 8;
const PAGE = 10;

function matches(item: NavItem, query: string): boolean {
  if (!query) return true;
  const q = query.toLowerCase();
  const p = item.preview;
  const text = p ? `${p.before}${p.match}${p.after}` : '';
  return [item.name, item.dir, text].some((s) => s.toLowerCase().includes(q));
}

function Row({
  item,
  id,
  active,
  onPick,
  onHover,
}: {
  item: NavItem;
  id: string;
  active: boolean;
  onPick: () => void;
  onHover: () => void;
}) {
  const p = item.preview;
  return (
    <div
      id={id}
      role="option"
      aria-selected={active}
      tabIndex={-1}
      data-nav-row
      onMouseMove={onHover}
      onMouseDown={(e) => e.preventDefault()}
      onClick={onPick}
      onKeyDown={(e) => {
        if (e.key === 'Enter') onPick();
      }}
      className={cn(
        'flex h-7 cursor-pointer items-center gap-2 rounded-[6px] px-2 text-[12.5px]',
        active ? 'bg-text/[0.08]' : 'hover:bg-text/[0.05]',
      )}
    >
      <EntryIcon name={item.name} kind="file" className="size-3.5 shrink-0" />
      <span className="text-text shrink-0 font-semibold">
        {item.name}
        <span className="text-subtle font-normal">:{item.range.start.line + 1}</span>
      </span>
      <span className="text-muted min-w-0 flex-1 truncate font-mono text-[11.5px]">
        {p ? (
          <>
            {p.before}
            <mark className="bg-accent/25 text-text rounded-[3px]">{p.match}</mark>
            {p.after}
          </>
        ) : null}
      </span>
      {item.dir ? (
        <span className="text-subtle max-w-[35%] shrink truncate text-[11px]">{item.dir}</span>
      ) : null}
    </div>
  );
}

function Popup({ popup }: { popup: NavPopup }) {
  const { t } = useTranslation();
  const listId = useId();
  const box = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const [place, setPlace] = useState<{ left: number; top: number } | null>(null);
  const shown = useMemo(() => popup.items.filter((i) => matches(i, query)), [popup.items, query]);
  const current = Math.min(active, Math.max(0, shown.length - 1));

  const close = (picked: boolean) => {
    closeNavPopup(popup.id);
    if (!picked) popup.cancel();
    popup.ed.focus();
  };
  const pick = (item: NavItem | undefined) => {
    if (!item) return;
    close(true);
    popup.pick(item);
  };

  // Below the point, or above it when there is no room below; inside the window.
  useLayoutEffect(() => {
    const h = box.current?.offsetHeight ?? MAX_HEIGHT;
    const w = Math.min(WIDTH, window.innerWidth - 2 * MARGIN);
    const left = Math.max(MARGIN, Math.min(popup.x, window.innerWidth - w - MARGIN));
    const below = popup.y + 4;
    const top =
      below + h <= window.innerHeight - MARGIN ? below : Math.max(MARGIN, popup.y - h - 24);
    setPlace({ left, top });
  }, [popup.x, popup.y, shown.length]);

  // Once placed: a hidden element (before it is measured) cannot take the focus.
  const placed = place !== null;
  useEffect(() => {
    if (placed) input.current?.focus();
  }, [placed]);

  // Clicks elsewhere close it.
  useEffect(() => {
    const down = (e: PointerEvent) => {
      if (!(e.target instanceof Node) || !box.current?.contains(e.target)) close(false);
    };
    window.addEventListener('pointerdown', down, true);
    return () => window.removeEventListener('pointerdown', down, true);
    // `close` only reads the popup, which this popup keeps.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [popup.id]);

  useEffect(() => {
    list.current
      ?.querySelector<HTMLElement>(`[id="${listId}-${String(current)}"]`)
      ?.scrollIntoView({ block: 'nearest' });
  }, [current, listId]);

  const onKeyDown = (e: React.KeyboardEvent) => {
    const move = (to: number) => {
      e.preventDefault();
      setActive(Math.max(0, Math.min(shown.length - 1, to)));
    };
    if (e.key === 'ArrowDown') move(current + 1);
    else if (e.key === 'ArrowUp') move(current - 1);
    else if (e.key === 'PageDown') move(current + PAGE);
    else if (e.key === 'PageUp') move(current - PAGE);
    else if (e.key === 'Enter') {
      e.preventDefault();
      pick(shown[current]);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      close(false);
    }
  };

  const count = popup.loading
    ? t('navigation.foundSoFar', { count: popup.items.length })
    : t('navigation.found', { count: popup.items.length });
  return (
    // The dialog handles the keys of its list and filter (arrows, Enter, Escape).
    // eslint-disable-next-line jsx-a11y/no-noninteractive-element-interactions
    <div
      ref={box}
      role="dialog"
      aria-label={popup.title}
      data-navigation-popup
      onKeyDown={onKeyDown}
      className="glass-pop animate-pop fixed z-50 flex flex-col overflow-hidden rounded-[10px] border p-1"
      style={{
        left: place?.left ?? popup.x,
        top: place?.top ?? popup.y,
        width: Math.min(WIDTH, window.innerWidth - 2 * MARGIN),
        maxHeight: MAX_HEIGHT,
        visibility: place ? 'visible' : 'hidden',
      }}
    >
      <div className="flex items-center gap-2 px-2 pt-1 pb-1.5">
        <span className="text-text min-w-0 truncate text-[13px] font-semibold">{popup.title}</span>
        <span className="text-subtle shrink-0 text-[11.5px] tabular-nums">
          {count}
          {popup.cut ? ` · ${t('navigation.cut')}` : ''}
        </span>
        {popup.loading ? <Spinner className="size-3.5 shrink-0" /> : null}
        <span className="flex-1" />
        {popup.openInView ? (
          <button
            type="button"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => {
              const open = popup.openInView;
              close(false);
              open?.();
            }}
            className="text-muted hover:bg-text/[0.05] hover:text-text flex h-6 shrink-0 items-center gap-1 rounded-[6px] px-2 text-[11.5px] font-medium [&>svg]:size-3.5"
          >
            <FileSymlink />
            {t('navigation.openInView')}
          </button>
        ) : null}
      </div>
      <input
        ref={input}
        value={query}
        onChange={(e) => {
          setQuery(e.target.value);
          setActive(0);
        }}
        aria-label={t('navigation.filter')}
        placeholder={t('navigation.filter')}
        role="combobox"
        aria-expanded
        aria-controls={listId}
        aria-activedescendant={shown.length > 0 ? `${listId}-${String(current)}` : undefined}
        className="border-border-input bg-surface-2 text-text placeholder:text-subtle focus:border-accent mx-1 mb-1 h-7 rounded-[var(--radius-tab)] border px-2 text-[12.5px] outline-none"
      />
      <div ref={list} id={listId} role="listbox" className="min-h-0 flex-1 overflow-y-auto">
        {shown.map((item, i) => (
          <Row
            key={item.key}
            id={`${listId}-${String(i)}`}
            item={item}
            active={i === current}
            onPick={() => pick(item)}
            onHover={() => setActive(i)}
          />
        ))}
        {shown.length === 0 ? (
          <div className="text-subtle px-2 py-2 text-[12.5px]">
            {popup.loading ? t('navigation.searching') : t('navigation.nothingMatches')}
          </div>
        ) : null}
      </div>
    </div>
  );
}

/** Draws the navigation popup when one is open (mounted once by the shell). */
export function NavigationPopupHost() {
  const popup = useNavPopup((s) => s.popup);
  if (!popup) return null;
  return createPortal(<Popup key={popup.id} popup={popup} />, document.body);
}
