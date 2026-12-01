// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Whether the line the cursor is on asks for a login password (`[sudo] password for me:`,
 * `Password:`, `me@host's password:`). The same rule as `term_intel::password_prompt`, which
 * the core checks again before it types the saved password: here it only decides whether to
 * offer it. New-password prompts, passphrases and PINs are not offered.
 */
const NOT_LOGIN = new Set([
  'new',
  'retype',
  're-enter',
  'reenter',
  'again',
  'confirm',
  'verify',
  'passphrase',
  'pin',
]);

export function isPasswordPrompt(raw: string): boolean {
  const line = raw.trimEnd();
  if (!line || line.length > 200 || !line.endsWith(':')) return false;
  const lower = line.toLowerCase();
  const at = lower.lastIndexOf('password');
  if (at < 0) return false;
  const rest = lower.slice(at + 'password'.length, -1).trim();
  if (rest && !(rest.startsWith('for ') && rest.length < 80)) return false;
  const words = lower.split(/[^\p{L}\p{N}-]+/u).filter(Boolean);
  return !words.some((w) => NOT_LOGIN.has(w));
}
