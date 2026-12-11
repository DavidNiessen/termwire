// SPDX-License-Identifier: GPL-3.0-or-later
/** The letter of a git change (`M`, `A`, `U`, `D`, `C`…) in its colour, as in VS Code. */
import { useTranslation } from 'react-i18next';

import { cn } from '@/lib/cn';
import type { GitChange } from '@/lib/ipc';

import { TONE_TEXT } from '../../files/FileTree';
import { changeLetter, changeTone } from './status';

export function GitLetter({ change, className }: { change: GitChange; className?: string }) {
  const { t } = useTranslation();
  return (
    <span
      title={t(`git.change.${change}`)}
      data-git-letter={changeLetter(change)}
      className={cn(
        'font-mono text-[11px] font-semibold',
        TONE_TEXT[changeTone(change)],
        className,
      )}
    >
      {changeLetter(change)}
    </span>
  );
}
