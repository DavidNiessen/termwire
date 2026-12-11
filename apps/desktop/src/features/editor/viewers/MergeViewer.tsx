// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * The merge editor: yours, the result and theirs side by side, lined up and scrolled together.
 * Between them, each chunk's buttons take a side into the result (» «, or both one after the
 * other), ignore it (✕) or revert a change that merged on its own. The result stays editable.
 * On phones one version shows at a time, and each chunk's actions are in a menu beside it.
 *
 * Files that are not text on both sides, or deleted on one, get a choice of side instead.
 */
import {
  ArrowDown,
  ArrowUp,
  Check,
  ChevronsLeft,
  ChevronsRight,
  Ellipsis,
  FileWarning,
  GitMerge,
  RefreshCw,
  Trash2,
  Undo2,
  Wand2,
  X,
} from 'lucide-react';
import type { editor as MonacoEditor } from 'monaco-editor';
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from 'react';
import { useTranslation } from 'react-i18next';

import { Button } from '@/components/ui/button';
import { Segmented, Spinner, Tooltip } from '@/components/ui/controls';
import { EmptyState } from '@/components/ui/misc';
import { DropdownMenu, type MenuItemDef } from '@/components/ui/overlay';
import { cn } from '@/lib/cn';
import type { GitConflictFile, GitResolution } from '@/lib/ipc';
import { useBreakpoint } from '@/lib/platform';
import { useTerminalFont } from '@/features/appearance/fonts';

import { editorOptions } from '../CodeEditor';
import { followSize } from '../followSize';
import {
  acceptChunk,
  applyMerge,
  hasSimple,
  ignoreChunk,
  loadMerge,
  mergeModels,
  resolveSimple,
  revertChunk,
  takeSide,
  useMerges,
  type MergeView,
} from '../git/mergeSession';
import {
  alignMerge,
  canRevert,
  isResolved,
  nextConflict,
  type ChunkState,
  type MergeLayout,
  type MergeSide,
} from '../git/mergeModel';
import type { MergeChunk } from '../git/merge3';
import { loadMonaco, type MonacoApi } from '../monaco/loader';
import { THEME_NAME } from '../monaco/theme';
import { useEditorSettings } from '../settings';
import type { EditorDoc } from '../store';
import { BarText, Gap, ToolButton, useNarrow, ViewerBar } from './common';

type Pane = 'ours' | 'result' | 'theirs';
const PANES: Pane[] = ['ours', 'result', 'theirs'];
/** The narrowest viewer (px) that shows the three versions side by side. */
const MIN_THREE_UP = 420;

export function MergeViewer({ doc }: { doc: EditorDoc }) {
  const { t } = useTranslation();
  const view = useMerges((s) => s.views[doc.id]);
  // A merge whose session went away (the app reloaded its window) reads its conflict again.
  useEffect(() => {
    if (!view && doc.merge) void loadMerge(doc.id);
  }, [view, doc.id, doc.merge]);

  if (!view || view.status === 'loading') {
    return (
      <div className="flex h-full items-center justify-center">
        <Spinner />
      </div>
    );
  }
  if (view.status === 'error' || !view.file) {
    return (
      <div className="flex h-full items-center justify-center p-6">
        <EmptyState
          icon={<FileWarning />}
          title={t('merge.loadFailed')}
          description={view.error ?? ''}
          action={
            <Button variant="secondary" onClick={() => void loadMerge(doc.id)}>
              <RefreshCw className="size-4" />
              {t('editor.retry')}
            </Button>
          }
        />
      </div>
    );
  }
  if (view.mode === 'choice') return <SideChoice doc={doc} view={view} file={view.file} />;
  return <TextMerge doc={doc} view={view} file={view.file} />;
}

/** Tone of a chunk in one version: still to decide, taken, or left out. */
type Tone = 'conflict' | 'applied' | 'ignored' | 'none';

function sideTone(chunk: MergeChunk, state: ChunkState, side: MergeSide): Tone {
  const s = state[side];
  if (s === 'pending') return 'conflict';
  if (s === 'applied') return 'applied';
  if (s === 'ignored') return chunk.kind === 'conflict' || chunk.kind === side ? 'ignored' : 'none';
  return 'none';
}

function resultTone(state: ChunkState): Tone {
  if (!isResolved(state)) return 'conflict';
  return state.ours === 'applied' || state.theirs === 'applied' ? 'applied' : 'ignored';
}

function toneOf(pane: Pane, chunk: MergeChunk, state: ChunkState): Tone {
  return pane === 'result' ? resultTone(state) : sideTone(chunk, state, pane);
}

/** A colour of the theme, for Monaco's overview ruler (which takes no CSS variables). */
function themeColor(name: string): string {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim() || '#888';
}

const TONE_COLOR: Record<Tone, string> = {
  conflict: '--danger',
  applied: '--info',
  ignored: '--text-subtle',
  none: '--text-subtle',
};

/** A version's label: yours or theirs, and what git calls it (a branch, a commit). */
const labelOf = (side: string, name: string | null) => (name ? `${side} · ${name}` : side);

function TextMerge({
  doc,
  view,
  file,
}: {
  doc: EditorDoc;
  view: MergeView;
  file: GitConflictFile;
}) {
  const { t } = useTranslation();
  const oursHost = useRef<HTMLDivElement>(null);
  const resultHost = useRef<HTMLDivElement>(null);
  const theirsHost = useRef<HTMLDivElement>(null);
  const [eds, setEds] = useState<Record<Pane, MonacoEditor.IStandaloneCodeEditor> | null>(null);
  const [api, setApi] = useState<MonacoApi | null>(null);
  const [metrics, setMetrics] = useState({ lineHeight: 19, padTop: 10 });
  const [scrollTop, setScrollTop] = useState(0);
  const { settings } = useEditorSettings();
  const terminalFont = useTerminalFont();
  const root = useRef<HTMLDivElement>(null);
  // One version at a time on phones and in panes too narrow for three side by side.
  const narrow = useNarrow(root, MIN_THREE_UP);
  const compact = useBreakpoint() === 'phone' || narrow;
  const [shown, setShown] = useState<Pane>('result');
  const target = doc.merge;

  // Three editors, created once; options follow below.
  useEffect(() => {
    let disposed = false;
    const made: MonacoEditor.IStandaloneCodeEditor[] = [];
    const undo: (() => void)[] = [];
    void loadMonaco().then((m) => {
      if (disposed) return;
      const hosts = {
        ours: oursHost.current,
        result: resultHost.current,
        theirs: theirsHost.current,
      };
      const out = {} as Record<Pane, MonacoEditor.IStandaloneCodeEditor>;
      for (const pane of PANES) {
        const host = hosts[pane];
        if (!host) return;
        const ed = m.editor.create(host, { model: null, theme: THEME_NAME });
        made.push(ed);
        undo.push(followSize(ed, host));
        out[pane] = ed;
      }
      const result = out.result;
      setMetrics({
        lineHeight: result.getOption(m.editor.EditorOption.lineHeight),
        padTop: result.getOption(m.editor.EditorOption.padding).top,
      });
      setApi(m);
      setEds(out);
    });
    return () => {
      disposed = true;
      for (const u of undo) u();
      for (const ed of made) ed.dispose();
    };
  }, []);

  useEffect(() => {
    if (!eds) return;
    const base = editorOptions(settings, terminalFont, compact);
    for (const pane of PANES) {
      eds[pane].updateOptions({
        ...base,
        readOnly: pane !== 'result',
        domReadOnly: pane !== 'result',
        // Lined up line for line: no wrapping, folding or sticky lines.
        wordWrap: 'off',
        folding: false,
        stickyScroll: { enabled: false },
        minimap: { enabled: false },
        glyphMargin: false,
        lineNumbersMinChars: 3,
        renderLineHighlight: pane === 'result' ? 'all' : 'none',
        // The versions are checked on their own, out of their project: their errors are noise.
        renderValidationDecorations: 'off',
        overviewRulerLanes: pane === 'result' ? 1 : 0,
        hideCursorInOverviewRuler: pane !== 'result',
        scrollBeyondLastLine: false,
      });
    }
    void loadMonaco().then((m) => {
      setMetrics({
        lineHeight: eds.result.getOption(m.editor.EditorOption.lineHeight),
        padTop: eds.result.getOption(m.editor.EditorOption.padding).top,
      });
    });
  }, [eds, settings, terminalFont, compact]);

  // The versions' models (a reload makes new ones).
  useEffect(() => {
    const models = mergeModels(doc.id);
    if (!eds || !models) return;
    for (const pane of PANES) eds[pane].setModel(models[pane]);
    return () => {
      for (const pane of PANES) eds[pane].setModel(null);
    };
  }, [eds, doc.id, file]);

  const layout = useMemo<MergeLayout | null>(() => {
    const models = mergeModels(doc.id);
    if (!models) return null;
    return alignMerge(view.chunks, view.ranges, [
      models.ours.getLineCount(),
      models.result.getLineCount(),
      models.theirs.getLineCount(),
    ]);
  }, [doc.id, view.chunks, view.ranges]);

  // Padding, so a chunk starts at the same height in all three versions. Made again only when
  // it changes (not with each key typed in the result).
  const zones = useMemo(
    () =>
      layout?.pads.map((pads, p) =>
        pads.map((pad) => {
          const chunk = pad.chunk === null ? null : view.chunks[pad.chunk];
          const state = pad.chunk === null ? null : view.states[pad.chunk];
          const pane = PANES[p] ?? 'result';
          return { ...pad, tone: chunk && state ? toneOf(pane, chunk, state) : null };
        }),
      ) ?? null,
    [layout, view.chunks, view.states],
  );
  const zonesKey = JSON.stringify(zones);
  useEffect(() => {
    const wanted = JSON.parse(zonesKey) as typeof zones;
    if (!eds || !wanted) return;
    const ids: Record<Pane, string[]> = { ours: [], result: [], theirs: [] };
    PANES.forEach((pane, p) => {
      eds[pane].changeViewZones((acc) => {
        for (const pad of wanted[p] ?? []) {
          const el = document.createElement('div');
          el.className = cn('tw-merge-pad', pad.tone && `tw-merge-${pad.tone}`);
          ids[pane].push(
            acc.addZone({ afterLineNumber: pad.after, heightInLines: pad.lines, domNode: el }),
          );
        }
      });
    });
    return () => {
      for (const pane of PANES) {
        eds[pane].changeViewZones((acc) => {
          for (const id of ids[pane]) acc.removeZone(id);
        });
      }
    };
  }, [eds, zonesKey]);

  // The chunks' colours.
  useEffect(() => {
    if (!eds || !api || !layout) return;
    const collections = PANES.map((pane) => {
      const decorations: MonacoEditor.IModelDeltaDecoration[] = [];
      view.chunks.forEach((chunk, i) => {
        const state = view.states[i];
        const range = pane === 'result' ? view.ranges[i] : chunk[pane];
        if (!state || !range || range.end <= range.start) return;
        const tone = toneOf(pane, chunk, state);
        if (tone === 'none') return;
        decorations.push({
          range: {
            startLineNumber: range.start + 1,
            startColumn: 1,
            endLineNumber: range.end,
            endColumn: 1,
          },
          options: {
            isWholeLine: true,
            className: `tw-merge-line tw-merge-${tone}`,
            linesDecorationsClassName: `tw-merge-bar tw-merge-${tone}`,
            overviewRuler: {
              color: themeColor(TONE_COLOR[tone]),
              position: api.editor.OverviewRulerLane.Full,
            },
          },
        });
      });
      return eds[pane].createDecorationsCollection(decorations);
    });
    return () => {
      for (const c of collections) c.clear();
    };
  }, [eds, api, layout, view.chunks, view.states, view.ranges]);

  // Scrolled together (one version at a time on phones: the next one shows where it was).
  useEffect(() => {
    if (!eds) return;
    let syncing = false;
    const subs = PANES.map((pane) =>
      eds[pane].onDidScrollChange((e) => {
        if (!e.scrollTopChanged) return;
        if (pane === 'result' || !compact) setScrollTop(e.scrollTop);
        if (syncing) return;
        syncing = true;
        for (const other of PANES) if (other !== pane) eds[other].setScrollTop(e.scrollTop);
        syncing = false;
      }),
    );
    return () => {
      for (const s of subs) s.dispose();
    };
  }, [eds, compact]);

  const goTo = useCallback(
    (dir: 1 | -1) => {
      if (!eds) return;
      const line = (eds.result.getPosition()?.lineNumber ?? 0) - 1;
      const i = nextConflict(view.ranges, view.states, dir === 1 ? line : line + 1, dir);
      const range = i === null ? null : view.ranges[i];
      if (!range) return;
      setShown('result');
      eds.result.setPosition({ lineNumber: range.start + 1, column: 1 });
      eds.result.revealLineInCenter(range.start + 1);
      eds.result.focus();
    },
    [eds, view.ranges, view.states],
  );

  // The first conflict, once the merge is shown.
  const opened = useRef<GitConflictFile | null>(null);
  useEffect(() => {
    if (!eds || opened.current === file) return;
    opened.current = file;
    const first = nextConflict(view.ranges, view.states, -1, 1);
    const range = first === null ? null : view.ranges[first];
    if (range) {
      eds.result.setPosition({ lineNumber: range.start + 1, column: 1 });
      eds.result.revealLineInCenter(range.start + 1);
    }
  }, [eds, file, view.ranges, view.states]);

  const oursLabel = labelOf(t('merge.yours'), file.oursName);
  const theirsLabel = labelOf(t('merge.theirs'), file.theirsName);
  const busy = view.busy;
  return (
    <div ref={root} className="flex h-full min-h-0 flex-col">
      <ViewerBar>
        <ToolButton label={t('merge.previous')} disabled={!view.pending} onClick={() => goTo(-1)}>
          <ArrowUp />
        </ToolButton>
        <ToolButton label={t('merge.next')} disabled={!view.pending} onClick={() => goTo(1)}>
          <ArrowDown />
        </ToolButton>
        <BarText>
          {view.pending === 0
            ? t('merge.allResolved')
            : t('merge.conflictsLeft', { count: view.pending })}
        </BarText>
        <ToolButton
          label={t('merge.resolveSimple')}
          disabled={!hasSimple(view)}
          onClick={() => resolveSimple(doc.id)}
        >
          <Wand2 />
        </ToolButton>
        <Gap />
        {target && compact ? (
          <DropdownMenu
            items={[
              {
                label: t('merge.acceptYours'),
                icon: <ChevronsRight />,
                disabled: busy,
                onSelect: () => void takeSide(target, 'ours'),
              },
              {
                label: t('merge.acceptTheirs'),
                icon: <ChevronsLeft />,
                disabled: busy,
                onSelect: () => void takeSide(target, 'theirs'),
              },
            ]}
            trigger={
              <button
                type="button"
                aria-label={t('merge.wholeFile')}
                className="text-muted hover:bg-text/[0.08] hover:text-text flex size-7 shrink-0 items-center justify-center rounded-md transition-colors [&>svg]:size-4"
              >
                <Ellipsis />
              </button>
            }
          />
        ) : target ? (
          <>
            <Button
              size="sm"
              variant="ghost"
              disabled={busy}
              onClick={() => void takeSide(target, 'ours')}
            >
              {t('merge.acceptYours')}
            </Button>
            <Button
              size="sm"
              variant="ghost"
              disabled={busy}
              onClick={() => void takeSide(target, 'theirs')}
            >
              {t('merge.acceptTheirs')}
            </Button>
          </>
        ) : null}
        <Button
          size="sm"
          variant="accent"
          className="ml-1"
          loading={busy}
          onClick={() => void applyMerge(doc.id)}
        >
          <Check className="size-4" />
          {t('merge.apply')}
        </Button>
      </ViewerBar>
      {compact ? (
        <div className="flex shrink-0 justify-center border-b border-[var(--border)] px-2 py-1.5">
          <Segmented
            ariaLabel={t('merge.versions')}
            value={shown}
            onChange={(v) => {
              setShown(v);
              eds?.[v].setScrollTop(eds.result.getScrollTop());
            }}
            options={[
              { value: 'ours', label: t('merge.yours') },
              { value: 'result', label: t('merge.result') },
              { value: 'theirs', label: t('merge.theirs') },
            ]}
          />
        </div>
      ) : (
        <div className="text-subtle flex shrink-0 border-b border-[var(--border)] text-[11.5px] font-medium">
          <span className="min-w-0 flex-1 truncate px-3 py-1" title={oursLabel}>
            {oursLabel}
          </span>
          <span className="w-13 shrink-0" />
          <span className="min-w-0 flex-1 truncate px-3 py-1">
            {t('merge.result')}
            {doc.dirty ? ` · ${t('editor.unsaved')}` : ''}
          </span>
          <span className="w-13 shrink-0" />
          <span className="min-w-0 flex-1 truncate px-3 py-1" title={theirsLabel}>
            {theirsLabel}
          </span>
        </div>
      )}
      <div className="relative flex min-h-0 flex-1">
        <EditorHost hostRef={oursHost} hidden={compact && shown !== 'ours'} label={oursLabel} />
        {!compact && layout ? (
          <Divider
            side="ours"
            docId={doc.id}
            view={view}
            layout={layout}
            metrics={metrics}
            scrollTop={scrollTop}
          />
        ) : null}
        {compact && shown === 'result' && layout ? (
          <Rail
            docId={doc.id}
            view={view}
            layout={layout}
            metrics={metrics}
            scrollTop={scrollTop}
          />
        ) : null}
        <EditorHost
          hostRef={resultHost}
          hidden={compact && shown !== 'result'}
          label={t('merge.result')}
        />
        {!compact && layout ? (
          <Divider
            side="theirs"
            docId={doc.id}
            view={view}
            layout={layout}
            metrics={metrics}
            scrollTop={scrollTop}
          />
        ) : null}
        <EditorHost
          hostRef={theirsHost}
          hidden={compact && shown !== 'theirs'}
          label={theirsLabel}
        />
        {!eds ? (
          <div className="absolute inset-0 flex items-center justify-center">
            <Spinner />
          </div>
        ) : null}
      </div>
    </div>
  );
}

function EditorHost({
  hostRef,
  hidden,
  label,
}: {
  hostRef: RefObject<HTMLDivElement | null>;
  hidden: boolean;
  label: string;
}) {
  return (
    <section aria-label={label} className={cn('relative min-w-0 flex-1', hidden && 'hidden')}>
      <div ref={hostRef} className="absolute inset-0 overflow-hidden" />
    </section>
  );
}

interface BandProps {
  docId: string;
  view: MergeView;
  layout: MergeLayout;
  metrics: { lineHeight: number; padTop: number };
  scrollTop: number;
}

/** Where chunk `i` is on screen, lined up. */
function bandOf(i: number, { layout, metrics, scrollTop }: BandProps) {
  const top = metrics.padTop + (layout.tops[i] ?? 0) * metrics.lineHeight - scrollTop;
  const height = Math.max(2, (layout.heights[i] ?? 0) * metrics.lineHeight);
  return { top, height };
}

/** The strip between yours (or theirs) and the result: each chunk's band and buttons. */
function Divider(props: BandProps & { side: MergeSide }) {
  const { t } = useTranslation();
  const { side, docId, view } = props;
  const towardResult = side === 'ours' ? <ChevronsRight /> : <ChevronsLeft />;
  return (
    <div className="bg-surface-1 relative w-13 shrink-0 overflow-hidden border-x border-[var(--border)]">
      {view.chunks.map((chunk, i) => {
        const state = view.states[i];
        if (!state) return null;
        const { top, height: h } = bandOf(i, props);
        const tone =
          sideTone(chunk, state, side) === 'none'
            ? resultTone(state)
            : sideTone(chunk, state, side);
        const buttons: ReactNode[] = [];
        if (state[side] === 'pending') {
          const otherTaken = state[side === 'ours' ? 'theirs' : 'ours'] === 'applied';
          const take = (
            <BandButton
              key="take"
              label={otherTaken ? t(`merge.append.${side}`) : t(`merge.accept.${side}`)}
              onClick={() => acceptChunk(docId, i, side)}
            >
              {towardResult}
            </BandButton>
          );
          const skip = (
            <BandButton
              key="skip"
              label={t(`merge.ignore.${side}`)}
              onClick={() => ignoreChunk(docId, i, side)}
            >
              <X />
            </BandButton>
          );
          buttons.push(...(side === 'ours' ? [skip, take] : [take, skip]));
        } else if (canRevert(chunk, state, side)) {
          buttons.push(
            <BandButton
              key="revert"
              label={t('merge.revert')}
              onClick={() => revertChunk(docId, i, side)}
            >
              <Undo2 />
            </BandButton>,
          );
        }
        return (
          <div
            key={i}
            className={cn('tw-merge-band absolute inset-x-0', `tw-merge-${tone}`)}
            style={{ top, height: h }}
          >
            {buttons.length ? (
              <div className="absolute inset-x-0 top-0 flex h-[18px] items-center justify-center gap-px">
                {buttons}
              </div>
            ) : null}
          </div>
        );
      })}
    </div>
  );
}

function BandButton({
  label,
  onClick,
  children,
}: {
  label: string;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <Tooltip content={label}>
      {/* As tall as a line (a band can be one line, right above the next chunk's), and 24px
          wide so the pointer still hits it easily. */}
      <button
        type="button"
        aria-label={label}
        onClick={onClick}
        className="text-muted hover:bg-text/[0.12] hover:text-text flex h-[18px] w-6 items-center justify-center rounded transition-colors [&>svg]:size-3.5"
      >
        {children}
      </button>
    </Tooltip>
  );
}

/** On phones: beside the result, each chunk's actions in a menu. */
function Rail(props: BandProps) {
  const { t } = useTranslation();
  const { docId, view } = props;
  return (
    <div className="bg-surface-1 relative w-9 shrink-0 overflow-hidden border-r border-[var(--border)]">
      {view.chunks.map((chunk, i) => {
        const state = view.states[i];
        if (!state) return null;
        const items: MenuItemDef[] = [];
        for (const side of ['ours', 'theirs'] as const) {
          if (state[side] === 'pending') {
            const otherTaken = state[side === 'ours' ? 'theirs' : 'ours'] === 'applied';
            items.push(
              {
                label: otherTaken ? t(`merge.append.${side}`) : t(`merge.accept.${side}`),
                icon: side === 'ours' ? <ChevronsRight /> : <ChevronsLeft />,
                onSelect: () => acceptChunk(docId, i, side),
              },
              {
                label: t(`merge.ignore.${side}`),
                icon: <X />,
                onSelect: () => ignoreChunk(docId, i, side),
              },
            );
          } else if (canRevert(chunk, state, side)) {
            items.push({
              label: t('merge.revert'),
              icon: <Undo2 />,
              onSelect: () => revertChunk(docId, i, side),
            });
          }
        }
        if (items.length === 0) return null;
        const { top, height } = bandOf(i, props);
        return (
          <div
            key={i}
            className={cn('tw-merge-band absolute inset-x-0', `tw-merge-${resultTone(state)}`)}
            style={{ top, height }}
          >
            <DropdownMenu
              align="start"
              items={items}
              trigger={
                <button
                  type="button"
                  aria-label={t('merge.chunkActions')}
                  className="text-muted hover:text-text mx-auto flex size-9 items-center justify-center [&>svg]:size-4"
                >
                  <Ellipsis />
                </button>
              }
            />
          </div>
        );
      })}
    </div>
  );
}

/** Conflicts where a side has no file (each has its own explanation). */
const ONE_SIDED = new Set([
  'deletedByUs',
  'deletedByThem',
  'addedByUs',
  'addedByThem',
  'bothDeleted',
]);

/** A file that is not text on both sides, or deleted on one: which side to keep. */
function SideChoice({
  doc,
  view,
  file,
}: {
  doc: EditorDoc;
  view: MergeView;
  file: GitConflictFile;
}) {
  const { t } = useTranslation();
  const target = doc.merge;
  const choices: { how: GitResolution; label: string; icon: ReactNode; danger?: boolean }[] = [];
  if (file.ours)
    choices.push({ how: 'ours', label: t('merge.keepYours'), icon: <ChevronsRight /> });
  if (file.theirs)
    choices.push({ how: 'theirs', label: t('merge.keepTheirs'), icon: <ChevronsLeft /> });
  choices.push({ how: 'delete', label: t('merge.take.delete'), icon: <Trash2 />, danger: true });
  const names = [
    labelOf(t('merge.yours'), file.oursName),
    labelOf(t('merge.theirs'), file.theirsName),
  ];
  return (
    <div className="flex h-full items-center justify-center overflow-auto p-6">
      <EmptyState
        icon={<GitMerge />}
        title={t(`merge.choice.${ONE_SIDED.has(file.kind) ? file.kind : 'binary'}`, {
          theirs: file.theirsName ?? t('merge.theirs'),
        })}
        description={
          <span className="flex flex-col gap-0.5">
            {file.ours && file.theirs ? <span>{t('merge.choice.binaryBody')}</span> : null}
            {names.map((n) => (
              <span key={n} className="text-subtle truncate">
                {n}
              </span>
            ))}
          </span>
        }
        action={
          target ? (
            <div className="flex flex-wrap justify-center gap-2">
              {choices.map((c) => (
                <Button
                  key={c.how}
                  variant={c.danger ? 'outline' : 'secondary'}
                  disabled={view.busy}
                  onClick={() => void takeSide(target, c.how)}
                  className={c.danger ? 'text-danger' : undefined}
                >
                  {c.icon}
                  {c.label}
                </Button>
              ))}
            </div>
          ) : null
        }
      />
    </div>
  );
}
