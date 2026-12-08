// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * The GitHub repository behind a git remote, and the web pages of what is in it: the
 * repository, a branch, a file (at lines), a folder, a commit, a pull request.
 *
 * Remotes are read as git writes them: `https://github.com/owner/repo.git`,
 * `git@github.com:owner/repo.git`, `ssh://git@github.com/owner/repo`… A host is GitHub when it
 * is github.com, a GitHub Enterprise Cloud host (`*.ghe.com`), or one the GitHub CLI is logged
 * in to (an Enterprise server).
 */

/** A repository on GitHub. */
export interface GitHubRepoRef {
  /** `github.com`, or an Enterprise host. */
  host: string;
  owner: string;
  name: string;
}

/** Lines of a file, 1-based (`end` included). */
export interface LineSpan {
  start: number;
  end: number;
}

const NAME = /^[A-Za-z0-9._-]{1,100}$/;

/** The host as GitHub's pages have it: lower case, github.com for its ssh-over-443 host. */
function normHost(host: string): string {
  const h = host.toLowerCase();
  return h === 'ssh.github.com' || h === 'www.github.com' ? 'github.com' : h;
}

/** Whether `host` is GitHub (with `known`: the hosts the GitHub CLI is logged in to). */
export function isGitHubHost(host: string, known: readonly string[] = []): boolean {
  const h = normHost(host);
  return h === 'github.com' || h.endsWith('.ghe.com') || known.some((k) => normHost(k) === h);
}

/** The GitHub repository remote `url` points at; `null` when it is not one. */
export function parseGitHubRemote(
  url: string,
  known: readonly string[] = [],
): GitHubRepoRef | null {
  const u = url.trim();
  let host: string | undefined;
  let path: string | undefined;
  const full =
    /^(?:https?|ssh|git|git\+ssh|ssh\+git):\/\/(?:[^@/]+@)?([^/:]+)(?::\d+)?\/(.+)$/i.exec(u);
  if (full) {
    host = full[1];
    path = full[2];
  } else {
    // scp-like: [user@]host:owner/repo
    const scp = /^(?:[^@/:]+@)?([^/:]+):(?!\/\/)(.+)$/.exec(u);
    if (scp) {
      host = scp[1];
      path = scp[2];
    }
  }
  if (!host || !path || !isGitHubHost(host, known)) return null;
  const parts = path
    .replace(/^\/+|\/+$/g, '')
    .replace(/\.git$/, '')
    .split('/');
  if (parts.length !== 2) return null;
  const [owner, name] = parts as [string, string];
  if (!NAME.test(owner) || !NAME.test(name) || name === '.' || name === '..') return null;
  return { host: normHost(host), owner, name };
}

/**
 * Of a repository's remotes, the GitHub one to use: the remote of the branch's upstream
 * (`origin/main`), else `origin`, else the first that is on GitHub.
 */
export function pickGitHubRemote(
  remotes: readonly { name: string; url: string | null }[],
  upstream: string | null,
  known: readonly string[] = [],
): { remote: string; repo: GitHubRepoRef } | null {
  const on = remotes.flatMap((r) => {
    const repo = r.url ? parseGitHubRemote(r.url, known) : null;
    return repo ? [{ remote: r.name, repo }] : [];
  });
  const tracked = upstream ? on.find((r) => upstream.startsWith(`${r.remote}/`)) : undefined;
  return tracked ?? on.find((r) => r.remote === 'origin') ?? on[0] ?? null;
}

const enc = (path: string) =>
  path
    .split('/')
    .filter((s) => s !== '')
    .map(encodeURIComponent)
    .join('/');

export function repoUrl(r: GitHubRepoRef): string {
  return `https://${r.host}/${encodeURIComponent(r.owner)}/${encodeURIComponent(r.name)}`;
}

/** A branch (or tag, or commit), or folder `path` in it. */
export function treeUrl(r: GitHubRepoRef, ref: string, path = ''): string {
  const p = enc(path);
  return `${repoUrl(r)}/tree/${enc(ref)}${p ? `/${p}` : ''}`;
}

/** File `path` at `ref` (a branch or commit), at `lines` if given. */
export function blobUrl(r: GitHubRepoRef, ref: string, path: string, lines?: LineSpan): string {
  const anchor = !lines
    ? ''
    : lines.end > lines.start
      ? `#L${String(lines.start)}-L${String(lines.end)}`
      : `#L${String(lines.start)}`;
  return `${repoUrl(r)}/blob/${enc(ref)}/${enc(path)}${anchor}`;
}

export function commitUrl(r: GitHubRepoRef, sha: string): string {
  return `${repoUrl(r)}/commit/${encodeURIComponent(sha)}`;
}

export function pullUrl(r: GitHubRepoRef, n: number): string {
  return `${repoUrl(r)}/pull/${String(n)}`;
}

/** The part of a repository's status that says what a link should point at. */
export interface LinkStatus {
  branch: string | null;
  commit: string | null;
  upstream: string | null;
  ahead: number | null;
}

/**
 * What to link to in the repository on remote `remote`: `branch` names the branch as it is on
 * GitHub (when the current branch tracks one there), else the commit; `permalink` is the commit
 * when GitHub has it (nothing to push), so the link keeps pointing at these lines.
 */
export function linkRef(
  s: LinkStatus,
  remote: string,
): { branch: string | null; permalink: string | null } {
  const prefix = `${remote}/`;
  const tracked =
    s.branch && s.upstream?.startsWith(prefix) ? s.upstream.slice(prefix.length) : null;
  const pushed = tracked !== null && (s.ahead ?? 0) === 0;
  return {
    branch: tracked ?? s.commit,
    permalink: pushed ? s.commit : (tracked ?? s.commit),
  };
}

/** The lines a selection covers (one ending at the start of a line leaves that line out). */
export function selectedLines(sel: {
  startLineNumber: number;
  endLineNumber: number;
  endColumn: number;
}): LineSpan {
  const end =
    sel.endLineNumber > sel.startLineNumber && sel.endColumn === 1
      ? sel.endLineNumber - 1
      : sel.endLineNumber;
  return { start: sel.startLineNumber, end };
}
