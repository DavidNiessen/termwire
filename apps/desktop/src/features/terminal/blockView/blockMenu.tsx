// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * The menu of a command block, after Warp's: opened by right-clicking a block, its `⋮`
 * button, or (classic rendering) its exit-status badge.
 */
import {
  ArrowDownToLine,
  ArrowUpToLine,
  Bookmark,
  BookmarkCheck,
  ChevronsDownUp,
  ChevronsUpDown,
  ClipboardCopy,
  ClipboardPaste,
  Columns2,
  Copy,
  Eraser,
  FileText,
  Filter,
  FolderOpen,
  GitBranch,
  Maximize2,
  Rows2,
  RotateCw,
  Save,
  Search,
  Sparkles,
  TerminalSquare,
  Wand2,
  X,
} from 'lucide-react';
import type { TFunction } from 'i18next';

import type { MenuItemDef } from '@/components/ui/overlay';

import { blockText, type Block } from '../blocks';

/** What the menu shows of a command: a live block, or a card of block rendering. */
export type BlockInfo = Pick<Block, 'id' | 'command' | 'cwd' | 'exit' | 'startedAt' | 'finishedAt'>;

/** Where the block menu was opened, and for which block. */
export interface BlockMenuState {
  /** Client coordinates. */
  x: number;
  y: number;
  block: BlockInfo;
  /** The block's output (read when an action needs it). */
  output: () => string;
  /** Its prompt without the command line. */
  prompt: () => string;
  /** The git branch (or commit) it ran on, if known. */
  branch: string | null;
  /** Its card in block rendering (`null`: a block in the terminal, classic rendering). */
  card: number | null;
  /** Text selected when the menu opened (a right-click over a selection). */
  selection: string;
}

/** What the menu needs from the terminal. */
export interface BlockMenuEnv {
  t: TFunction;
  /** The shortcut of an action, as shown in menus. */
  shortcut: (id: string) => string | undefined;
  aiEnabled: boolean;
  agentsEnabled: boolean;
  /** The terminal is a pane of a split tab. */
  inSplit: boolean;
  folded: boolean;
  filtering: boolean;
  bookmarked: boolean;
  copy: (text: string) => void;
  copyMarkdown: () => void;
  paste: () => void;
  saveSnippet: () => void;
  /** Opens `text` in a new editor document. */
  openInEditor: (text: string) => void;
  fix: () => void;
  agentPrompt: () => void;
  find: () => void;
  toggleFilter: () => void;
  toggleBookmark: () => void;
  scrollTop: () => void;
  scrollBottom: () => void;
  toggleFold: () => void;
  rerun: () => void;
  clear: () => void;
  split: (side: 'left' | 'right' | 'top' | 'bottom') => void;
  maximize: () => void;
  closePane: () => void;
}

export function blockMenuItems(m: BlockMenuState, env: BlockMenuEnv): MenuItemDef[] {
  const { t } = env;
  const b = m.block;
  const failed = b.exit !== null && b.exit !== 0;
  const isCard = m.card !== null;
  const items: MenuItemDef[] = [
    {
      label: t('terminal.blockMenu.copy'),
      icon: <Copy />,
      shortcut: env.shortcut('copy'),
      // The selected text, else the whole block.
      onSelect: () => env.copy(m.selection || blockText(b.command, m.output())),
    },
    {
      label: t('terminal.blockMenu.copyCommand'),
      icon: <TerminalSquare />,
      disabled: !b.command,
      onSelect: () => env.copy(b.command),
    },
    {
      label: t('terminal.blockMenu.copyOutput'),
      icon: <Copy />,
      onSelect: () => env.copy(m.output()),
    },
    {
      label: t('terminal.blockMenu.copyPrompt'),
      icon: <Copy />,
      onSelect: () => env.copy(m.prompt()),
    },
    {
      label: t('terminal.blockMenu.copyCwd'),
      icon: <FolderOpen />,
      disabled: !b.cwd,
      onSelect: () => env.copy(b.cwd ?? ''),
    },
    {
      label: t('terminal.blockMenu.copyBranch'),
      icon: <GitBranch />,
      disabled: !m.branch,
      onSelect: () => env.copy(m.branch ?? ''),
    },
    {
      label: t('terminal.blockMenu.paste'),
      icon: <ClipboardPaste />,
      shortcut: env.shortcut('paste'),
      onSelect: env.paste,
    },
    { separator: true },
    {
      label: t('terminal.blockMenu.copyMarkdown'),
      icon: <ClipboardCopy />,
      onSelect: env.copyMarkdown,
    },
    {
      label: t('terminal.blockMenu.saveSnippet'),
      icon: <Save />,
      disabled: !b.command,
      onSelect: env.saveSnippet,
    },
    {
      label: t('terminal.blockMenu.openInEditor'),
      icon: <FileText />,
      // The selected text, else the block's output.
      onSelect: () => env.openInEditor(m.selection || m.output()),
    },
  ];
  if ((env.aiEnabled && failed) || env.agentsEnabled) items.push({ separator: true });
  if (env.aiEnabled && failed) {
    items.push({ label: t('terminal.block.fix'), icon: <Wand2 />, onSelect: env.fix });
  }
  if (env.agentsEnabled) {
    items.push({
      label: t('terminal.block.explain'),
      icon: <Sparkles />,
      onSelect: env.agentPrompt,
    });
  }
  items.push(
    { separator: true },
    {
      label: t('terminal.blockMenu.find'),
      icon: <Search />,
      disabled: !isCard,
      onSelect: env.find,
    },
    {
      label: env.filtering ? t('terminal.blockMenu.filterOff') : t('terminal.blockMenu.filter'),
      icon: <Filter />,
      disabled: !isCard,
      onSelect: env.toggleFilter,
    },
    {
      label: env.bookmarked ? t('terminal.blockMenu.unbookmark') : t('terminal.blockMenu.bookmark'),
      icon: env.bookmarked ? <BookmarkCheck /> : <Bookmark />,
      shortcut: env.shortcut('bookmarkBlock'),
      disabled: !isCard,
      onSelect: env.toggleBookmark,
    },
    { separator: true },
    {
      label: t('terminal.blockMenu.scrollTop'),
      icon: <ArrowUpToLine />,
      onSelect: env.scrollTop,
    },
    {
      label: t('terminal.blockMenu.scrollBottom'),
      icon: <ArrowDownToLine />,
      onSelect: env.scrollBottom,
    },
    {
      label: env.folded ? t('terminal.blockMenu.expand') : t('terminal.blockMenu.collapse'),
      icon: env.folded ? <ChevronsUpDown /> : <ChevronsDownUp />,
      disabled: !isCard,
      onSelect: env.toggleFold,
    },
    {
      label: t('terminal.block.rerun'),
      icon: <RotateCw />,
      disabled: !b.command,
      onSelect: env.rerun,
    },
    { separator: true },
    {
      label: t('terminal.blockMenu.clear'),
      icon: <Eraser />,
      shortcut: env.shortcut('clear'),
      onSelect: env.clear,
    },
    { separator: true },
    {
      label: t('terminal.blockMenu.splitRight'),
      icon: <Columns2 />,
      shortcut: env.shortcut('splitRight'),
      onSelect: () => env.split('right'),
    },
    {
      label: t('terminal.blockMenu.splitLeft'),
      icon: <Columns2 />,
      onSelect: () => env.split('left'),
    },
    {
      label: t('terminal.blockMenu.splitDown'),
      icon: <Rows2 />,
      shortcut: env.shortcut('splitDown'),
      onSelect: () => env.split('bottom'),
    },
    {
      label: t('terminal.blockMenu.splitUp'),
      icon: <Rows2 />,
      onSelect: () => env.split('top'),
    },
    {
      label: t('terminal.blockMenu.maximize'),
      icon: <Maximize2 />,
      shortcut: env.shortcut('zoomPane'),
      disabled: !env.inSplit,
      onSelect: env.maximize,
    },
    {
      label: t('terminal.blockMenu.closePane'),
      icon: <X />,
      shortcut: env.shortcut('closeTab'),
      onSelect: env.closePane,
    },
  );
  return items;
}
