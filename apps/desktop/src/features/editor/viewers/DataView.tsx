// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * JSON, JSON Lines and YAML files in the text editor with a data tree: the source, the tree, or
 * both side by side. The tree follows the text as it is edited (and keeps the last version that
 * parsed, under an error banner with the line and column, while it does not), shows each value
 * coloured by type and the size of objects and lists, filters by key and value, copies a node's
 * path (JSONPath or jq) or value, and reveals a node's place in the text. Only the rows on screen
 * are rendered, so large files stay smooth.
 */
import {
  AlertTriangle,
  ChevronRight,
  ChevronsDownUp,
  ChevronsUpDown,
  Columns2,
  Copy,
  ListTree,
  LocateFixed,
  MoreHorizontal,
  PenLine,
  Search,
  Wand2,
} from 'lucide-react';
import type { editor as MonacoEditor } from 'monaco-editor';
import {
  useCallback,
  useDeferredValue,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from 'react';
import { useTranslation } from 'react-i18next';
import { create } from 'zustand';

import { Segmented } from '@/components/ui/controls';
import { Input } from '@/components/ui/input';
import { ContextMenu, DropdownMenu, type MenuItemDef } from '@/components/ui/overlay';
import { cn } from '@/lib/cn';
import { useBreakpoint } from '@/lib/platform';

import { copyText } from '../../files/actions';
import { CodeEditor } from '../CodeEditor';
import { DATA_COMMAND_LABELS, dataCommandsFor, runDataCommand } from '../dataCommands';
import { modelOf } from '../documents';
import type { DataFlavour } from '../fileTypes';
import type { EditorDoc } from '../store';
import { rememberViewMode, useRememberedViewMode } from '../viewModes';
import { BarText, Gap, ToolButton } from './common';
import { parseData } from './data';
import {
  copyValueText,
  defaultDepth,
  findMatches,
  flatten,
  isOpen,
  jqPath,
  jsonPath,
  keysOf,
  scalarText,
  type DataNode,
  type Expansion,
  type Match,
  type Row,
} from './dataTree';

export type DataMode = 'editor' | 'split' | 'tree';

const DATA_MODES: readonly DataMode[] = ['editor', 'split', 'tree'];

/** The mode of each data document (until it is closed). */
const useModes = create<{ byDoc: Record<string, DataMode> }>()(() => ({ byDoc: {} }));

/** Shows `doc` as source, split or tree; files of its type open that way from now on. */
export function setDataMode(doc: Pick<EditorDoc, 'id' | 'name'>, mode: DataMode): void {
  useModes.setState((s) => ({ byDoc: { ...s.byDoc, [doc.id]: mode } }));
  void rememberViewMode('data', doc.name, mode);
}

const ROW = 24;
const OVERSCAN = 12;

type Ed = MonacoEditor.IStandaloneCodeEditor;

interface ParseError {
  message: string;
  line: number;
  column: number;
  offset: number;
}

interface Parsed {
  root: DataNode | null;
  error: ParseError | null;
}

function toParseError(e: unknown): ParseError {
  const x = e as Partial<ParseError> | null;
  return {
    message: x?.message ?? String(e),
    line: x?.line ?? 1,
    column: x?.column ?? 1,
    offset: x?.offset ?? 0,
  };
}

/** The tree of document `docId`, parsed again (debounced) as it changes, while `active`. */
function useParsed(doc: EditorDoc, flavour: DataFlavour, active: boolean): Parsed {
  const [parsed, setParsed] = useState<Parsed>({ root: null, error: null });
  const ready = doc.state === 'ready';
  useEffect(() => {
    const model = modelOf(doc.id);
    if (!active || !ready || !model) return;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let seq = 0;
    let cancelled = false;
    const run = () => {
      const n = ++seq;
      parseData(model.getValue(), flavour).then(
        (root) => {
          if (!cancelled && n === seq) setParsed({ root, error: null });
        },
        (e: unknown) => {
          // The last version that parsed stays.
          if (!cancelled && n === seq) setParsed((p) => ({ root: p.root, error: toParseError(e) }));
        },
      );
    };
    run();
    const sub = model.onDidChangeContent(() => {
      if (timer) clearTimeout(timer);
      // Larger documents wait longer for typing to pause.
      timer = setTimeout(run, Math.min(1500, 200 + model.getValueLength() / 5000));
    });
    return () => {
      cancelled = true;
      sub.dispose();
      if (timer) clearTimeout(timer);
    };
  }, [doc.id, ready, active, flavour]);
  return parsed;
}

/** `text` with the parts that contain `query` marked. */
function Highlight({ text, query }: { text: string; query: string }) {
  if (!query) return <>{text}</>;
  const lower = text.toLowerCase();
  const parts: ReactNode[] = [];
  let at = 0;
  for (let i = lower.indexOf(query); i !== -1; i = lower.indexOf(query, at)) {
    parts.push(text.slice(at, i));
    parts.push(
      <mark key={i} className="bg-warning-soft text-text rounded-[3px]">
        {text.slice(i, i + query.length)}
      </mark>,
    );
    at = i + query.length;
    if (parts.length > 40) break;
  }
  parts.push(text.slice(at));
  return <>{parts}</>;
}

const VALUE_TONE: Record<DataNode['kind'], string> = {
  string: 'text-success',
  number: 'text-info',
  boolean: 'text-warning',
  null: 'text-subtle italic',
  alias: 'text-accent-text italic',
  object: 'text-subtle',
  array: 'text-subtle',
};

/** A scalar as shown in its row (strings quoted, long ones cut). */
function shownValue(node: DataNode): string {
  if (node.kind === 'string') {
    const s = String(node.value ?? '');
    return JSON.stringify(s.length > 400 ? `${s.slice(0, 400)}…` : s);
  }
  return scalarText(node);
}

interface TreeProps {
  root: DataNode;
  /** The filter, lower case, and what it matches. */
  query: string;
  match: Match | null;
  expansion: Expansion;
  onExpansion: (e: Expansion) => void;
  /** Reveals a node in the text (`focus`: the editor takes focus). */
  onReveal: (node: DataNode, focus: boolean) => void;
  stale: boolean;
  label: string;
}

function DataTree({
  root,
  query: q,
  match,
  expansion,
  onExpansion,
  onReveal,
  stale,
  label,
}: TreeProps) {
  const { t } = useTranslation();
  const [selected, setSelected] = useState<string | null>(null);
  const [scroll, setScroll] = useState(0);
  const [height, setHeight] = useState(400);
  const box = useRef<HTMLDivElement>(null);
  const focusSelected = useRef(false);

  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setHeight(el.clientHeight));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const depth = useMemo(() => defaultDepth(root), [root]);
  const rows = useMemo(
    () => flatten(root, (id, d) => isOpen(expansion, id, d, depth), match),
    [root, expansion, depth, match],
  );
  const index = useMemo(() => rows.findIndex((r) => r.id === selected), [rows, selected]);
  const current = rows[index] ?? null;

  // Keyboard moves keep the focus on the selected row (rendered once it is scrolled to).
  useEffect(() => {
    if (!focusSelected.current) return;
    focusSelected.current = false;
    box.current?.querySelector<HTMLElement>('[role="treeitem"][aria-selected="true"]')?.focus({
      preventScroll: true,
    });
  }, [selected, rows]);

  const toggle = (row: Row) => {
    const toggled = new Set(expansion.toggled);
    if (toggled.has(row.id)) toggled.delete(row.id);
    else toggled.add(row.id);
    onExpansion({ base: expansion.base, toggled });
  };

  const select = (i: number) => {
    const row = rows[Math.max(0, Math.min(rows.length - 1, i))];
    if (!row) return;
    setSelected(row.id);
    focusSelected.current = true;
    const el = box.current;
    if (!el) return;
    const top = rows.indexOf(row) * ROW;
    if (top < el.scrollTop) el.scrollTop = top;
    else if (top + ROW > el.scrollTop + el.clientHeight) el.scrollTop = top + ROW - el.clientHeight;
  };

  const onKey = (e: KeyboardEvent, row: Row) => {
    const i = rows.indexOf(row);
    const page = Math.max(1, Math.floor(height / ROW) - 1);
    const keys: Record<string, () => void> = {
      ArrowDown: () => select(i + 1),
      ArrowUp: () => select(i - 1),
      PageDown: () => select(i + page),
      PageUp: () => select(i - page),
      Home: () => select(0),
      End: () => select(rows.length - 1),
      ArrowRight: () => {
        if (row.node.children?.length && !row.open) toggle(row);
        else if (row.open) select(i + 1);
      },
      ArrowLeft: () => {
        if (row.open && row.depth > 0) toggle(row);
        else if (row.parent) select(rows.indexOf(row.parent));
      },
      Enter: () => onReveal(row.node, true),
    };
    const run = keys[e.key];
    if (!run) return;
    e.preventDefault();
    e.stopPropagation();
    run();
  };

  const menu = (row: Row): MenuItemDef[] => {
    const keys = keysOf(row);
    return [
      {
        label: t('data.copyJsonPath', { path: jsonPath(keys) }),
        icon: <Copy />,
        onSelect: () => void copyText(jsonPath(keys)),
      },
      {
        label: t('data.copyJqPath', { path: jqPath(keys) }),
        icon: <Copy />,
        onSelect: () => void copyText(jqPath(keys)),
      },
      {
        label: t('data.copyValue'),
        icon: <Copy />,
        onSelect: () => void copyText(copyValueText(row.node)),
      },
      { separator: true },
      {
        label: t('data.reveal'),
        icon: <LocateFixed />,
        onSelect: () => onReveal(row.node, true),
      },
    ];
  };

  const first = Math.max(0, Math.floor(scroll / ROW) - OVERSCAN);
  const last = Math.min(rows.length, Math.ceil((scroll + height) / ROW) + OVERSCAN);
  const focusable = current ?? rows[0];

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div
        ref={box}
        role="tree"
        aria-label={label}
        aria-busy={stale || undefined}
        onScroll={(e) => setScroll(e.currentTarget.scrollTop)}
        className={cn(
          'relative min-h-0 flex-1 overflow-auto font-mono text-[12.5px]',
          stale && 'opacity-60',
        )}
      >
        {rows.length === 0 ? (
          <p className="text-subtle p-4 font-sans text-[13px]">{t('data.noMatches')}</p>
        ) : null}
        <div className="relative min-w-max" style={{ height: rows.length * ROW }}>
          {rows.slice(first, last).map((row, k) => {
            const n = row.node;
            const container = Boolean(n.children);
            const count = n.children?.length ?? 0;
            const isSelected = row.id === selected;
            return (
              <ContextMenu key={row.id} items={menu(row)}>
                <div
                  role="treeitem"
                  aria-level={row.depth + 1}
                  aria-expanded={container && count > 0 ? row.open : undefined}
                  aria-selected={isSelected}
                  tabIndex={row === focusable ? 0 : -1}
                  data-path={jsonPath(keysOf(row))}
                  onClick={(e) => {
                    setSelected(row.id);
                    if ((e.target as HTMLElement).closest('[data-chevron]')) toggle(row);
                    else onReveal(n, false);
                  }}
                  onDoubleClick={() => {
                    if (container) toggle(row);
                  }}
                  onKeyDown={(e) => onKey(e, row)}
                  className={cn(
                    'group absolute right-0 left-0 flex cursor-default items-center gap-1 pr-2 whitespace-pre outline-none',
                    isSelected
                      ? 'bg-accent-soft focus-visible:ring-accent focus-visible:ring-1 focus-visible:ring-inset'
                      : 'hover:bg-text/[0.05]',
                    match?.hits.has(n) && !isSelected && 'bg-warning-soft/40',
                  )}
                  style={{ top: (first + k) * ROW, height: ROW, paddingLeft: 6 + row.depth * 16 }}
                >
                  {container && count > 0 ? (
                    <span
                      aria-hidden
                      data-chevron
                      className="text-subtle hover:text-text flex size-4 shrink-0 items-center justify-center"
                    >
                      <ChevronRight
                        className={cn('size-3.5 transition-transform', row.open && 'rotate-90')}
                      />
                    </span>
                  ) : (
                    <span className="size-4 shrink-0" />
                  )}
                  <span className="mr-1 shrink-0">
                    {n.key === null ? (
                      <span className="text-subtle font-sans font-semibold">{t('data.root')}</span>
                    ) : typeof n.key === 'number' ? (
                      <span className="text-subtle">{n.key}</span>
                    ) : (
                      <span className="text-accent-text">
                        <Highlight text={n.key} query={q} />
                      </span>
                    )}
                    {n.key === null ? null : <span className="text-subtle">:</span>}
                  </span>
                  {container ? (
                    <span className="text-subtle font-sans text-[12px]">
                      {n.kind === 'object' ? '{…}' : '[…]'}{' '}
                      {n.kind === 'object' ? t('data.keys', { count }) : t('data.items', { count })}
                    </span>
                  ) : (
                    <span
                      className={cn('max-w-[60ch] truncate', VALUE_TONE[n.kind])}
                      title={n.kind === 'string' ? String(n.value).slice(0, 2000) : undefined}
                    >
                      <Highlight text={shownValue(n)} query={q} />
                    </span>
                  )}
                  <span className="min-w-4 flex-1" />
                  <span className="opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100">
                    <DropdownMenu
                      items={menu(row)}
                      trigger={
                        <button
                          type="button"
                          tabIndex={-1}
                          aria-label={t('data.nodeActions')}
                          onClick={(e) => e.stopPropagation()}
                          className="text-muted hover:bg-text/[0.1] hover:text-text flex size-5 items-center justify-center rounded"
                        >
                          <MoreHorizontal className="size-3.5" />
                        </button>
                      }
                    />
                  </span>
                </div>
              </ContextMenu>
            );
          })}
        </div>
      </div>
      {current ? (
        <div className="text-subtle flex h-7 shrink-0 items-center gap-3 overflow-hidden border-t border-[var(--border)] px-3 font-mono text-[12px] whitespace-nowrap">
          <span data-testid="data-path" className="text-text truncate">
            {jsonPath(keysOf(current))}
          </span>
          <span className="truncate">{jqPath(keysOf(current))}</span>
        </div>
      ) : null}
    </div>
  );
}

const ALL_OPEN: Expansion = { base: 'all', toggled: new Set() };
const ALL_CLOSED: Expansion = { base: 'none', toggled: new Set() };
const DEFAULT: Expansion = { base: 'default', toggled: new Set() };

export function DataView({
  paneId,
  doc,
  visible,
  flavour,
  leading,
}: {
  paneId: string;
  doc: EditorDoc;
  visible: boolean;
  flavour: DataFlavour;
  /** Shown first in the toolbar (the notebook view's switch). */
  leading?: ReactNode;
}) {
  const { t } = useTranslation();
  const compact = useBreakpoint() === 'phone';
  const stored = useModes((s) => s.byDoc[doc.id]);
  const remembered = useRememberedViewMode('data', doc.name, DATA_MODES);
  const chosen = stored ?? remembered ?? 'editor';
  const mode = chosen === 'split' && compact ? 'tree' : chosen;
  const { id, name } = doc;
  const setMode = useCallback((m: DataMode) => setDataMode({ id, name }, m), [id, name]);
  const [ed, setEd] = useState<Ed | null>(null);
  const onEditor = useCallback((e: Ed | null) => setEd(e), []);
  const [filter, setFilter] = useState('');
  const query = useDeferredValue(filter);
  const [expansion, setExpansion] = useState<Expansion>(DEFAULT);
  const showTree = mode !== 'editor';
  const { root, error } = useParsed(doc, flavour, showTree);
  const q = query.trim().toLowerCase();
  const match = useMemo(() => (root && q ? findMatches(root, q) : null), [root, q]);

  // Mod+Shift+V in this group: source, split, tree.
  useEffect(() => {
    const on = (e: Event) => {
      if ((e as CustomEvent<string>).detail !== paneId) return;
      setMode(
        mode === 'editor' ? (compact ? 'tree' : 'split') : mode === 'split' ? 'tree' : 'editor',
      );
    };
    window.addEventListener('termwire:markdown-preview', on);
    return () => window.removeEventListener('termwire:markdown-preview', on);
  }, [paneId, mode, setMode, compact]);

  /** Selects `[start, end)` of the text in the editor (shown first if only the tree is). */
  const revealRange = (start: number, end: number, focus: boolean) => {
    const model = modelOf(doc.id);
    if (!model) return;
    const go = () => {
      if (ed?.getModel() !== model) return;
      const a = model.getPositionAt(start);
      const b = model.getPositionAt(end);
      ed.setSelection({
        startLineNumber: a.lineNumber,
        startColumn: a.column,
        endLineNumber: b.lineNumber,
        endColumn: b.column,
      });
      ed.revealRangeInCenterIfOutsideViewport({
        startLineNumber: a.lineNumber,
        startColumn: a.column,
        endLineNumber: a.lineNumber,
        endColumn: a.column,
      });
      if (focus) ed.focus();
    };
    if (mode === 'tree') {
      if (!focus) return;
      setMode(compact ? 'editor' : 'split');
      window.setTimeout(go, 30);
    } else {
      go();
    }
  };

  const onReveal = (node: DataNode, focus: boolean) => {
    // Containers: the cursor at their key (or start); scalars: the value selected.
    if (node.children) revealRange(node.keyStart ?? node.start, node.keyStart ?? node.start, focus);
    else revealRange(node.start, node.end, focus);
  };

  const commands = dataCommandsFor(flavour);

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex h-9 shrink-0 [scrollbar-width:none] items-center gap-1 overflow-x-auto border-b border-[var(--border)] px-2">
        {leading}
        <Segmented<DataMode>
          value={mode}
          onChange={setMode}
          ariaLabel={t('data.mode')}
          className="shrink-0 p-0.5 [&>button]:h-6 [&>button]:px-2.5 [&>button]:text-[12px]"
          options={[
            { value: 'editor', icon: <PenLine />, label: t('markdown.source') },
            ...(compact
              ? []
              : [{ value: 'split' as const, icon: <Columns2 />, label: t('markdown.split') }]),
            { value: 'tree', icon: <ListTree />, label: t('data.tree') },
          ]}
        />
        {showTree ? (
          <>
            <div className="relative ml-1 w-56 shrink-0">
              <Search className="text-subtle absolute top-1/2 left-2 size-3.5 -translate-y-1/2" />
              <Input
                aria-label={t('data.filter')}
                placeholder={t('data.filter')}
                value={filter}
                onChange={(e) => setFilter(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Escape') setFilter('');
                }}
                className="h-7 pl-7 text-[12.5px]"
              />
            </div>
            <ToolButton label={t('data.expandAll')} onClick={() => setExpansion(ALL_OPEN)}>
              <ChevronsUpDown />
            </ToolButton>
            <ToolButton label={t('data.collapseAll')} onClick={() => setExpansion(ALL_CLOSED)}>
              <ChevronsDownUp />
            </ToolButton>
          </>
        ) : null}
        <Gap />
        {showTree && match ? (
          <BarText>{t('data.matches', { count: match.hits.size })}</BarText>
        ) : null}
        {!doc.readOnly ? (
          <DropdownMenu
            items={commands.map((c) => ({
              label: t(DATA_COMMAND_LABELS[c]),
              onSelect: () => void runDataCommand(doc.id, flavour, c, ed),
            }))}
            trigger={
              <button
                type="button"
                aria-label={t('data.commands')}
                className="text-muted hover:bg-text/[0.08] hover:text-text flex size-7 shrink-0 items-center justify-center rounded-md transition-colors"
              >
                <Wand2 className="size-4" />
              </button>
            }
          />
        ) : null}
      </div>
      <div className="flex min-h-0 flex-1">
        <div className={cn('min-w-0 flex-1', mode === 'tree' && 'hidden')}>
          <CodeEditor paneId={paneId} docId={doc.id} visible={visible} onEditor={onEditor} />
        </div>
        {showTree ? (
          <div
            className={cn(
              'bg-surface-1 flex min-w-0 flex-1 flex-col',
              mode === 'split' && 'border-l border-[var(--border)]',
            )}
          >
            {error ? (
              <div
                role="alert"
                className="bg-danger-soft text-text flex shrink-0 items-center gap-2 border-b border-[var(--border)] px-3 py-1.5 text-[12.5px]"
              >
                <AlertTriangle className="text-danger size-4 shrink-0" />
                <span className="min-w-0 flex-1">
                  {t('data.parseError', {
                    line: error.line,
                    column: error.column,
                    error: error.message,
                  })}
                </span>
                <button
                  type="button"
                  onClick={() => revealRange(error.offset, error.offset, true)}
                  className="text-accent-text shrink-0 font-semibold hover:underline"
                >
                  {t('data.goToError')}
                </button>
              </div>
            ) : null}
            {root ? (
              <div className="min-h-0 flex-1">
                <DataTree
                  root={root}
                  query={q}
                  match={match}
                  expansion={expansion}
                  onExpansion={setExpansion}
                  onReveal={onReveal}
                  stale={Boolean(error)}
                  label={t('data.treeOf', { name: doc.name })}
                />
              </div>
            ) : null}
          </div>
        ) : null}
      </div>
    </div>
  );
}
