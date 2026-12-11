// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Draws hint mode over the terminal: every match is outlined and gets its label in front of
 * it. Labels that no longer fit what was typed fade out. The keys are handled by the
 * terminal; clicking a label picks it as well.
 */
import type { Terminal } from '@xterm/xterm';
import { useTranslation } from 'react-i18next';

import { Kbd } from '@/components/ui/controls';
import { cn } from '@/lib/cn';

import { cellWidth } from './keys';
import type { Hint } from './hints';

/** Where the terminal's cells are, relative to the root element, in px. */
export interface CellGeometry {
  left: number;
  top: number;
  cw: number;
  ch: number;
  cols: number;
}

export function cellGeometry(term: Terminal, root: HTMLElement | null): CellGeometry | null {
  const screen = term.element?.querySelector<HTMLElement>('.xterm-screen');
  if (!screen || !root || term.rows === 0 || term.cols === 0) return null;
  const sr = screen.getBoundingClientRect();
  const rr = root.getBoundingClientRect();
  return {
    left: sr.left - rr.left,
    top: sr.top - rr.top,
    cw: sr.width / term.cols,
    ch: sr.height / term.rows,
    cols: term.cols,
  };
}

export function HintOverlay({
  hints,
  typed,
  geometry,
  fontFamily,
  fontSize,
  onPick,
}: {
  hints: Hint[];
  typed: string;
  geometry: CellGeometry;
  fontFamily: string;
  fontSize: number;
  onPick: (hint: Hint, alternate: boolean) => void;
}) {
  const { t } = useTranslation();
  const { left, top, cw, ch, cols } = geometry;
  return (
    <div className="absolute inset-0 z-20" data-testid="hint-overlay">
      {hints.map((h, i) => {
        const live = h.label.startsWith(typed);
        // In the terminal by cell, in a card by its box.
        const box = h.box ?? {
          left: left + h.col * cw,
          top: top + h.row * ch,
          width: Math.min(cellWidth(h.text), cols - h.col) * cw,
          height: ch,
        };
        return (
          <div key={`${String(i)}-${h.label}`}>
            <div
              aria-hidden
              className={cn(
                'pointer-events-none absolute rounded-[3px] border',
                live ? 'border-accent bg-accent/15' : 'border-transparent',
              )}
              style={box}
            />
            <button
              type="button"
              tabIndex={-1}
              title={h.text}
              onMouseDown={(e) => {
                e.preventDefault();
                onPick(h, e.shiftKey);
              }}
              className={cn(
                'absolute flex items-center rounded-[3px] px-[3px] font-bold uppercase shadow-sm',
                live ? 'bg-warning text-warning-fg' : 'bg-surface-3 text-subtle opacity-40',
              )}
              style={{
                left: box.left,
                top: box.top,
                height: box.height,
                fontFamily,
                fontSize: Math.max(9, fontSize - 2),
                lineHeight: `${String(box.height)}px`,
              }}
            >
              <span className="opacity-50">{h.label.slice(0, typed.length)}</span>
              {h.label.slice(typed.length)}
            </button>
          </div>
        );
      })}
      <div className="glass-pop text-muted absolute right-3 bottom-3 flex items-center gap-2 rounded-[10px] border px-2.5 py-1.5 text-[12px]">
        <span>{t('terminal.hints.copy')}</span>
        <Kbd>⇧</Kbd>
        <span>{t('terminal.hints.insert')}</span>
        <Kbd>Esc</Kbd>
        <span>{t('terminal.hints.cancel')}</span>
      </div>
    </div>
  );
}
