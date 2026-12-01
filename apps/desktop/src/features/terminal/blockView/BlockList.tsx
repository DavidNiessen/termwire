// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * The finished commands of a terminal in block rendering: one card per command, with its
 * prompt and command line as a header that stays on top while scrolling through its output.
 */
import { ChevronRight, Copy, MoreVertical, Pin } from 'lucide-react';
import {
  createContext,
  memo,
  useContext,
  useEffect,
  useMemo,
  useState,
  type CSSProperties,
  type ReactNode,
} from 'react';
import { useTranslation } from 'react-i18next';

import { cn } from '@/lib/cn';

import { badgeText, formatDuration } from '../blocks';
import { findMatches } from '../hints';
import type { Card } from './controller';
import { resolveColour, type ColourScheme, type RunStyle, type StyledLine } from './snapshot';

/** Outputs longer than this show their start and end, with the middle behind a button. */
export const COLLAPSE_LINES = 2000;
const SHOWN_EDGE = 500;

export interface BlockFont {
  family: string;
  size: number;
  /** Pixels per line, as in the terminal. */
  lineHeight: number;
}

/** A search match in a card: line of its output (`-1`: the header) and columns. */
export interface CardMatch {
  key: number;
  line: number;
  start: number;
  end: number;
}

/** The theme's colours, which the cards' colours are resolved against when drawn. */
const SchemeContext = createContext<ColourScheme>({
  palette: [],
  foreground: 'inherit',
  background: 'transparent',
});

function runStyle(s: RunStyle, scheme: ColourScheme): CSSProperties | undefined {
  const css: CSSProperties = {};
  if (s.fg !== undefined) css.color = resolveColour(s.fg, scheme);
  if (s.bg !== undefined) css.backgroundColor = resolveColour(s.bg, scheme);
  if (s.bold) css.fontWeight = 700;
  if (s.italic) css.fontStyle = 'italic';
  if (s.dim) css.opacity = 0.55;
  const deco = [s.underline && 'underline', s.strike && 'line-through', s.overline && 'overline']
    .filter(Boolean)
    .join(' ');
  if (deco) css.textDecorationLine = deco;
  if (s.hidden) css.color = 'transparent';
  return Object.keys(css).length > 0 ? css : undefined;
}

interface Range {
  start: number;
  end: number;
  /** A link to open (`data-url`), or a search match (`current`: the one selected). */
  url?: string;
  match?: 'hit' | 'current';
}

/** One logical line: its runs, cut where links and search matches start and end. */
const Line = memo(function Line({ line, ranges }: { line: StyledLine; ranges: Range[] }) {
  const scheme = useContext(SchemeContext);
  const parts: ReactNode[] = [];
  let x = 0;
  let k = 0;
  for (const run of line.runs) {
    const end = x + run.text.length;
    const style = runStyle(run.style, scheme);
    // Cut points inside this run.
    const cuts = new Set<number>([x, end]);
    for (const r of ranges) {
      if (r.start > x && r.start < end) cuts.add(r.start);
      if (r.end > x && r.end < end) cuts.add(r.end);
    }
    const points = [...cuts].sort((a, b) => a - b);
    for (let i = 0; i < points.length - 1; i++) {
      const a = points[i] ?? x;
      const b = points[i + 1] ?? end;
      const text = run.text.slice(a - x, b - x);
      const url = ranges.find((r) => r.url && r.start <= a && r.end >= b)?.url;
      const match = ranges.find((r) => r.match && r.start <= a && r.end >= b)?.match;
      parts.push(
        <span
          key={k++}
          style={style}
          data-url={url}
          className={cn(
            url && 'vp-card-link',
            match === 'hit' && 'vp-card-hit',
            match === 'current' && 'vp-card-hit vp-card-current',
          )}
        >
          {text}
        </span>,
      );
    }
    x = end;
  }
  if (line.covered) return null;
  // An image covers the rows under its first one: the line makes room for them.
  const imageRows = Math.max(0, ...(line.images ?? []).map((i) => i.rows));
  const tall = `calc(var(--vp-line) * ${String(imageRows)})`;
  return (
    <div className="vp-card-line" style={imageRows > 1 ? { minHeight: tall } : undefined}>
      {parts.length > 0 ? parts : '\u200b'}
      {line.images?.map((img, i) => (
        <img
          key={i}
          src={img.src}
          alt=""
          draggable={false}
          className="vp-card-image"
          style={{
            left: `${String(img.col)}ch`,
            width: `${String(img.cols)}ch`,
            height: `calc(var(--vp-line) * ${String(img.rows)})`,
          }}
        />
      ))}
    </div>
  );
});

function lineRanges(line: StyledLine, matches: CardMatch[], current: CardMatch | null): Range[] {
  const text = line.runs.map((r) => r.text).join('');
  const out: Range[] = [];
  if (text.includes('://')) {
    for (const m of findMatches(text)) {
      if (m.kind === 'url') out.push({ start: m.start, end: m.end, url: m.text });
    }
  }
  for (const m of matches) {
    out.push({
      start: m.start,
      end: m.end,
      match: current?.line === m.line && current.start === m.start ? 'current' : 'hit',
    });
  }
  return out;
}

function Lines({
  lines,
  offset,
  matches,
  current,
}: {
  lines: StyledLine[];
  /** Line number of the first of `lines` in the card. */
  offset: number;
  matches: CardMatch[];
  current: CardMatch | null;
}) {
  return lines.map((line, i) => {
    const n = offset + i;
    const here = matches.filter((m) => m.line === n);
    return (
      <Line
        key={n}
        line={line}
        ranges={lineRanges(line, here, current?.line === n ? current : null)}
      />
    );
  });
}

/** What can be done with a card from its hover actions and the keyboard. */
export interface CardActions {
  onToggle: (key: number) => void;
  onMenu: (card: Card, anchor: DOMRect) => void;
  onCopy: (card: Card) => void;
  onPin: (card: Card) => void;
  onSelect: (key: number) => void;
}

const BlockCard = memo(function BlockCard({
  card,
  folded,
  selected,
  matches,
  current,
  actions,
}: {
  card: Card;
  folded: boolean;
  selected: boolean;
  matches: CardMatch[];
  current: CardMatch | null;
  actions: CardActions;
}) {
  const { t } = useTranslation();
  const [expanded, setExpanded] = useState(false);
  const failed = card.exit !== null && card.exit !== 0;
  const ms =
    card.startedAt !== null && card.finishedAt !== null ? card.finishedAt - card.startedAt : null;
  const out = card.output;
  const long = !expanded && out.length > COLLAPSE_LINES;
  const hidden = long ? out.length - 2 * SHOWN_EDGE : 0;
  // A match in the hidden middle shows everything.
  const inMiddle =
    long && matches.some((m) => m.line >= SHOWN_EDGE && m.line < out.length - SHOWN_EDGE);
  const cut = long && !inMiddle;
  const headMatches = matches.filter((m) => m.line < 0);
  const outMatches = matches.filter((m) => m.line >= 0);
  const isCurrent = current?.key === card.key;

  return (
    // The keyboard reaches blocks through the list (↑/↓ on the selected one).
    // eslint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-static-element-interactions
    <section
      data-testid="block-card"
      data-key={card.key}
      data-block={card.blockId ?? undefined}
      data-failed={failed || undefined}
      data-selected={selected || undefined}
      aria-current={selected || undefined}
      className={cn(
        'vp-card group',
        failed && 'vp-card-failed',
        card.kind === 'text' && 'vp-card-text',
      )}
      onClick={(e) => {
        // A click selects the block; dragging selects text instead.
        if ((e.target as HTMLElement).closest('button, [data-url]')) return;
        if (window.getSelection()?.toString()) return;
        actions.onSelect(card.key);
      }}
    >
      {card.kind === 'command' ? (
        <header className="vp-card-head">
          <button
            type="button"
            tabIndex={-1}
            aria-label={folded ? t('terminal.blockView.unfold') : t('terminal.blockView.fold')}
            aria-expanded={!folded}
            onClick={() => actions.onToggle(card.key)}
            className="vp-card-fold"
          >
            <ChevronRight className={cn('size-3 transition-transform', !folded && 'rotate-90')} />
          </button>
          <div className="min-w-0 flex-1">
            <Lines
              lines={card.prompt}
              offset={-card.prompt.length}
              matches={headMatches}
              current={isCurrent && current.line < 0 ? current : null}
            />
          </div>
          <div className="vp-card-meta">
            {card.exit !== null || ms !== null ? (
              <span
                data-testid="block-card-status"
                className={cn('vp-card-status', failed ? 'text-danger' : 'text-success')}
              >
                {badgeText(card.exit, ms)}
              </span>
            ) : null}
            <span className="vp-card-actions">
              <button
                type="button"
                tabIndex={-1}
                title={t('terminal.block.copyBoth')}
                aria-label={t('terminal.block.copyBoth')}
                data-testid="block-card-copy"
                onClick={() => actions.onCopy(card)}
                className="vp-card-action"
              >
                <Copy className="size-3.5" />
              </button>
              <button
                type="button"
                tabIndex={-1}
                title={t('terminal.block.pin')}
                aria-label={t('terminal.block.pin')}
                onClick={() => actions.onPin(card)}
                className="vp-card-action"
              >
                <Pin className="size-3.5" />
              </button>
              <button
                type="button"
                tabIndex={-1}
                title={t('terminal.block.menu')}
                aria-label={t('terminal.block.menu')}
                data-testid="block-card-menu"
                onClick={(e) => actions.onMenu(card, e.currentTarget.getBoundingClientRect())}
                className="vp-card-action"
              >
                <MoreVertical className="size-3.5" />
              </button>
            </span>
          </div>
        </header>
      ) : null}
      {folded ? null : (
        <div className="vp-card-body">
          {cut ? (
            <>
              <Lines
                lines={out.slice(0, SHOWN_EDGE)}
                offset={0}
                matches={outMatches}
                current={isCurrent ? current : null}
              />
              <button
                type="button"
                tabIndex={-1}
                className="vp-card-more"
                onClick={() => setExpanded(true)}
              >
                {t('terminal.blockView.showHidden', { count: hidden })}
              </button>
              <Lines
                lines={out.slice(out.length - SHOWN_EDGE)}
                offset={out.length - SHOWN_EDGE}
                matches={outMatches}
                current={isCurrent ? current : null}
              />
            </>
          ) : (
            <Lines
              lines={out}
              offset={0}
              matches={outMatches}
              current={isCurrent ? current : null}
            />
          )}
        </div>
      )}
    </section>
  );
});

export function BlockList({
  cards,
  font,
  scheme,
  folded,
  selected,
  matches,
  current,
  actions,
}: {
  cards: Card[];
  font: BlockFont;
  /** The current theme's colours. */
  scheme: ColourScheme;
  folded: ReadonlySet<number>;
  /** The selected card's key. */
  selected: number | null;
  matches: CardMatch[];
  current: CardMatch | null;
  actions: CardActions;
}) {
  const byCard = useMemo(() => {
    const map = new Map<number, CardMatch[]>();
    for (const m of matches) {
      const list = map.get(m.key);
      if (list) list.push(m);
      else map.set(m.key, [m]);
    }
    return map;
  }, [matches]);
  const none = useMemo<CardMatch[]>(() => [], []);
  return (
    <SchemeContext.Provider value={scheme}>
      <div
        data-testid="block-list"
        className="vp-cards"
        style={
          {
            fontFamily: font.family,
            fontSize: font.size,
            lineHeight: `${String(font.lineHeight)}px`,
            '--vp-line': `${String(font.lineHeight)}px`,
          } as CSSProperties
        }
      >
        {cards.map((c) => (
          <BlockCard
            key={c.key}
            card={c}
            folded={folded.has(c.key)}
            matches={byCard.get(c.key) ?? none}
            current={current?.key === c.key ? current : null}
            selected={selected === c.key}
            actions={actions}
          />
        ))}
      </div>
    </SchemeContext.Provider>
  );
}

/** Seconds since `since`, updated every second. */
function Elapsed({ since }: { since: number }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  return <>{formatDuration(Math.max(0, now - since))}</>;
}

/**
 * The header of the command that runs, over the live terminal while its prompt is scrolled
 * out of view (its output fills the screen).
 */
export function LiveHeader({
  prompt,
  startedAt,
  font,
  scheme,
  onClick,
}: {
  prompt: StyledLine[];
  startedAt: number | null;
  font: BlockFont;
  scheme: ColourScheme;
  onClick: () => void;
}) {
  const { t } = useTranslation();
  return (
    <SchemeContext.Provider value={scheme}>
      <button
        type="button"
        tabIndex={-1}
        data-testid="live-header"
        title={t('terminal.blockView.toCommand')}
        onClick={onClick}
        className="vp-card-head vp-live-head"
        style={
          {
            fontFamily: font.family,
            fontSize: font.size,
            lineHeight: `${String(font.lineHeight)}px`,
            '--vp-line': `${String(font.lineHeight)}px`,
          } as CSSProperties
        }
      >
        <div className="min-w-0 flex-1 text-left">
          <Lines lines={prompt} offset={-prompt.length} matches={[]} current={null} />
        </div>
        <div className="vp-card-meta">
          <span className="text-muted flex items-center gap-1.5">
            <span className="vp-live-dot" aria-hidden />
            {startedAt !== null ? <Elapsed since={startedAt} /> : t('terminal.blockView.running')}
          </span>
        </div>
      </button>
    </SchemeContext.Provider>
  );
}
