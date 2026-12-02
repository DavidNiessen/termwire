// SPDX-License-Identifier: GPL-3.0-or-later
/** What a tab or pane drag will do: the area it lands in, or where it goes in the tab bar. */
import { FolderOpen, LayoutGrid, SquareTerminal } from 'lucide-react';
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
    kind === 'explorer' ? (
      <FolderOpen className={cls} />
    ) : kind === 'workspace' ? (
      <LayoutGrid className={cls} />
    ) : (
      <SquareTerminal className={cls} />
    );
  let hint: string | null = null;
  if (target?.kind === 'pane') hint = t(`panes.zone.${target.zone}`);
  else if (target?.kind === 'tabbar' && source.kind === 'pane') hint = t('panes.toNewTab');
  return (
    <div className="pointer-events-none fixed inset-0 z-[60]" aria-hidden>
      {target?.kind === 'pane' ? (
        <div
          className="border-accent bg-accent/20 absolute flex items-center justify-center rounded-md border-2 transition-[left,top,width,height] duration-100 ease-out"
          style={{
            left: target.rect.x,
            top: target.rect.y,
            width: target.rect.width,
            height: target.rect.height,
          }}
        >
          <span className="bg-accent text-accent-fg rounded-full px-3 py-1 text-[12px] font-bold shadow-[var(--shadow)]">
            {hint}
          </span>
        </div>
      ) : null}
      {target?.kind === 'tabbar' ? (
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
        className="bg-surface-3 text-text absolute flex max-w-60 items-center gap-1.5 rounded-full px-3 py-1.5 text-[12px] font-bold shadow-[var(--shadow)]"
        style={{ left: x + 14, top: y + 14 }}
      >
        {icon}
        <span className="truncate">{source.title}</span>
        {hint && target?.kind === 'tabbar' ? <span className="text-muted">· {hint}</span> : null}
      </div>
    </div>
  );
}
