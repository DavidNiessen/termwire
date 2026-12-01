// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * The block panel: command blocks pinned from their badge menu, kept with their output after
 * the scrollback moves on or is cleared. Each block is folded to its command line; unfolded,
 * its output can be filtered. Two blocks can be compared line by line, and any block copied
 * as Markdown.
 */
import { writeText } from '@tauri-apps/plugin-clipboard-manager';
import {
  ArrowLeft,
  ChevronDown,
  ChevronRight,
  ClipboardCopy,
  GitCompare,
  PinOff,
  X,
} from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';

import { Input } from '@/components/ui/input';
import { cn } from '@/lib/cn';

import { formatDuration } from './blocks';
import {
  blockMarkdown,
  diffStats,
  filterLines,
  lineDiff,
  type FilteredLine,
  type PinnedBlock,
} from './blockTools';

/** Lines of output shown at most for one block (the filter finds the rest). */
const MAX_SHOWN = 2000;

function Status({ b }: { b: PinnedBlock }) {
  const { t } = useTranslation();
  const failed = b.exit !== null && b.exit !== 0;
  return (
    <span
      className={cn(
        'shrink-0 rounded-full px-1.5 text-[11px] tabular-nums',
        failed ? 'bg-danger-soft text-danger' : 'bg-success/10 text-success',
      )}
    >
      {b.exit === null ? '•' : failed ? t('terminal.block.exit', { code: b.exit }) : '✓'}
      {b.ms !== null ? ` · ${formatDuration(b.ms)}` : ''}
    </span>
  );
}

function Line({ l }: { l: FilteredLine }) {
  return (
    <div className="flex gap-2">
      <span className="text-subtle w-8 shrink-0 text-right select-none">{l.n}</span>
      <span className="min-w-0 break-all whitespace-pre-wrap">
        {l.match ? (
          <>
            {l.text.slice(0, l.match[0])}
            <mark className="bg-warning/40 text-text rounded-[2px]">
              {l.text.slice(l.match[0], l.match[1])}
            </mark>
            {l.text.slice(l.match[1])}
          </>
        ) : (
          l.text || ' '
        )}
      </span>
    </div>
  );
}

function Entry({
  b,
  open,
  marked,
  onToggle,
  onMark,
  onUnpin,
}: {
  b: PinnedBlock;
  open: boolean;
  marked: boolean;
  onToggle: () => void;
  onMark: () => void;
  onUnpin: () => void;
}) {
  const { t } = useTranslation();
  const [query, setQuery] = useState('');
  const lines = open ? filterLines(b.output, query) : [];
  return (
    <li className="border-border/60 border-b last:border-b-0" data-testid="pinned-block">
      <div className="flex items-center gap-1.5 px-2 py-1.5">
        <button
          type="button"
          aria-expanded={open}
          aria-label={open ? t('terminal.blockPanel.fold') : t('terminal.blockPanel.unfold')}
          onClick={onToggle}
          className="text-muted hover:text-text flex min-w-0 flex-1 items-center gap-1.5 text-left"
        >
          {open ? (
            <ChevronDown className="size-3.5 shrink-0" aria-hidden />
          ) : (
            <ChevronRight className="size-3.5 shrink-0" aria-hidden />
          )}
          <code className="text-text min-w-0 truncate font-mono text-[12px]">{b.command}</code>
        </button>
        <Status b={b} />
        <button
          type="button"
          aria-pressed={marked}
          title={t('terminal.blockPanel.markCompare')}
          aria-label={t('terminal.blockPanel.markCompare')}
          onClick={onMark}
          className={cn(
            'rounded-md p-1',
            marked ? 'bg-accent-soft text-accent-text' : 'text-subtle hover:text-text',
          )}
        >
          <GitCompare className="size-3.5" />
        </button>
        <button
          type="button"
          title={t('terminal.blockPanel.copyMarkdown')}
          aria-label={t('terminal.blockPanel.copyMarkdown')}
          onClick={() =>
            void writeText(blockMarkdown(b)).then(() =>
              toast.success(t('terminal.blockPanel.markdownCopied')),
            )
          }
          className="text-subtle hover:text-text rounded-md p-1"
        >
          <ClipboardCopy className="size-3.5" />
        </button>
        <button
          type="button"
          title={t('terminal.blockPanel.unpin')}
          aria-label={t('terminal.blockPanel.unpin')}
          onClick={onUnpin}
          className="text-subtle hover:text-text rounded-md p-1"
        >
          <PinOff className="size-3.5" />
        </button>
      </div>
      {open ? (
        <div className="px-2 pb-2">
          <Input
            aria-label={t('terminal.blockPanel.filter')}
            placeholder={t('terminal.blockPanel.filter')}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            className="mb-1.5 h-7 font-mono text-[12px]"
            spellCheck={false}
          />
          <div className="bg-text/[0.04] max-h-72 overflow-auto rounded-lg p-2 font-mono text-[11.5px] leading-[1.45]">
            {lines.length === 0 ? (
              <span className="text-subtle">{t('terminal.blockPanel.noLines')}</span>
            ) : (
              lines.slice(0, MAX_SHOWN).map((l) => <Line key={l.n} l={l} />)
            )}
          </div>
          {query.trim() ? (
            <div className="text-subtle mt-1 text-[11px]">
              {t('terminal.blockPanel.matches', { count: lines.length })}
            </div>
          ) : null}
        </div>
      ) : null}
    </li>
  );
}

function DiffView({
  before,
  after,
  onBack,
}: {
  before: PinnedBlock;
  after: PinnedBlock;
  onBack: () => void;
}) {
  const { t } = useTranslation();
  const diff = lineDiff(before.output, after.output);
  const stats = diffStats(diff);
  return (
    <div className="flex min-h-0 flex-1 flex-col" data-testid="block-diff">
      <div className="flex items-center gap-2 px-2 py-1.5">
        <button
          type="button"
          aria-label={t('terminal.blockPanel.back')}
          onClick={onBack}
          className="text-muted hover:text-text rounded-md p-1"
        >
          <ArrowLeft className="size-4" />
        </button>
        <div className="min-w-0 flex-1 text-[12px]">
          <div className="text-danger truncate font-mono">− {before.command}</div>
          <div className="text-success truncate font-mono">+ {after.command}</div>
        </div>
        <span className="text-subtle shrink-0 text-[11px] tabular-nums">
          <span className="text-success">+{stats.added}</span>{' '}
          <span className="text-danger">−{stats.removed}</span>
        </span>
      </div>
      <div className="bg-text/[0.04] mx-2 mb-2 min-h-0 flex-1 overflow-auto rounded-lg py-1 font-mono text-[11.5px] leading-[1.45]">
        {stats.added === 0 && stats.removed === 0 ? (
          <div className="text-subtle px-2">{t('terminal.blockPanel.same')}</div>
        ) : (
          diff.map((l, i) => (
            <div
              key={i}
              className={cn(
                'flex gap-2 px-2 break-all whitespace-pre-wrap',
                l.kind === 'added' && 'bg-success/15',
                l.kind === 'removed' && 'bg-danger/15',
              )}
            >
              <span className="text-subtle w-3 shrink-0 select-none">
                {l.kind === 'added' ? '+' : l.kind === 'removed' ? '−' : ' '}
              </span>
              <span className="min-w-0">{l.text || ' '}</span>
            </div>
          ))
        )}
      </div>
    </div>
  );
}

export function BlockPanel({
  blocks,
  compare,
  onCompare,
  onUnpin,
  onClose,
}: {
  blocks: PinnedBlock[];
  /** The two blocks being compared (older first), if any. */
  compare: [number, number] | null;
  onCompare: (pair: [number, number] | null) => void;
  onUnpin: (id: number) => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState<Set<number>>(() => new Set());
  const [marked, setMarked] = useState<number[]>([]);
  const before = compare ? blocks.find((b) => b.id === compare[0]) : undefined;
  const after = compare ? blocks.find((b) => b.id === compare[1]) : undefined;
  return (
    <aside
      aria-label={t('terminal.blockPanel.title')}
      data-testid="block-panel"
      className="glass-pop absolute top-2 bottom-8 left-3 z-20 flex w-[30rem] max-w-[calc(100%-6rem)] flex-col rounded-xl border"
    >
      <div className="border-border flex items-center gap-2 border-b px-3 py-2">
        <span className="text-text flex-1 text-[13px] font-medium">
          {t('terminal.blockPanel.title')}
        </span>
        {!compare && marked.length === 2 ? (
          <button
            type="button"
            onClick={() => {
              const [a = 0, b = 0] = [...marked].sort((x, y) => x - y);
              onCompare([a, b]);
              setMarked([]);
            }}
            className="bg-accent text-accent-fg flex items-center gap-1 rounded-lg px-2 py-1 text-[12px]"
          >
            <GitCompare className="size-3.5" aria-hidden />
            {t('terminal.blockPanel.compare')}
          </button>
        ) : null}
        <button
          type="button"
          aria-label={t('common.close')}
          onClick={onClose}
          className="text-muted hover:text-text rounded-md p-1"
        >
          <X className="size-4" />
        </button>
      </div>
      {before && after ? (
        <DiffView before={before} after={after} onBack={() => onCompare(null)} />
      ) : blocks.length === 0 ? (
        <p className="text-subtle p-4 text-[13px]">{t('terminal.blockPanel.empty')}</p>
      ) : (
        <ul className="min-h-0 flex-1 overflow-auto">
          {blocks.map((b) => (
            <Entry
              key={b.id}
              b={b}
              open={open.has(b.id)}
              marked={marked.includes(b.id)}
              onToggle={() =>
                setOpen((s) => {
                  const n = new Set(s);
                  if (n.has(b.id)) n.delete(b.id);
                  else n.add(b.id);
                  return n;
                })
              }
              onMark={() =>
                setMarked((m) =>
                  m.includes(b.id) ? m.filter((x) => x !== b.id) : [...m, b.id].slice(-2),
                )
              }
              onUnpin={() => {
                setMarked((m) => m.filter((x) => x !== b.id));
                onUnpin(b.id);
              }}
            />
          ))}
        </ul>
      )}
      {!compare && blocks.length > 0 ? (
        <p className="text-subtle border-border border-t px-3 py-1.5 text-[11px]">
          {t('terminal.blockPanel.hint')}
        </p>
      ) : null}
    </aside>
  );
}
