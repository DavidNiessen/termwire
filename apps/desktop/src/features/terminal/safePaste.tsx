// SPDX-License-Identifier: GPL-3.0-or-later
import type { Terminal } from '@xterm/xterm';

import { askConfirm } from '@/components/ask';
import i18n from '@/lib/i18n';
import { commands } from '@/lib/ipc';

import { reviewPaste } from './pasteGuard';
import { pasteKeys, sanitizePaste, visibleControls } from './sanitize';

/**
 * Pastes `raw` (from the clipboard) into `term`, the only way text is pasted: without
 * bracketed paste marks and control characters (see `sanitizePaste`), as one paste (see
 * `pasteKeys`) that each pane it reaches takes as it can. The user sees the text and confirms
 * first when a pane takes it line by line (`whole` is false: the program does not use bracketed
 * paste and the command is not edited here, so every line break runs what is before it), and,
 * with the paste guard on, when the core rates it as a high-risk command pasted at a shell.
 */
export async function safePaste(
  term: Terminal,
  raw: string,
  guard: boolean,
  whole: boolean,
): Promise<void> {
  const text = sanitizePaste(raw);
  if (!text) return;
  // Rated only where it would run: at a shell, not inside a full-screen program.
  const atShell = guard && term.buffer.active.type === 'normal';
  const risk = atShell ? await commands.termAssessRisk(text).catch(() => null) : null;
  const review = reviewPaste(text, whole, risk);
  if (review) {
    const preview = (
      <span className="bg-text/[0.06] text-text mt-2 block max-h-48 overflow-auto rounded-[6px] p-2 font-mono text-[12px] whitespace-pre">
        {visibleControls(text)}
      </span>
    );
    const ok = await askConfirm(
      review.risk
        ? {
            title: i18n.t('terminal.pasteRisk.title'),
            description: (
              <>
                {i18n.t('terminal.pasteRisk.description')}
                <span className="text-danger mt-2 block text-[12px] font-medium">
                  {i18n.t(`terminal.pasteRisk.level_${review.risk.level}`)}
                </span>
                <span className="mt-1 block">
                  {review.risk.reasons.map((r) => (
                    <span key={r} className="block text-[13px]">
                      • {r}
                    </span>
                  ))}
                </span>
                {review.runsLines ? (
                  <span className="mt-2 block">{i18n.t('terminal.pasteLines.description')}</span>
                ) : null}
                {preview}
              </>
            ),
            confirm: i18n.t('terminal.pasteRisk.confirm'),
            danger: true,
          }
        : {
            title: i18n.t('terminal.pasteLines.title', { count: review.lines }),
            description: (
              <>
                {i18n.t('terminal.pasteLines.description')}
                {preview}
              </>
            ),
            confirm: i18n.t('terminal.pasteLines.confirm'),
          },
    );
    term.focus();
    if (!ok) return;
  }
  // Typed in, as xterm's own paste is: it goes where typed keys go, in order with them.
  term.input(pasteKeys(text), true);
}
