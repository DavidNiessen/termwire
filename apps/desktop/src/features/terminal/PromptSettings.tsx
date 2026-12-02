// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Settings → Terminal → Prompt: who draws the prompt (Termwire's context chips, as Warp, or
 * the shell's own `PS1`), and which chips in which order, edited in a preview of the prompt:
 * chips are added with a click, removed with their ×, and moved by dragging (or with
 * Alt+←/→ on a focused chip).
 */
import { Plus, X } from 'lucide-react';
import { useRef, useState, type CSSProperties } from 'react';
import { useTranslation } from 'react-i18next';

import { Button } from '@/components/ui/button';
import { Segmented } from '@/components/ui/controls';
import { Card, Row } from '@/components/ui/misc';
import { cn } from '@/lib/cn';
import { useColorScheme } from '@/lib/platform';
import { useApp } from '@/stores/app';

import { palette } from './blockView/snapshot';
import { Chip, chipColour } from './PromptChips';
import { CHIP_IDS, chipText, DEFAULT_CHIPS, SAMPLE_CONTEXT, type ChipId } from './promptContext';
import { terminalBackdrop, themeColors } from './themes';

/** `list` with the item at `from` moved to `to`. */
export function moveChip(list: ChipId[], from: number, to: number): ChipId[] {
  const next = [...list];
  const [item] = next.splice(from, 1);
  if (item === undefined) return list;
  next.splice(Math.max(0, Math.min(next.length, to)), 0, item);
  return next;
}

export function PromptSettings({
  prompt,
  chips,
  theme,
  fontFamily,
  onPrompt,
  onChips,
}: {
  prompt: 'termwire' | 'shell';
  chips: ChipId[];
  /** The terminal theme, for the preview. */
  theme: string;
  fontFamily: string;
  onPrompt: (prompt: 'termwire' | 'shell') => void;
  onChips: (chips: ChipId[]) => void;
}) {
  const { t, i18n } = useTranslation();
  const appTheme = useApp((s) => s.theme);
  const scheme = useColorScheme(appTheme);
  const preset = useApp((s) => s.preset);
  const colours = palette(themeColors(theme, scheme, preset));
  const background = terminalBackdrop(theme, scheme, preset);
  /** The chip being dragged, and the order shown meanwhile (saved on release). */
  const [drag, setDrag] = useState<{
    id: ChipId;
    order: ChipId[];
    x: number;
    y: number;
    moved: boolean;
  } | null>(null);
  const rowRef = useRef<HTMLDivElement>(null);
  const shown = drag?.order ?? chips;
  /** `order` with `id` moved to where the pointer is among the other chips. */
  const reorderAt = (order: ChipId[], id: ChipId, x: number, y: number): ChipId[] => {
    const items = [...(rowRef.current?.querySelectorAll<HTMLElement>('[data-chip-item]') ?? [])];
    const others = order.filter((c) => c !== id);
    // The chips before the pointer, in reading order (rows wrap).
    const before = items.filter((el) => {
      const c = el.dataset.chipItem;
      if (!c || c === id) return false;
      const r = el.getBoundingClientRect();
      return r.bottom < y || (r.top <= y && x > r.left + r.width / 2);
    }).length;
    const next = [...others.slice(0, before), id, ...others.slice(before)];
    return next.join() === order.join() ? order : next;
  };
  const available = CHIP_IDS.filter((id) => !chips.includes(id));
  const font = { fontFamily: `'${fontFamily}', 'JetBrains Mono', monospace` } as CSSProperties;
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
        <div className="grid gap-3 pt-2" data-testid="prompt-editor">
          <div className="flex items-center justify-between gap-3">
            <span className="text-muted text-[12px]">{t('settings.promptEditHint')}</span>
            <Button size="sm" variant="ghost" onClick={() => onChips(DEFAULT_CHIPS)}>
              {t('settings.promptRestore')}
            </Button>
          </div>
          {/* The prompt as it looks, in the terminal's theme: its chips are edited in place. */}
          <div
            className="border-border grid gap-1.5 rounded-[10px] border px-3 py-2.5 text-[12.5px]"
            style={{ background, ...font }}
          >
            <div
              ref={rowRef}
              data-testid="prompt-chosen"
              aria-label={t('settings.promptPreview')}
              className="flex min-h-7 flex-wrap items-center gap-1.5"
            >
              {shown.length === 0 ? (
                <span className="text-subtle font-sans text-[12px]">
                  {t('settings.promptEmpty')}
                </span>
              ) : null}
              {shown.map((id, i) => (
                <span
                  key={id}
                  data-chip-item={id}
                  className={cn(
                    'inline-flex items-center gap-0.5',
                    drag?.moved && drag.id === id && 'opacity-60',
                  )}
                >
                  {/* Dragged to move (pointer events: the webview's drag and drop is the
                      window's file drop); Alt+←/→ moves it with the keyboard. */}
                  <button
                    type="button"
                    title={t('settings.promptMoveHint')}
                    aria-label={t(`settings.promptChip.${id}`)}
                    onPointerDown={(e) => {
                      if (e.button !== 0) return;
                      e.currentTarget.setPointerCapture(e.pointerId);
                      setDrag({ id, order: chips, x: e.clientX, y: e.clientY, moved: false });
                    }}
                    onPointerMove={(e) => {
                      if (drag?.id !== id) return;
                      const moved =
                        drag.moved ||
                        Math.abs(e.clientX - drag.x) > 3 ||
                        Math.abs(e.clientY - drag.y) > 3;
                      if (!moved) return;
                      const order = reorderAt(drag.order, id, e.clientX, e.clientY);
                      if (order !== drag.order || !drag.moved) setDrag({ ...drag, order, moved });
                    }}
                    onPointerUp={() => {
                      if (drag?.moved && drag.order.join() !== chips.join()) onChips(drag.order);
                      setDrag(null);
                    }}
                    onPointerCancel={() => setDrag(null)}
                    onKeyDown={(e) => {
                      if (!e.altKey) return;
                      if (e.key === 'ArrowLeft' && i > 0) {
                        e.preventDefault();
                        onChips(moveChip(chips, i, i - 1));
                      } else if (e.key === 'ArrowRight' && i < chips.length - 1) {
                        e.preventDefault();
                        onChips(moveChip(chips, i, i + 1));
                      }
                    }}
                    className={cn(
                      'focus-visible:ring-accent touch-none rounded-md outline-none select-none focus-visible:ring-2',
                      drag?.moved ? 'cursor-grabbing' : 'cursor-grab',
                    )}
                  >
                    <Chip
                      id={id}
                      text={chipText(id, SAMPLE_CONTEXT, i18n.language) ?? id}
                      colour={chipColour(id, colours)}
                    />
                  </button>
                  <button
                    type="button"
                    aria-label={t('settings.promptRemove', {
                      chip: t(`settings.promptChip.${id}`),
                    })}
                    onClick={() => onChips(chips.filter((c) => c !== id))}
                    className="text-danger hover:bg-danger-soft grid size-5 place-items-center rounded"
                  >
                    <X className="size-3.5" />
                  </button>
                </span>
              ))}
            </div>
            <span className="opacity-50" style={{ color: colours[7] }}>
              {t('settings.promptRunCommands')}
            </span>
          </div>
          {available.length > 0 ? (
            <div className="grid gap-1.5">
              <span className="text-muted text-[12px] font-semibold">
                {t('settings.promptAvailable')}
              </span>
              <div className="flex flex-wrap gap-1.5 text-[12.5px]" style={font}>
                {available.map((id) => (
                  <button
                    key={id}
                    type="button"
                    aria-label={t('settings.promptAdd', { chip: t(`settings.promptChip.${id}`) })}
                    onClick={() => onChips([...chips, id])}
                    className="hover:bg-surface-3 inline-flex items-center gap-1 rounded-md p-0.5 opacity-80 hover:opacity-100"
                  >
                    <Chip
                      id={id}
                      text={chipText(id, SAMPLE_CONTEXT, i18n.language) ?? id}
                      colour={chipColour(id, colours)}
                    />
                    <Plus className="text-muted size-3.5" aria-hidden />
                  </button>
                ))}
              </div>
            </div>
          ) : null}
        </div>
      ) : null}
    </Card>
  );
}
