// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Notifications that programs in the terminal ask for:
 *
 * - `OSC 9 ; <message>` (iTerm2, Windows Terminal, WezTerm, kitty), e.g.
 *   `printf '\e]9;Build done\a'`. ConEmu's `OSC 9 ; <n> ; …` commands (working directory,
 *   progress) are not messages and are left alone;
 * - `OSC 777 ; notify ; <title> ; <body>` (urxvt, VTE, foot).
 *
 * The text comes from the remote side: it is shown as plain text, shortened, never as markup.
 */
import { stripControls } from './sanitize';

export interface ProgramNotification {
  title: string | null;
  body: string;
}

/** Longest title and body shown. */
const MAX_TITLE = 80;
const MAX_BODY = 240;

function clean(text: string, max: number): string {
  const s = stripControls(text).replace(/\s+/g, ' ').trim();
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}

/** The notification in the payload of an `OSC 9` sequence, if it is one. */
export function parseOsc9(data: string): ProgramNotification | null {
  // ConEmu: `9;9;<cwd>`, `4;<state>;<progress>`, `1;…` and so on.
  if (/^\d+(;|$)/.test(data)) return null;
  const body = clean(data, MAX_BODY);
  return body ? { title: null, body } : null;
}

/** The notification in the payload of an `OSC 777` sequence, if it is one. */
export function parseOsc777(data: string): ProgramNotification | null {
  const [kind, title = '', ...rest] = data.split(';');
  if (kind !== 'notify') return null;
  const t = clean(title, MAX_TITLE);
  const body = clean(rest.join(';'), MAX_BODY);
  if (!t && !body) return null;
  return body ? { title: t || null, body } : { title: null, body: t };
}

/**
 * Limits how often notifications are shown: at most `burst` within `windowMs`, so a program
 * printing them in a loop cannot flood the screen.
 */
export function rateLimiter(burst = 3, windowMs = 5000): (now: number) => boolean {
  const times: number[] = [];
  return (now) => {
    while (times.length > 0 && now - (times[0] ?? 0) > windowMs) times.shift();
    if (times.length >= burst) return false;
    times.push(now);
    return true;
  };
}
