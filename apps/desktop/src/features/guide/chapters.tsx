// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * What each guide chapter shows besides its text: an icon, a place to try it, a docs page and,
 * for some, a control to set it up right there.
 */
import {
  FileText,
  Keyboard,
  Layers,
  RefreshCw,
  Rows3,
  Server,
  ShieldCheck,
  Smartphone,
  Sparkles,
  Zap,
} from 'lucide-react';
import { Fragment, type ComponentType, type ReactNode } from 'react';

import { useApp } from '@/stores/app';

import { QuickTerminalSetup } from '../quick/QuickTerminalCard';
import { openSettings } from '../settings/open';
import type { GuideChapter } from './store';

export const CHAPTER_ICON: Record<GuideChapter, ReactNode> = {
  welcome: <Sparkles />,
  vault: <ShieldCheck />,
  connect: <Server />,
  devices: <Smartphone />,
  sync: <RefreshCw />,
  files: <FileText />,
  background: <Layers />,
  blocks: <Rows3 />,
  quick: <Zap />,
  shortcuts: <Keyboard />,
};

/** "Show me" for a chapter: where in the app to try what it describes. */
export const CHAPTER_ACTION: Partial<Record<GuideChapter, () => void>> = {
  vault: () => openSettings('security'),
  connect: () => useApp.getState().setSection('hosts'),
  devices: () => openSettings('sync'),
  sync: () => openSettings('sync'),
  quick: () => openSettings('terminal', 'quick-terminal'),
  // Once the guide has closed and given the focus back.
  shortcuts: () => setTimeout(() => useApp.getState().setPaletteOpen(true), 150),
};

const DOCS = 'https://termwire.niessen.dev';

/** The page of the online docs that tells more about a chapter. */
export const CHAPTER_DOCS: Record<GuideChapter, string> = {
  welcome: `${DOCS}/basics/`,
  vault: `${DOCS}/basics/vault`,
  connect: `${DOCS}/basics/connect`,
  devices: `${DOCS}/basics/devices`,
  sync: `${DOCS}/basics/devices#keeping-devices-in-step`,
  files: `${DOCS}/basics/terminal#edit-files-with-tw`,
  background: `${DOCS}/basics/terminal#run-things-in-the-background`,
  blocks: `${DOCS}/basics/terminal#commands-become-blocks`,
  quick: `${DOCS}/guide/quick-terminal`,
  shortcuts: `${DOCS}/basics/tips`,
};

/** Set it up right in the guide: shown under a chapter's points. */
export const CHAPTER_EXTRA: Partial<Record<GuideChapter, ComponentType>> = {
  quick: QuickTerminalSetup,
};

/**
 * Light markup for the guide's texts: `code` for what you type and **bold** for what you click.
 * Translations keep the marks, so the text needs no HTML.
 */
export function rich(text: string): ReactNode {
  return text.split(/(`[^`]+`|\*\*[^*]+\*\*)/).map((part, i) => {
    const key = `${String(i)}-${part}`;
    if (part.startsWith('`') && part.endsWith('`') && part.length > 2)
      return (
        <code
          key={key}
          className="bg-text/[0.07] text-text rounded-[5px] px-1 py-px font-mono text-[0.92em] whitespace-nowrap"
        >
          {part.slice(1, -1)}
        </code>
      );
    if (part.startsWith('**') && part.endsWith('**') && part.length > 4)
      return (
        <strong key={key} className="text-text font-semibold">
          {part.slice(2, -2)}
        </strong>
      );
    return <Fragment key={key}>{part}</Fragment>;
  });
}
