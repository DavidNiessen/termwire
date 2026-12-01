// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Triggers: rules that watch the output of terminals for a regular expression and act on a
 * matching line — tell the user, ring the tab's bell, or offer a snippet to run.
 *
 * Only complete lines of output are checked, never the prompt or the command line (with
 * shell integration), and not in full-screen programs. A trigger fires at most once every
 * few seconds per terminal, so a log scrolling past cannot flood the screen.
 */

export type TriggerAction = 'notify' | 'bell' | 'snippet';

/** A trigger as stored in the terminal settings. */
export interface TriggerRule {
  /** Regular expression (JavaScript syntax). */
  pattern: string;
  caseSensitive: boolean;
  action: TriggerAction;
  /** For `snippet`: the snippet offered. */
  snippetId?: string | null;
  /**
   * Only in terminals of hosts whose name or a tag contains this (ignoring case); empty for
   * every terminal, local shells included.
   */
  hosts?: string;
  enabled?: boolean;
}

export interface CompiledTrigger {
  index: number;
  rule: TriggerRule;
  re: RegExp;
}

/** Seconds a trigger waits after firing before it fires again in the same terminal. */
export const COOLDOWN_MS = 5000;
/** Lines longer than this are only matched up to here. */
const MAX_LINE = 2000;

/** The triggers that apply to a terminal, with valid expressions only. */
export function compileTriggers(
  rules: TriggerRule[],
  host: { label: string; tags: string[] } | null,
): CompiledTrigger[] {
  const out: CompiledTrigger[] = [];
  rules.forEach((rule, index) => {
    if (rule.enabled === false || !rule.pattern.trim()) return;
    const scope = rule.hosts?.trim().toLowerCase() ?? '';
    if (scope) {
      if (!host) return;
      const names = [host.label, ...host.tags].map((n) => n.toLowerCase());
      if (!names.some((n) => n.includes(scope))) return;
    }
    try {
      out.push({ index, rule, re: new RegExp(rule.pattern, rule.caseSensitive ? '' : 'i') });
    } catch {
      // An invalid expression never fires (the settings mark it).
    }
  });
  return out;
}

export interface TriggerHit {
  trigger: CompiledTrigger;
  line: string;
}

/**
 * The triggers `line` fires, given when each last fired (`fired`, by index; updated).
 */
export function matchLine(
  triggers: CompiledTrigger[],
  line: string,
  now: number,
  fired: Map<number, number>,
): TriggerHit[] {
  const text = line.length > MAX_LINE ? line.slice(0, MAX_LINE) : line;
  if (!text.trim()) return [];
  const hits: TriggerHit[] = [];
  for (const t of triggers) {
    if (!t.re.test(text)) continue;
    const last = fired.get(t.index);
    if (last !== undefined && now - last < COOLDOWN_MS) continue;
    fired.set(t.index, now);
    hits.push({ trigger: t, line: text.trim() });
  }
  return hits;
}
