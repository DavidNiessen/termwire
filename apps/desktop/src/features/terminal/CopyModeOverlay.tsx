// SPDX-License-Identifier: GPL-3.0-or-later
/** Copy mode's cursor over the terminal and the keys it takes (see `copyMode.ts`). */
import { useTranslation } from 'react-i18next';

import { Kbd } from '@/components/ui/controls';

import type { CellGeometry } from './HintOverlay';

export function CopyModeOverlay({
  row,
  col,
  geometry,
  selecting,
}: {
  /** The cursor's row on screen (it may be off screen while the view catches up). */
  row: number;
  col: number;
  geometry: CellGeometry;
  selecting: boolean;
}) {
  const { t } = useTranslation();
  const { left, top, cw, ch } = geometry;
  return (
    <div className="pointer-events-none absolute inset-0 z-20" data-testid="copy-mode">
      <div
        aria-hidden
        className="border-warning bg-warning/25 absolute rounded-[2px] border-2"
        style={{ left: left + col * cw, top: top + row * ch, width: cw, height: ch }}
      />
      <div
        role="status"
        className="glass-pop text-muted absolute right-3 bottom-3 flex items-center gap-2 rounded-[10px] border px-2.5 py-1.5 text-[12px]"
      >
        <span className="text-text font-medium">
          {selecting ? t('terminal.copyMode.selecting') : t('terminal.copyMode.title')}
        </span>
        <Kbd>v</Kbd>
        <span>{t('terminal.copyMode.select')}</span>
        <Kbd>V</Kbd>
        <span>{t('terminal.copyMode.lines')}</span>
        <Kbd>y</Kbd>
        <span>{t('terminal.copyMode.copy')}</span>
        <Kbd>Esc</Kbd>
        <span>{t('terminal.copyMode.leave')}</span>
      </div>
    </div>
  );
}
