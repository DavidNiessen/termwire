// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Termwire's prompt, as Warp's: context chips on a line of their own above the line typed on
 * (Settings → Terminal → Prompt). With the setting on, the integration scripts replace the
 * shell's prompt with an empty line and report what the chips show before each prompt
 * (`OSC 633;P;User=…`, `Host`, `Venv`, `Conda`, `Kube`, `Git`, `GitChanges`); the working
 * directory comes from OSC 7 / `Cwd` as before.
 */

/** What a prompt's chips show: the shell's state when the prompt was drawn. */
export interface PromptContext {
  cwd: string | null;
  /** Home directory, to show the working directory as `~/…`. */
  home: string | null;
  user: string | null;
  host: string | null;
  venv: string | null;
  conda: string | null;
  kube: string | null;
  git: string | null;
  /** Uncommitted changes (lines of `git status --porcelain`). */
  gitChanges: number | null;
  /** The shell (`bash`, `zsh`, …). */
  shell: string | null;
  /** When the prompt was drawn (ms). */
  at: number;
}

export const EMPTY_CONTEXT: PromptContext = {
  cwd: null,
  home: null,
  user: null,
  host: null,
  venv: null,
  conda: null,
  kube: null,
  git: null,
  gitChanges: null,
  shell: null,
  at: 0,
};

export const CHIP_IDS = [
  'cwd',
  'git',
  'gitChanges',
  'user',
  'host',
  'userHost',
  'venv',
  'conda',
  'kube',
  'shell',
  'date',
  'time',
] as const;
export type ChipId = (typeof CHIP_IDS)[number];

/** Warp's default prompt: the working directory, the git branch and its changes. */
export const DEFAULT_CHIPS: ChipId[] = ['cwd', 'git', 'gitChanges'];

/** The chips of a stored setting: known ones, once each, in order. */
export function normalizeChips(value: unknown): ChipId[] {
  if (!Array.isArray(value)) return DEFAULT_CHIPS;
  const known = new Set<string>(CHIP_IDS);
  const out: ChipId[] = [];
  for (const v of value) {
    if (typeof v === 'string' && known.has(v) && !out.includes(v as ChipId)) out.push(v as ChipId);
  }
  return out;
}

/** The properties the scripts report, applied to `ctx`; `false` for other properties. */
export function applyProperty(ctx: PromptContext, key: string, value: string): boolean {
  const v = value.trim() || null;
  switch (key) {
    case 'User':
      ctx.user = v;
      return true;
    case 'Host':
      ctx.host = v;
      return true;
    case 'Shell':
      ctx.shell = v;
      return true;
    case 'Venv':
      ctx.venv = v;
      return true;
    case 'Conda':
      ctx.conda = v;
      return true;
    case 'Kube':
      ctx.kube = v;
      return true;
    case 'Git':
      ctx.git = v;
      return true;
    case 'GitChanges': {
      const n = v === null ? Number.NaN : Number.parseInt(v, 10);
      ctx.gitChanges = Number.isFinite(n) && n >= 0 ? n : null;
      return true;
    }
    default:
      return false;
  }
}

/**
 * The home directory of `user` that `cwd` is in, if it is in one: `/home/<user>`,
 * `/Users/<user>`, `/root` or `C:\\Users\\<user>` (the shell does not report it).
 */
export function homeOf(user: string | null, cwd: string | null): string | null {
  if (!user || !cwd) return null;
  const candidates = [`/home/${user}`, `/Users/${user}`, ...(user === 'root' ? ['/root'] : [])];
  const win = /^([A-Za-z]:)[\\/]Users[\\/]([^\\/]+)/i.exec(cwd);
  if (win?.[1] && win[2]?.toLowerCase() === user.toLowerCase()) {
    candidates.push(`${win[1]}\\Users\\${win[2]}`);
  }
  return candidates.find((h) => shortPath(cwd, h) !== cwd) ?? null;
}

/** `path` with the home directory as `~` (either slash). */
export function shortPath(path: string, home: string | null): string {
  if (!home) return path;
  const h = home.replace(/[\\/]+$/, '');
  if (!h) return path;
  const same = (a: string, b: string) =>
    /^[A-Za-z]:/.test(b) ? a.toLowerCase() === b.toLowerCase() : a === b;
  if (same(path, h)) return '~';
  const head = path.slice(0, h.length);
  const sep = path[h.length];
  if (same(head, h) && (sep === '/' || sep === '\\')) return `~${path.slice(h.length)}`;
  return path;
}

/** The text of chip `id` for `ctx`, or `null` when it has nothing to show. */
export function chipText(id: ChipId, ctx: PromptContext, locale?: string): string | null {
  switch (id) {
    case 'cwd':
      return ctx.cwd ? shortPath(ctx.cwd, ctx.home) : null;
    case 'git':
      return ctx.git;
    case 'gitChanges':
      return ctx.git && ctx.gitChanges !== null ? `± ${String(ctx.gitChanges)}` : null;
    case 'user':
      return ctx.user;
    case 'host':
      return ctx.host;
    case 'userHost':
      return ctx.user && ctx.host ? `${ctx.user}@${ctx.host}` : null;
    case 'venv':
      return ctx.venv;
    case 'conda':
      return ctx.conda;
    case 'kube':
      return ctx.kube;
    case 'shell':
      return ctx.shell;
    case 'date':
      return ctx.at
        ? new Date(ctx.at).toLocaleDateString(locale, {
            year: 'numeric',
            month: 'long',
            day: 'numeric',
          })
        : null;
    case 'time':
      return ctx.at
        ? new Date(ctx.at).toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' })
        : null;
  }
}

/** Example values, for the prompt editor's preview. */
export const SAMPLE_CONTEXT: PromptContext = {
  cwd: '/home/alice/projects/api',
  home: '/home/alice',
  user: 'alice',
  host: 'devbox',
  venv: 'venv',
  conda: 'base',
  kube: 'prod-cluster',
  git: 'main',
  gitChanges: 3,
  shell: 'zsh',
  at: Date.UTC(2026, 6, 12, 15, 48),
};
