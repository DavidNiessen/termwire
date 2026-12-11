// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * What a tab, pane or file tab drag will do: the area it lands in, or where it goes in the tab
 * bar (or among an editor pane's file tabs).
 */
import { FolderOpen, LayoutGrid, SquareTerminal } from 'lucide-react';

import { EntryIcon } from '../files/fileIcons';
import { useTranslation } from 'react-i18next';

import { useApp } from '@/stores/app';

import { usePaneDrag } from './paneDrag';

export function PaneDragLayer() {
  const { t } = useTranslation();
  const { source, target, x, y } = usePaneDrag();
  const kind = useApp((s) => (source ? s.tabs.find((t) => t.id === source.id)?.kind : undefined));
  if (!source) return null;
  const cls = 'text-muted size-3.5 shrink-0';
  const icon =
    source.kind === 'doc' || kind === 'editor' ? (
      <EntryIcon name={source.title} kind="file" className="size-3.5 shrink-0" />
    ) : kind === 'explorer' ? (
      <FolderOpen className={cls} />
    ) : kind === 'workspace' ? (
      <LayoutGrid className={cls} />
    ) : (
      <SquareTerminal className={cls} />
    );
  let hint: string | null = null;
  if (target?.kind === 'pane') {
    hint =
      source.kind === 'doc' && target.zone === 'center'
        ? t('panes.moveHere')
        : t(`panes.zone.${target.zone}`);
  } else if (target?.kind === 'tabbar' && source.kind !== 'tab') hint = t('panes.toNewTab');
  else if (target?.kind === 'docs') hint = t('panes.moveHere');
  return (
    <div className="pointer-events-none fixed inset-0 z-[60]" aria-hidden>
      {target?.kind === 'pane' ? (
        <div
          className="border-accent bg-accent/20 absolute flex items-center justify-center rounded-[var(--radius-pane)] border-2 transition-[left,top,width,height] duration-100 ease-out"
          style={{
            left: target.rect.x,
            top: target.rect.y,
            width: target.rect.width,
            height: target.rect.height,
          }}
        >
          <span className="bg-accent text-accent-fg rounded-[var(--radius-tab)] px-2.5 py-1 text-[12px] font-medium shadow-[var(--shadow)]">
            {hint}
          </span>
        </div>
      ) : null}
      {target?.kind === 'tabbar' || target?.kind === 'docs' ? (
        <div
          className="bg-accent absolute rounded-full"
          style={{
            left: target.rect.x,
            top: target.rect.y,
            width: target.rect.width,
            height: target.rect.height,
          }}
        />
      ) : null}
      <div
        className="glass-pop text-text absolute flex max-w-60 items-center gap-1.5 rounded-[var(--radius-control)] border px-2.5 py-1.5 text-[12px] font-medium shadow-[var(--shadow)]"
        style={{ left: x + 14, top: y + 14 }}
      >
        {icon}
        <span className="truncate">{source.title}</span>
        {hint && target?.kind !== 'pane' ? (
          <span className="text-muted">
            · <span>{hint}</span>
          </span>
        ) : null}
      </div>
    </div>
  );
}
