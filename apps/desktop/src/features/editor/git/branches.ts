// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Pure helpers of the branch picker: whether a new branch (or tag) name is one git accepts (the
 * rules of `git check-ref-format --branch`; the core checks again) and what a branch switch does.
 */
import type { GitBranch } from '@/lib/ipc';

/**
 * Whether git refuses `name` as the name of a branch or tag: the rules of
 * `git check-ref-format` (the core checks again), and never an option or `HEAD`.
 */
export function refNameInvalid(name: string): boolean {
  return (
    name.length > 255 ||
    name.startsWith('-') ||
    name === '@' ||
    name === 'HEAD' ||
    name.includes('..') ||
    name.includes('@{') ||
    name.includes('//') ||
    name.startsWith('/') ||
    name.endsWith('/') ||
    name.endsWith('.') ||
    // Control characters, spaces and the characters git reserves for revision expressions.
    // eslint-disable-next-line no-control-regex
    /[\u0000- \u007f~^:?*[\\]/.test(name) ||
    name.split('/').some((c) => c.startsWith('.') || c.endsWith('.lock'))
  );
}

/** Why `name` cannot name a new branch (an i18n key under `git.`), or `null` when it can. */
export function branchNameProblem(name: string, existing: GitBranch[]): string | null {
  if (name === '') return 'branchNameEmpty';
  if (refNameInvalid(name)) return 'branchNameInvalid';
  if (existing.some((b) => !b.remote && b.name === name)) return 'branchNameTaken';
  return null;
}

/** The local branch a remote-tracking branch is checked out as: `origin/a/b` → `a/b`. */
export function localNameOf(remote: GitBranch): string {
  const i = remote.name.indexOf('/');
  return i < 0 ? remote.name : remote.name.slice(i + 1);
}

/** What switching to `b` runs: a local branch as it is; a remote one as a tracking branch. */
export interface SwitchTarget {
  /** The local branch switched to. */
  branch: string;
  /** Where a new branch starts (`HEAD`, a full ref name); `null` for an existing branch. */
  start: string | null;
  /** Track `start` (a remote branch). */
  track: boolean;
}

/**
 * How to switch to `b`: a remote branch whose local branch exists switches to that one,
 * otherwise a local branch tracking it is created.
 */
export function switchTargetOf(b: GitBranch, all: GitBranch[]): SwitchTarget {
  if (!b.remote) return { branch: b.name, start: null, track: false };
  const local = localNameOf(b);
  if (all.some((x) => !x.remote && x.name === local))
    return { branch: local, start: null, track: false };
  return { branch: local, start: b.refname, track: true };
}

/** The files listed in git's "would be overwritten by checkout" error (at most `max`). */
export function overwrittenFiles(message: string, max = 8): string[] {
  const files: string[] = [];
  let listing = false;
  for (const raw of message.split('\n')) {
    const line = raw.trim();
    if (/would be (overwritten|removed) by/.test(line)) listing = true;
    else if (/^(Please|Aborting|error:|fatal:)/.test(line)) listing = false;
    else if (listing && line) files.push(line);
  }
  return files.slice(0, max);
}
