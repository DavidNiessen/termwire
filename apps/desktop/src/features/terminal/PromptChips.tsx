// SPDX-License-Identifier: GPL-3.0-or-later
/** Context chips of Termwire's prompt (see `promptContext.ts`), as Warp draws them. */
import {
  AtSign,
  Boxes,
  Calendar,
  Clock,
  Diff,
  Folder,
  GitBranch,
  Globe,
  Monitor,
  SquareTerminal,
  TerminalSquare,
  User,
  type LucideIcon,
} from 'lucide-react';
import type { CSSProperties } from 'react';
import { useTranslation } from 'react-i18next';

import { cn } from '@/lib/cn';

import { chipText, type ChipId, type PromptContext } from './promptContext';

const ICONS: Record<ChipId, LucideIcon> = {
  cwd: Folder,
  git: GitBranch,
  gitChanges: Diff,
  user: User,
  host: Monitor,
  userHost: AtSign,
  venv: TerminalSquare,
  conda: Boxes,
  kube: Globe,
  shell: SquareTerminal,
  date: Calendar,
  time: Clock,
};

/** The ANSI colour (palette index) each chip is drawn in. */
const COLOUR: Record<ChipId, number> = {
  cwd: 6,
  git: 5,
  gitChanges: 3,
  user: 5,
  host: 4,
  userHost: 4,
  venv: 2,
  conda: 2,
  kube: 4,
  shell: 2,
  date: 6,
  time: 6,
};

export function chipColour(id: ChipId, palette: string[]): string {
  return palette[COLOUR[id]] ?? 'currentColor';
}

/** One chip: its icon and text, tinted in its colour. */
export function Chip({
  id,
  text,
  colour,
  className,
}: {
  id: ChipId;
  text: string;
  colour: string;
  className?: string;
}) {
  const { t } = useTranslation();
  const Icon = ICONS[id];
  return (
    <span
      data-chip={id}
      title={t(`settings.promptChip.${id}`)}
      className={cn('vp-chip', className)}
      style={{ '--vp-chip': colour } as CSSProperties}
    >
      {/* Git changes read `± 3`, as in Warp: the sign is their icon. */}
      {id === 'gitChanges' ? null : <Icon className="vp-chip-icon" aria-hidden />}
      <span className="truncate">{text}</span>
    </span>
  );
}

/**
 * The chips `chips` for `ctx`, leaving out those with nothing to show. As in Warp, the prompt
 * being typed at shows them as chips (`pill`); earlier prompts as a line of muted text
 * (`text`), with `suffix` (how long the command ran) at its end.
 */
export function PromptChips({
  chips,
  ctx,
  palette,
  variant = 'pill',
  suffix,
  className,
  style,
}: {
  chips: ChipId[];
  ctx: PromptContext;
  palette: string[];
  variant?: 'pill' | 'text';
  suffix?: string | null;
  className?: string;
  style?: CSSProperties;
}) {
  const { i18n } = useTranslation();
  const shown = chips.flatMap((id) => {
    const text = chipText(id, ctx, i18n.language);
    return text ? [{ id, text: variant === 'text' && id === 'git' ? `git:(${text})` : text }] : [];
  });
  if (shown.length === 0 && !suffix) return null;
  if (variant === 'text') {
    return (
      <span
        data-testid="prompt-chips"
        data-variant="text"
        className={cn('vp-chips-text', className)}
        style={style}
      >
        {shown.map(({ id, text }) => (
          <span key={id} data-chip={id}>
            {text}
          </span>
        ))}
        {suffix ? <span data-chip-suffix>{suffix}</span> : null}
      </span>
    );
  }
  if (shown.length === 0) return null;
  return (
    <span data-testid="prompt-chips" className={cn('vp-chips', className)} style={style}>
      {shown.map(({ id, text }) => (
        <Chip key={id} id={id} text={text} colour={chipColour(id, palette)} />
      ))}
    </span>
  );
}
