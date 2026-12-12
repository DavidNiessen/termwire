// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Settings → Terminal → Prompt: who draws the prompt (Termwire's context chips, or
 * the shell's own `PS1`), and which chips in which order, edited in a preview of the prompt.
 * Chips are dragged (see `promptChipDrag.ts`): within the prompt to move them, in from the
 * chips below it to add one at that place, and back down to remove one. Without dragging: a
 * click on a chip below adds it at the end, × removes one, Alt+←/→ moves a focused chip.
 */
import { Plus, X } from 'lucide-react';
import { useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';

import { Button } from '@/components/ui/button';
import { Segmented } from '@/components/ui/controls';
import { Card, Row } from '@/components/ui/misc';
import { cn } from '@/lib/cn';
import { useTerminalFont } from '@/features/appearance/fonts';
import { useActiveTheme } from '@/features/appearance/resolve';

import { textPalette } from './blockView/snapshot';
import {
  insertionIndex,
  moveChip,
  placeChip,
  useChipDrag,
  type ChipDrag,
  type ChipDrop,
} from './promptChipDrag';
import { Chip, chipColour } from './PromptChips';
import { CHIP_IDS, chipText, DEFAULT_CHIPS, SAMPLE_CONTEXT, type ChipId } from './promptContext';
import { colourScheme, terminalBackdrop } from './themes';

export { moveChip } from './promptChipDrag';

/** How far (px) around the preview a chip still drops into the prompt. */
const ROW_SLACK = 8;

export function PromptSettings({
  prompt,
  chips,
  theme,
  onPrompt,
  onChips,
}: {
  prompt: 'termwire' | 'shell';
  chips: ChipId[];
  /** The terminal theme, for the preview. */
  theme: string | null;
  onPrompt: (prompt: 'termwire' | 'shell') => void;
  onChips: (chips: ChipId[]) => void;
}) {
  const { t, i18n } = useTranslation();
  const appTheme = useActiveTheme();
  const terminalFont = useTerminalFont();
  const colours = textPalette(colourScheme(theme, appTheme));
  const background = terminalBackdrop(theme, appTheme);
  const name = (id: ChipId) => t(`settings.promptChip.${id}`);
  const rowRef = useRef<HTMLDivElement>(null);
  const previewRef = useRef<HTMLDivElement>(null);
  const paletteRef = useRef<HTMLDivElement>(null);
  /** What the last change did, for screen readers. */
  const [announcement, setAnnouncement] = useState('');
  /** The chip to focus once a change made with the keyboard is shown (its control is new). */
  const focusNext = useRef<{ id: ChipId; in: 'row' | 'palette' } | null>(null);

  const inside = (el: HTMLElement | null, x: number, y: number, slack = 0) => {
    const r = el?.getBoundingClientRect();
    return Boolean(
      r &&
      x >= r.left - slack &&
      x <= r.right + slack &&
      y >= r.top - slack &&
      y <= r.bottom + slack,
    );
  };
  const { drag, begin, wasDrag, area } = useChipDrag({
    chips,
    zoneAt: (x, y) =>
      inside(previewRef.current, x, y, ROW_SLACK)
        ? 'row'
        : inside(paletteRef.current, x, y)
          ? 'palette'
          : null,
    orderAt: (id, x, y) => {
      const others = [
        ...(rowRef.current?.querySelectorAll<HTMLElement>('[data-chip-item]') ?? []),
      ].filter((el) => el.dataset.chipItem !== id);
      return placeChip(
        chips,
        id,
        insertionIndex(
          others.map((el) => el.getBoundingClientRect()),
          x,
          y,
        ),
      );
    },
    onDrop: (drop: ChipDrop) => {
      if (drop.from === 'chosen' && drop.over === 'palette') remove(drop.id);
      else if (drop.from === 'palette' && drop.over === 'row') change(drop.order, drop.id, 'added');
      else if (drop.from === 'chosen' && drop.order.join() !== chips.join())
        change(drop.order, drop.id, 'moved');
    },
  });
  const shown = drag?.order ?? chips;

  /** Saves `next` (with `id` added to or moved in it) and says where `id` went. */
  const change = (next: ChipId[], id: ChipId, what: 'added' | 'moved') => {
    onChips(next);
    const at = { chip: name(id), position: next.indexOf(id) + 1, count: next.length };
    setAnnouncement(t(what === 'added' ? 'settings.promptAdded' : 'settings.promptMoved', at));
  };
  const remove = (id: ChipId) => {
    onChips(chips.filter((c) => c !== id));
    setAnnouncement(t('settings.promptRemoved', { chip: name(id) }));
  };

  // Focus follows a chip added, moved or removed with the keyboard: its button was replaced.
  useLayoutEffect(() => {
    const next = focusNext.current;
    if (!next) return;
    focusNext.current = null;
    const target =
      next.in === 'row'
        ? rowRef.current?.querySelector(`[data-chip-item="${next.id}"] [data-chip-handle]`)
        : paletteRef.current?.querySelector(`[data-palette-chip="${next.id}"]`);
    if (target instanceof HTMLElement) target.focus();
  }, [chips]);

  const available = CHIP_IDS.filter((id) => !chips.includes(id));
  const font = { fontFamily: terminalFont } as CSSProperties;
  const chip = (id: ChipId) => (
    <Chip
      id={id}
      text={chipText(id, SAMPLE_CONTEXT, i18n.language) ?? id}
      colour={chipColour(id, colours)}
    />
  );
  /** Dragging a chip of the prompt: the chips below take it back. */
  const removing = drag?.from === 'chosen';
  return (
    <Card title={t('settings.prompt')}>
      <Row label={t('settings.promptStyle')} description={t('settings.promptStyleHint')}>
        <Segmented
          ariaLabel={t('settings.promptStyle')}
          value={prompt}
          onChange={onPrompt}
          options={[
            { value: 'termwire', label: t('settings.promptTermwire') },
            { value: 'shell', label: t('settings.promptShell') },
          ]}
        />
      </Row>
      {prompt === 'termwire' ? (
        <div ref={area} className="grid gap-3 pt-2" data-testid="prompt-editor">
          <div className="flex items-center justify-between gap-3">
            <span className="text-muted text-[12px]">{t('settings.promptEditHint')}</span>
            <Button size="sm" variant="ghost" onClick={() => onChips(DEFAULT_CHIPS)}>
              {t('settings.promptRestore')}
            </Button>
          </div>
          {/* The prompt as it looks, in the terminal's theme: its chips are edited in place. */}
          <div
            ref={previewRef}
            data-drop-target={drag?.over === 'row' ? '' : undefined}
            className={cn(
              'border-border grid gap-1.5 rounded-[var(--radius-control)] border px-3 py-2.5 text-[12.5px] transition-[border-color,box-shadow]',
              drag?.over === 'row' && 'border-accent ring-accent/60 ring-1',
            )}
            style={{ background, ...font }}
          >
            <div
              ref={rowRef}
              data-testid="prompt-chosen"
              aria-label={t('settings.promptPreview')}
              className="flex min-h-7 flex-wrap items-center gap-1.5"
            >
              {shown.every((id) => drag?.leaving && drag.id === id) ? (
                <span className="text-subtle font-sans text-[12px]">
                  {t('settings.promptEmpty')}
                </span>
              ) : null}
              {shown.map((id, i) => {
                const dragged = drag?.id === id;
                // A chip being dragged in from below shows where it would go; it isn't one yet.
                const incoming = dragged && drag.from === 'palette';
                return (
                  <span
                    key={id}
                    data-chip-item={id}
                    data-dragging={dragged ? '' : undefined}
                    className={cn(
                      'inline-flex items-center gap-0.5 rounded-md',
                      dragged && 'opacity-40',
                      dragged && drag.leaving && 'hidden',
                    )}
                  >
                    {/* Dragged to move; Alt+←/→ moves it with the keyboard. */}
                    <button
                      type="button"
                      data-chip-handle
                      tabIndex={incoming ? -1 : undefined}
                      title={t('settings.promptMoveHint')}
                      aria-label={name(id)}
                      onPointerDown={(e) => begin(e, id, 'chosen')}
                      onKeyDown={(e) => {
                        if (!e.altKey) return;
                        const to =
                          e.key === 'ArrowLeft' ? i - 1 : e.key === 'ArrowRight' ? i + 1 : -1;
                        if (to < 0 || to >= chips.length) return;
                        e.preventDefault();
                        change(moveChip(chips, i, to), id, 'moved');
                      }}
                      className={cn(
                        'focus-visible:ring-accent touch-manipulation rounded-md outline-none select-none [-webkit-touch-callout:none] focus-visible:ring-2',
                        drag ? 'cursor-grabbing' : 'cursor-grab',
                        // Where the dragged chip goes: its outline.
                        dragged && 'outline-1 outline-offset-1 outline-current outline-dashed',
                      )}
                    >
                      {chip(id)}
                    </button>
                    <button
                      type="button"
                      tabIndex={incoming ? -1 : undefined}
                      aria-label={t('settings.promptRemove', { chip: name(id) })}
                      onClick={() => {
                        // Focus moves on to the next chip (or back), else to the chip below.
                        const near = chips[i + 1] ?? chips[i - 1];
                        focusNext.current = near ? { id: near, in: 'row' } : { id, in: 'palette' };
                        remove(id);
                      }}
                      className={cn(
                        'text-danger hover:bg-danger-soft grid size-6 place-items-center rounded-md',
                        incoming && 'invisible',
                      )}
                    >
                      <X className="size-3.5" />
                    </button>
                  </span>
                );
              })}
            </div>
            <span className="opacity-50" style={{ color: colours[7] }}>
              {t('settings.promptRunCommands')}
            </span>
          </div>
          {available.length > 0 || removing ? (
            <div className="grid gap-1.5">
              <span className="text-muted text-[12px] font-medium">
                {removing ? t('settings.promptDropToRemove') : t('settings.promptAvailable')}
              </span>
              <div
                ref={paletteRef}
                data-testid="prompt-available"
                data-drop-target={removing && drag.over === 'palette' ? '' : undefined}
                className={cn(
                  // The same frame always, so the chips don't shift when it lights up.
                  '-m-1.5 flex min-h-10 flex-wrap gap-1.5 rounded-[var(--radius-control)] border border-dashed border-transparent p-1.5 text-[12.5px] transition-colors',
                  removing && 'border-border',
                  removing && drag.over === 'palette' && 'border-accent bg-accent/[0.06]',
                )}
                style={font}
              >
                {available.map((id) => {
                  const dragged = drag?.id === id;
                  return (
                    <button
                      key={id}
                      type="button"
                      data-palette-chip={id}
                      title={t('settings.promptAddHint')}
                      aria-label={t('settings.promptAdd', { chip: name(id) })}
                      onPointerDown={(e) => begin(e, id, 'palette')}
                      onClick={() => {
                        if (wasDrag()) return;
                        focusNext.current = { id, in: 'row' };
                        change([...chips, id], id, 'added');
                      }}
                      className={cn(
                        'hover:bg-surface-3 focus-visible:ring-accent inline-flex touch-manipulation items-center gap-1 rounded-md p-0.5 opacity-80 outline-none select-none [-webkit-touch-callout:none] hover:opacity-100 focus-visible:ring-2',
                        drag ? 'cursor-grabbing' : 'cursor-grab',
                        dragged && 'opacity-40 hover:opacity-40',
                      )}
                    >
                      {chip(id)}
                      <Plus className="text-muted size-3.5" aria-hidden />
                    </button>
                  );
                })}
              </div>
            </div>
          ) : null}
          <div className="sr-only" role="status" aria-live="polite">
            {announcement}
          </div>
          {drag
            ? createPortal(
                <DragGhost drag={drag} background={background} font={font}>
                  {chip(drag.id)}
                </DragGhost>,
                document.body,
              )
            : null}
        </div>
      ) : null}
    </Card>
  );
}

/**
 * The chip following the pointer. A mouse keeps holding it where it was grabbed; under a
 * finger it floats above the fingertip, so that it stays in sight.
 */
function DragGhost({
  drag,
  background,
  font,
  children,
}: {
  drag: ChipDrag;
  background: string;
  font: CSSProperties;
  children: ReactNode;
}) {
  const touch = drag.pointerType === 'touch';
  const left = touch ? drag.x - drag.width / 2 : drag.x - drag.grabX;
  const top = touch ? drag.y - drag.height - 28 : drag.y - drag.grabY;
  return (
    <div
      aria-hidden
      data-testid="prompt-chip-ghost"
      className="border-border pointer-events-none fixed z-[70] inline-flex cursor-grabbing items-center rounded-md border p-0.5 text-[12.5px] shadow-lg"
      style={{ left, top, background, ...font }}
    >
      {children}
    </div>
  );
}
