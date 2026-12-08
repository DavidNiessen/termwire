// SPDX-License-Identifier: GPL-3.0-or-later
/** Parts of the pull request tab that the tab for opening one shares. */
import { ArrowLeft } from 'lucide-react';
import { useEffect, useRef, type KeyboardEvent, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

import { useEdgeFade } from '@/components/ui/edgeFade';
import { cn } from '@/lib/cn';
import type { FileChange, GitChange, PullFile } from '@/lib/ipc';

import { EntryIcon } from '../../files/fileIcons';
import { GitLetter } from '../git/GitLetter';

export interface SectionTab<S extends string> {
  id: S;
  label: string;
  icon: ReactNode;
  count?: number;
}

/**
 * The sections of a pull request (or of one to open) as tabs: a strip that scrolls sideways when the pane is
 * narrow, its ends fading out while there is more, with the arrow keys, Home and End moving
 * between them.
 */
export function SectionTabs<S extends string>({
  tabs,
  section,
  onSection,
  ids,
}: {
  tabs: SectionTab<S>[];
  section: S;
  onSection: (s: S) => void;
  /** Where the ids of the tabs start; the panel they control is `<ids>-panel`. */
  ids: string;
}) {
  const { t } = useTranslation();
  const strip = useRef<HTMLDivElement>(null);
  const fade = useEdgeFade(strip);
  // The chosen tab in view, also when chosen with the keyboard past the end of the strip.
  useEffect(() => {
    strip.current
      ?.querySelector(`[data-github-section="${section}"]`)
      ?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [section]);
  const onKeyDown = (e: KeyboardEvent<HTMLButtonElement>) => {
    const at = tabs.findIndex((tab) => tab.id === section);
    const rtl = strip.current ? getComputedStyle(strip.current).direction === 'rtl' : false;
    const step = { ArrowRight: rtl ? -1 : 1, ArrowLeft: rtl ? 1 : -1 }[e.key];
    const to =
      e.key === 'Home'
        ? 0
        : e.key === 'End'
          ? tabs.length - 1
          : step === undefined
            ? null
            : (at + step + tabs.length) % tabs.length;
    const id = to === null ? undefined : tabs[to]?.id;
    if (id === undefined) return;
    e.preventDefault();
    onSection(id);
    strip.current?.querySelector<HTMLElement>(`[data-github-section="${id}"]`)?.focus();
  };
  return (
    <div
      ref={strip}
      aria-label={t('github.pr.sections')}
      className="-mb-px flex [scrollbar-width:none] gap-1 overflow-x-auto"
      role="tablist"
      style={fade}
    >
      {tabs.map((tab) => (
        <button
          key={tab.id}
          type="button"
          role="tab"
          id={`${ids}-${tab.id}`}
          aria-selected={section === tab.id}
          aria-controls={`${ids}-panel`}
          tabIndex={section === tab.id ? 0 : -1}
          data-github-section={tab.id}
          onClick={() => onSection(tab.id)}
          onKeyDown={onKeyDown}
          className={cn(
            'flex h-9 shrink-0 items-center gap-1.5 border-b-2 px-2.5 text-[13px] font-semibold transition-colors @max-[30rem]:px-1.5 [&>svg]:size-3.5 @max-[30rem]:[&>svg]:hidden',
            section === tab.id
              ? 'border-accent text-text'
              : 'text-muted hover:text-text border-transparent',
          )}
        >
          {tab.icon}
          {tab.label}
          {tab.count === undefined ? null : (
            <span className="bg-text/[0.08] text-muted rounded-full px-1.5 text-[11px] font-bold tabular-nums">
              {tab.count}
            </span>
          )}
        </button>
      ))}
    </div>
  );
}

/**
 * A branch name in a line of text. A long one wraps after its `/` and `:` first (`owner:` and
 * `feature/` stay whole), and only inside a part that is wider than the line on its own.
 */
export function Branch({ children }: { children?: ReactNode }) {
  const text = plainText(children);
  return (
    <span className="bg-text/[0.07] text-text rounded box-decoration-clone px-1 py-px font-mono text-[11.5px] font-semibold [overflow-wrap:anywhere]">
      {text === null ? children : breakAfterSeparators(text)}
    </span>
  );
}

/** The text `node` is made of, when it is only text (as `<Trans>` hands its values over). */
function plainText(node: ReactNode): string | null {
  if (typeof node === 'string') return node;
  if (Array.isArray(node) && node.every((c) => typeof c === 'string')) return node.join('');
  return null;
}

/** `text` with a line break opportunity after each `/` and `:`. */
export function breakAfterSeparators(text: string): ReactNode[] {
  const out: ReactNode[] = [];
  let from = 0;
  for (let i = 0; i < text.length; i++) {
    if (text[i] !== '/' && text[i] !== ':') continue;
    out.push(text.slice(from, i + 1), <wbr key={i} />);
    from = i + 1;
  }
  if (from < text.length) out.push(text.slice(from));
  return out;
}

/** The letter a changed file shows, as in the source control view. */
export const FILE_LETTER: Record<FileChange, GitChange> = {
  added: 'added',
  modified: 'modified',
  deleted: 'deleted',
  renamed: 'renamed',
  copied: 'copied',
  changed: 'typeChanged',
  unchanged: 'modified',
};

/** A changed file in a list; clicking it compares it. */
export function FileRow({ f, onOpen }: { f: PullFile; onOpen: () => void }) {
  const { t } = useTranslation();
  const name = f.path.split('/').pop() ?? f.path;
  const dir = f.path.slice(0, f.path.length - name.length).replace(/\/$/, '');
  return (
    <li>
      <button
        type="button"
        data-github-file={f.path}
        onClick={onOpen}
        title={f.previous ? `${f.previous} → ${f.path}` : f.path}
        className="hover:bg-text/[0.04] flex w-full min-w-0 items-center gap-2 px-4 py-2 text-left text-[13px]"
      >
        <EntryIcon name={name} kind="file" className="size-4 shrink-0" />
        <span
          className={cn(
            'text-text shrink-0 truncate font-semibold',
            f.change === 'deleted' && 'decoration-text/50 line-through',
          )}
        >
          {name}
        </span>
        <span className="text-subtle min-w-0 flex-1 truncate text-[12px]">
          {dir}
          {f.previous ? (
            <>
              {dir ? ' ' : null}
              <ArrowLeft className="mr-0.5 inline size-3 align-[-2px]" />
              {f.previous}
            </>
          ) : null}
        </span>
        <span className="shrink-0 text-[12px] tabular-nums">
          {f.additions ? <span className="text-success">+{f.additions}</span> : null}
          {f.additions && f.deletions ? ' ' : null}
          {f.deletions ? <span className="text-danger">−{f.deletions}</span> : null}
        </span>
        <GitLetter change={FILE_LETTER[f.change]} className="w-4 shrink-0 text-center" />
        <span className="sr-only">{t('github.pr.compare')}</span>
      </button>
    </li>
  );
}
