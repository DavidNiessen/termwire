// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * The finished commands of a terminal in block rendering: one card per command, with its
 * prompt and command line as a header that stays on top while scrolling through its output.
 */
import { Bookmark, Copy, Filter, MoreVertical, X } from 'lucide-react';
import {
  createContext,
  memo,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type CSSProperties,
  type ReactNode,
  type Ref,
} from 'react';
import { useTranslation } from 'react-i18next';

import { cn } from '@/lib/cn';

import { badgeText, formatDuration } from '../blocks';
import { filterLines } from '../blockTools';
import { currentEditorSettings } from '../../editor/settings';
import { candidatePath, findCandidates, type Listing } from '../fileLinks';
import { CWD, outputFolders } from '../listedFolders';
import { findMatches } from '../hints';
import { PromptChips } from '../PromptChips';
import type { ChipId } from '../promptContext';
import type { Card } from './controller';
import {
  resolveColour,
  textColour,
  type ColourScheme,
  type RunStyle,
  type StyledLine,
} from './snapshot';

/** Outputs longer than this show their start and end, with the middle behind a button. */
export const COLLAPSE_LINES = 2000;
const SHOWN_EDGE = 500;

export interface BlockFont {
  family: string;
  size: number;
  /** Pixels per line, as in the terminal. */
  lineHeight: number;
  /**
   * Added after each character so it takes as much room as a terminal cell (the terminal
   * rounds its cells to whole device pixels; the font's own advance is a fraction).
   */
  letterSpacing: number;
}

/** A search match in a card: line of its output (`-1`: the header) and columns. */
export interface CardMatch {
  key: number;
  line: number;
  start: number;
  end: number;
}

/**
 * Reads the listing of the first of `folders` that can be read, relative to the folder a card's
 * command ran in (`null`: the terminal's working directory).
 */
export type ListingOf = (cwd: string | null, folders: readonly string[]) => Promise<Listing | null>;

/** The text of a line. */
const textOf = (line: StyledLine) => line.runs.map((r) => r.text).join('');

/** What a card's lines are read against: listings by the folders they are tried in. */
interface Listings {
  folders: (readonly string[])[];
  byFolders: ReadonlyMap<string, Listing | null>;
}

/**
 * For line `n` of `card`'s output (`-1` and below: its prompt), the listing its names are found
 * by (see [`outputFolders`]), once read (`null` meanwhile).
 */
function useListings(card: Card, listingOf: ListingOf | undefined): (n: number) => Listing | null {
  const folders = useMemo(
    () => outputFolders(card.command, card.output.map(textOf)),
    [card.command, card.output],
  );
  const [read, setRead] = useState<Listings | null>(null);
  useEffect(() => {
    if (!listingOf || currentEditorSettings().terminalLinks === 'off') return;
    let live = true;
    // Each list of folders once (most lines share one).
    const wanted = new Map<string, readonly string[]>([[CWD, [CWD]]]);
    for (const f of folders) wanted.set(f.join('\0'), f);
    void Promise.all(
      [...wanted].map(([k, f]) => listingOf(card.cwd, f).then((l) => [k, l] as const)),
    ).then((found) => {
      if (!live) return;
      const byFolders = new Map(found);
      // The same listings again (from the cache) draw nothing anew.
      setRead((cur) =>
        cur?.folders === folders &&
        cur.byFolders.size === byFolders.size &&
        [...byFolders].every(([k, l]) => cur.byFolders.get(k) === l)
          ? cur
          : { folders, byFolders },
      );
    });
    return () => {
      live = false;
    };
  }, [card.cwd, folders, listingOf]);
  return useCallback(
    (n: number) => {
      if (read?.folders !== folders) return null;
      const f = n < 0 ? [CWD] : (folders[n] ?? [CWD]);
      return read.byFolders.get(f.join('\0')) ?? null;
    },
    [read, folders],
  );
}

/** The theme's colours, which the cards' colours are resolved against when drawn. */
const SchemeContext = createContext<ColourScheme>({
  palette: [],
  foreground: 'inherit',
  background: 'transparent',
  minimumContrast: 1,
  behind: '#000000',
});

function runStyle(s: RunStyle, scheme: ColourScheme): CSSProperties | undefined {
  const css: CSSProperties = {};
  const color = textColour(s, scheme);
  if (color !== undefined) css.color = color;
  if (s.bg !== undefined) css.backgroundColor = resolveColour(s.bg, scheme);
  if (s.bold) css.fontWeight = 700;
  if (s.italic) css.fontStyle = 'italic';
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
  /** A file name to open in the editor (`data-path`, with `:line:col` if written). */
  path?: string;
  match?: 'hit' | 'current';
}

/**
 * One logical line: its runs, cut where links and search matches start and end. A link is one
 * element around its pieces (a port in bold in a URL is still the one link).
 */
const Line = memo(function Line({ line, ranges }: { line: StyledLine; ranges: Range[] }) {
  const scheme = useContext(SchemeContext);
  const { t } = useTranslation();
  const parts: ReactNode[] = [];
  let x = 0;
  let k = 0;
  /** The link being filled, and its pieces. */
  let link: { range: Range; pieces: ReactNode[] } | null = null;
  const endLink = () => {
    if (!link) return;
    parts.push(
      <span
        key={k++}
        data-url={link.range.url}
        data-path={link.range.path}
        title={t('terminal.blockView.openLink')}
        className="vp-card-link"
      >
        {link.pieces}
      </span>,
    );
    link = null;
  };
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
      const target = ranges.find((r) => (r.url ?? r.path) && r.start <= a && r.end >= b);
      const match = ranges.find((r) => r.match && r.start <= a && r.end >= b)?.match;
      const piece = (
        <span
          key={k++}
          style={style}
          className={cn(
            match === 'hit' && 'vp-card-hit',
            match === 'current' && 'vp-card-hit vp-card-current',
          )}
        >
          {text}
        </span>
      );
      if (link && link.range !== target) endLink();
      if (target) {
        link ??= { range: target, pieces: [] };
        link.pieces.push(piece);
      } else parts.push(piece);
    }
    x = end;
  }
  endLink();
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

function lineRanges(
  line: StyledLine,
  matches: CardMatch[],
  current: CardMatch | null,
  listing: Listing | null,
): Range[] {
  const text = line.runs.map((r) => r.text).join('');
  const out: Range[] = [];
  if (text.includes('://')) {
    for (const m of findMatches(text)) {
      if (m.kind === 'url') out.push({ start: m.start, end: m.end, url: m.text });
    }
  }
  // File names (checked for existence when clicked), unless turned off in Settings → Editor.
  // A name found in a listing is opened by its full path, so it means that entry (a folder
  // named `~` is not the home folder), in that listing's folder.
  const links = currentEditorSettings().terminalLinks;
  for (const c of links === 'off' ? [] : findCandidates(text, listing)) {
    if (out.some((r) => r.url && c.start < r.end && c.end > r.start)) continue;
    const suffix = c.line ? `:${String(c.line)}${c.column ? `:${String(c.column)}` : ''}` : '';
    out.push({ start: c.start, end: c.end, path: `${candidatePath(c)}${suffix}` });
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
  listingAt,
}: {
  lines: StyledLine[];
  /** Line number of the first of `lines` in the card. */
  offset: number;
  matches: CardMatch[];
  current: CardMatch | null;
  /**
   * The entries of the folder the names in line `n` are in (see [`useListings`]); none
   * until read.
   */
  listingAt?: (n: number) => Listing | null;
}) {
  return lines.map((line, i) => {
    const n = offset + i;
    const here = matches.filter((m) => m.line === n);
    return (
      <Line
        key={n}
        line={line}
        ranges={lineRanges(
          line,
          here,
          current?.line === n ? current : null,
          listingAt?.(n) ?? null,
        )}
      />
    );
  });
}

/** What can be done with a card from its hover actions and the keyboard. */
export interface CardActions {
  onToggle: (key: number) => void;
  onMenu: (card: Card, anchor: DOMRect) => void;
  onCopy: (card: Card) => void;
  onSelect: (key: number) => void;
  /** Sets the filter of a card's output (`null`: no filter bar). */
  onFilter: (key: number, value: string | null) => void;
}

/** The lines of `card` shown under `filter`, with their line numbers. */
function filtered(card: Card, filter: string): number[] {
  return filterLines(card.outputText, filter).map((l) => l.n - 1);
}

/** Blank lines at the start of a prompt (the line Termwire's prompt draws its chips on). */
function leadingBlank(lines: StyledLine[]): number {
  let n = 0;
  while (n < lines.length - 1 && !lines[n]?.runs.some((r) => r.text.trim())) n++;
  return n;
}

const BlockCard = memo(function BlockCard({
  card,
  folded,
  selected,
  bookmarked,
  filter,
  showStatus,
  chips,
  matches,
  current,
  actions,
  listingOf,
}: {
  card: Card;
  folded: boolean;
  selected: boolean;
  bookmarked: boolean;
  /** The filter of its output (`undefined`: none). */
  filter: string | undefined;
  showStatus: boolean;
  /** The chips of Termwire's prompt, shown for a card captured with them. */
  chips: ChipId[];
  matches: CardMatch[];
  current: CardMatch | null;
  actions: CardActions;
  listingOf: ListingOf | undefined;
}) {
  const { t } = useTranslation();
  const scheme = useContext(SchemeContext);
  const [expanded, setExpanded] = useState(false);
  const listingAt = useListings(card, listingOf);
  const withChips = card.context !== undefined && chips.length > 0;
  // The empty line under the chips is left out.
  const skip = card.context ? leadingBlank(card.prompt) : 0;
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
  const shown = useMemo(() => (filter?.trim() ? filtered(card, filter) : null), [card, filter]);

  const body = () => {
    if (shown) {
      return shown.map((n) => (
        <Lines
          key={n}
          lines={out.slice(n, n + 1)}
          offset={n}
          matches={outMatches}
          current={isCurrent ? current : null}
          listingAt={listingAt}
        />
      ));
    }
    if (cut) {
      return (
        <>
          <Lines
            lines={out.slice(0, SHOWN_EDGE)}
            offset={0}
            matches={outMatches}
            current={isCurrent ? current : null}
            listingAt={listingAt}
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
            listingAt={listingAt}
          />
        </>
      );
    }
    return (
      <Lines
        lines={out}
        offset={0}
        matches={outMatches}
        current={isCurrent ? current : null}
        listingAt={listingAt}
      />
    );
  };

  return (
    // The keyboard reaches blocks through the list (↑/↓ on the selected one).
    // eslint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-static-element-interactions
    <section
      data-testid="block-card"
      data-key={card.key}
      data-block={card.blockId ?? undefined}
      data-kind={card.kind}
      data-cwd={card.cwd ?? undefined}
      title={card.kind === 'background' ? t('terminal.blockView.background') : undefined}
      data-failed={failed || undefined}
      data-selected={selected || undefined}
      data-folded={folded || undefined}
      data-bookmarked={bookmarked || undefined}
      aria-current={selected || undefined}
      className={cn(
        'vp-card group',
        failed && 'vp-card-failed',
        card.kind !== 'command' && 'vp-card-text',
      )}
      onClick={(e) => {
        // A click selects the block (and on its command line folds it); dragging selects
        // text instead.
        const target = e.target as HTMLElement;
        if (target.closest('button, input, [data-url], [data-path]')) return;
        if (window.getSelection()?.toString()) return;
        if (card.kind === 'command' && target.closest('.vp-card-head')) actions.onToggle(card.key);
        actions.onSelect(card.key);
      }}
    >
      {card.kind === 'command' ? (
        <header
          className="vp-card-head"
          title={folded ? t('terminal.blockView.unfold') : t('terminal.blockView.fold')}
        >
          <div className="min-w-0 flex-1">
            {withChips && card.context ? (
              <PromptChips
                chips={chips}
                ctx={card.context}
                palette={scheme.palette}
                variant="text"
                suffix={ms !== null ? `(${(ms / 1000).toFixed(3)}s)` : null}
                className="vp-card-chips"
              />
            ) : null}
            <Lines
              lines={skip ? card.prompt.slice(skip) : card.prompt}
              offset={skip - card.prompt.length}
              matches={headMatches}
              current={isCurrent && current.line < 0 ? current : null}
              listingAt={listingAt}
            />
          </div>
          <div className="vp-card-meta">
            {folded && out.length > 0 ? (
              <span className="vp-card-folded" data-testid="block-card-folded">
                {t('terminal.blockView.lines', { count: out.length })}
              </span>
            ) : null}
            {bookmarked ? (
              <Bookmark
                className="vp-card-bookmark size-3.5"
                aria-label={t('terminal.blockMenu.bookmarked')}
                fill="currentColor"
              />
            ) : null}
            {showStatus && (card.exit !== null || ms !== null) ? (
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
      {card.kind === 'background' && card.command ? (
        <header className="vp-card-bghead" data-testid="job-card-head">
          <span className="truncate">{card.command.replace(/\s*&\s*$/, '')}</span>
          <span className="text-subtle flex-none">{t('terminal.blockView.background')}</span>
          {showStatus && card.exit !== null ? (
            <span
              data-testid="block-card-status"
              className={cn('vp-card-status ml-auto', failed ? 'text-danger' : 'text-success')}
            >
              {badgeText(card.exit, ms)}
            </span>
          ) : null}
        </header>
      ) : null}
      {filter !== undefined && !folded ? (
        <div className="vp-card-filter">
          <Filter className="text-subtle size-3.5 flex-none" aria-hidden />
          <input
            autoFocus
            value={filter}
            spellCheck={false}
            aria-label={t('terminal.blockMenu.filterLabel')}
            placeholder={t('terminal.blockMenu.filterLabel')}
            onChange={(e) => actions.onFilter(card.key, e.target.value)}
            onKeyDown={(e) => {
              e.stopPropagation();
              if (e.key === 'Escape') actions.onFilter(card.key, null);
            }}
            className="min-w-0 flex-1 bg-transparent outline-none"
          />
          {shown ? (
            <span className="text-subtle text-[11px] whitespace-nowrap">
              {t('terminal.blockMenu.filterCount', { count: shown.length })}
            </span>
          ) : null}
          <button
            type="button"
            tabIndex={-1}
            aria-label={t('common.close')}
            onClick={() => actions.onFilter(card.key, null)}
            className="vp-card-action"
          >
            <X className="size-3.5" />
          </button>
        </div>
      ) : null}
      {folded ? null : <div className="vp-card-body">{body()}</div>}
    </section>
  );
});

export function BlockList({
  cards,
  font,
  scheme,
  folded,
  selected,
  bookmarks,
  filters,
  showStatus,
  chips,
  matches,
  current,
  actions,
  listingOf,
}: {
  cards: Card[];
  font: BlockFont;
  /** The current theme's colours. */
  scheme: ColourScheme;
  folded: ReadonlySet<number>;
  /** The selected card's key. */
  selected: number | null;
  bookmarks: ReadonlySet<number>;
  /** Filters of cards' output, by key. */
  filters: ReadonlyMap<number, string>;
  /** Show exit status and duration (a setting). */
  showStatus: boolean;
  /** The chips of Termwire's prompt (a setting). */
  chips: ChipId[];
  matches: CardMatch[];
  current: CardMatch | null;
  actions: CardActions;
  /**
   * Reads the entries of a folder of a card (where its command ran, or the one it lists), so
   * names in its output that only a listing tells from words are links too (`LICENSE`,
   * `.gitignore`, `tests`).
   */
  listingOf?: ListingOf;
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
            letterSpacing: font.letterSpacing ? `${String(font.letterSpacing)}px` : undefined,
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
            bookmarked={bookmarks.has(c.key)}
            filter={filters.get(c.key)}
            showStatus={showStatus}
            chips={chips}
            actions={actions}
            listingOf={listingOf}
          />
        ))}
      </div>
    </SchemeContext.Provider>
  );
}

/** Seconds since `since`, updated every second. */
export function Elapsed({ since }: { since: number }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  return <>{formatDuration(Math.max(0, now - since))}</>;
}

/** What a background block wrote, as its pinned row shows it opened. */
export function JobOutput({
  lines,
  font,
  scheme,
}: {
  lines: StyledLine[];
  font: BlockFont;
  scheme: ColourScheme;
}) {
  return (
    <SchemeContext.Provider value={scheme}>
      <div
        data-testid="job-output"
        className="vp-job-output"
        style={
          {
            fontFamily: font.family,
            fontSize: font.size,
            lineHeight: `${String(font.lineHeight)}px`,
            letterSpacing: font.letterSpacing ? `${String(font.letterSpacing)}px` : undefined,
            '--vp-line': `${String(font.lineHeight)}px`,
          } as CSSProperties
        }
      >
        <JobLines lines={lines} />
      </div>
    </SchemeContext.Provider>
  );
}

/** The links of a line of a background block's output, found once per line object. */
const jobRanges = new WeakMap<StyledLine, Range[]>();
/** A key that stays with a line object while the lines move up under new output. */
const jobKeys = new WeakMap<StyledLine, number>();
let nextJobKey = 0;

/**
 * What a background block wrote, taken again and again as it writes (see `JobsBar`): lines that
 * did not change are the same objects, and are neither drawn nor searched for links again.
 */
function JobLines({ lines }: { lines: StyledLine[] }) {
  return lines.map((line) => {
    let ranges = jobRanges.get(line);
    if (!ranges) {
      ranges = lineRanges(line, [], null, null);
      jobRanges.set(line, ranges);
    }
    let key = jobKeys.get(line);
    if (key === undefined) {
      key = nextJobKey++;
      jobKeys.set(line, key);
    }
    return <Line key={key} line={line} ranges={ranges} />;
  });
}

/**
 * The header of the command that runs, over the live terminal while its prompt is scrolled
 * out of view (its output fills the screen).
 */
/**
 * The prompt as it was before output of a background process came through it, over the live
 * terminal until the shell has drawn it again under that output.
 */
export function HeldPrompt({
  lines,
  font,
  scheme,
}: {
  lines: StyledLine[];
  font: BlockFont;
  scheme: ColourScheme;
}) {
  return (
    <SchemeContext.Provider value={scheme}>
      <div
        data-testid="held-prompt"
        aria-hidden
        className="vp-held-prompt"
        style={
          {
            fontFamily: font.family,
            fontSize: font.size,
            lineHeight: `${String(font.lineHeight)}px`,
            letterSpacing: font.letterSpacing ? `${String(font.letterSpacing)}px` : undefined,
            '--vp-line': `${String(font.lineHeight)}px`,
          } as CSSProperties
        }
      >
        <Lines lines={lines} offset={0} matches={[]} current={null} />
      </div>
    </SchemeContext.Provider>
  );
}

/**
 * The rows of the shell's own prompt at the prompt drawn on its own (see `SurfaceModel` in
 * `TerminalView.tsx`): a line per row of the terminal, in its font and colours.
 */
export function PromptRows({
  lines,
  font,
  scheme,
}: {
  lines: StyledLine[];
  font: BlockFont;
  scheme: ColourScheme;
}) {
  return (
    <SchemeContext.Provider value={scheme}>
      <div
        data-testid="surface-prompt"
        className="vp-surface-prompt"
        style={
          {
            fontFamily: font.family,
            fontSize: font.size,
            lineHeight: `${String(font.lineHeight)}px`,
            letterSpacing: font.letterSpacing ? `${String(font.letterSpacing)}px` : undefined,
            '--vp-line': `${String(font.lineHeight)}px`,
          } as CSSProperties
        }
      >
        {lines.map((line, i) => (
          <Line key={i} line={line} ranges={[]} />
        ))}
      </div>
    </SchemeContext.Provider>
  );
}

export function LiveHeader({
  prompt,
  startedAt,
  font,
  scheme,
  onClick,
  ref,
}: {
  prompt: StyledLine[];
  startedAt: number | null;
  font: BlockFont;
  scheme: ColourScheme;
  onClick: () => void;
  /** The header's element: the live terminal makes room for it (it covers no row). */
  ref?: Ref<HTMLButtonElement>;
}) {
  const { t } = useTranslation();
  return (
    <SchemeContext.Provider value={scheme}>
      <button
        ref={ref}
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
            letterSpacing: font.letterSpacing ? `${String(font.letterSpacing)}px` : undefined,
            '--vp-line': `${String(font.lineHeight)}px`,
          } as CSSProperties
        }
      >
        <div className="min-w-0 flex-1 text-left">
          <Lines
            lines={prompt.slice(leadingBlank(prompt))}
            offset={leadingBlank(prompt) - prompt.length}
            matches={[]}
            current={null}
          />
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
