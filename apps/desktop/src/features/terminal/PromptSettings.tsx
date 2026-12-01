// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Settings → Terminal → Prompt: who draws the prompt (Termwire's context chips, as Warp, or
 * the shell's own `PS1`), and which chips in which order. Chips are added with a click,
 * removed with their ×, and moved by dragging (or with Alt+←/→ on a focused chip).
 */
import { Plus, X } from 'lucide-react';
import { useState, type CSSProperties } from 'react';
import { useTranslation } from 'react-i18next';

import { Button } from '@/components/ui/button';
import { Segmented } from '@/components/ui/controls';
import { Card, Row } from '@/components/ui/misc';
import { cn } from '@/lib/cn';
import { useColorScheme } from '@/lib/platform';
import { useApp } from '@/stores/app';

import { palette } from './blockView/snapshot';
import { Chip, chipColour, PromptChips } from './PromptChips';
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
  const [dragging, setDragging] = useState<number | null>(null);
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
          {/* How it looks: the chips over an empty input line, in the terminal's theme. */}
          <div
            className="border-border grid gap-1.5 rounded-[10px] border px-3 py-2.5 text-[12.5px]"
            style={{ background, ...font }}
            aria-label={t('settings.promptPreview')}
          >
            <PromptChips chips={chips} ctx={SAMPLE_CONTEXT} palette={colours} />
            <span className="opacity-50" style={{ color: colours[7] }}>
              {t('settings.promptRunCommands')}
            </span>
          </div>
          <div className="grid gap-1.5">
            <div className="flex items-center justify-between">
              <span className="text-muted text-[12px] font-semibold">
                {t('settings.promptChosen')}
              </span>
              <Button size="sm" variant="ghost" onClick={() => onChips(DEFAULT_CHIPS)}>
                {t('settings.promptRestore')}
              </Button>
            </div>
            <div
              data-testid="prompt-chosen"
              className="border-border flex min-h-10 flex-wrap items-center gap-1.5 rounded-[10px] border border-dashed p-2 text-[12.5px]"
              style={font}
              onDragOver={(e) => {
                if (dragging !== null) e.preventDefault();
              }}
              onDrop={(e) => {
                e.preventDefault();
                if (dragging !== null) onChips(moveChip(chips, dragging, chips.length - 1));
                setDragging(null);
              }}
            >
              {chips.length === 0 ? (
                <span className="text-subtle px-1 font-sans text-[12px]">
                  {t('settings.promptEmpty')}
                </span>
              ) : null}
              {chips.map((id, i) => (
                <span
                  key={id}
                  data-chip-item={id}
                  className={cn('inline-flex items-center gap-0.5', dragging === i && 'opacity-50')}
                  onDragOver={(e) => {
                    if (dragging !== null) e.preventDefault();
                  }}
                  onDrop={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    if (dragging !== null && dragging !== i) onChips(moveChip(chips, dragging, i));
                    setDragging(null);
                  }}
                >
                  {/* Dragged to move; Alt+←/→ moves it with the keyboard. */}
                  <button
                    type="button"
                    draggable
                    title={t('settings.promptMoveHint')}
                    aria-label={t(`settings.promptChip.${id}`)}
                    onDragStart={(e) => {
                      setDragging(i);
                      e.dataTransfer.effectAllowed = 'move';
                    }}
                    onDragEnd={() => setDragging(null)}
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
                    className="focus-visible:ring-accent cursor-grab rounded-md outline-none focus-visible:ring-2"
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
