// SPDX-License-Identifier: GPL-3.0-or-later
/** The icons of pull requests and their checks, in the colours GitHub gives them. */
import {
  CircleCheck,
  CircleDashed,
  CircleX,
  GitMerge,
  GitPullRequest,
  GitPullRequestClosed,
  GitPullRequestDraft,
} from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { cn } from '@/lib/cn';
import type { CheckState } from '@/lib/ipc';

import { checksLook, type PullLook } from './pulls';

export const LOOK_TEXT: Record<PullLook, string> = {
  open: 'text-success',
  draft: 'text-muted',
  merged: 'text-merged',
  closed: 'text-danger',
};

export const LOOK_BADGE: Record<PullLook, string> = {
  open: 'bg-success text-success-fg',
  draft: 'bg-text/[0.14] text-text',
  merged: 'bg-merged text-merged-fg',
  closed: 'bg-danger text-danger-fg',
};

export function PullIcon({ look, className }: { look: PullLook; className?: string }) {
  const Icon = {
    open: GitPullRequest,
    draft: GitPullRequestDraft,
    merged: GitMerge,
    closed: GitPullRequestClosed,
  }[look];
  return <Icon aria-hidden className={cn('shrink-0', LOOK_TEXT[look], className)} />;
}

/** How the checks went (nothing when there are none). */
export function ChecksIcon({ state, className }: { state: CheckState | null; className?: string }) {
  const { t } = useTranslation();
  const look = checksLook(state);
  if (!look) return null;
  const Icon = { success: CircleCheck, failure: CircleX, pending: CircleDashed }[look];
  const tone = { success: 'text-success', failure: 'text-danger', pending: 'text-warning' }[look];
  const label = t(`github.checks.${look}`);
  return (
    <span title={label} data-github-checks={look} className="inline-flex shrink-0">
      <Icon aria-label={label} className={cn(tone, className)} />
    </span>
  );
}
