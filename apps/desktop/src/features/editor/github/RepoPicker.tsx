// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Picking one of the repositories the GitHub account can reach (its own, those it collaborates
 * on and its organizations'), for the Clone Repository dialog. Read through the GitHub CLI.
 */
import { useQuery } from '@tanstack/react-query';
import { Command } from 'cmdk';
import { Archive, BookMarked, Check, GitFork, Lock } from 'lucide-react';
import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { Select } from '@/components/ui/controls';
import { cn } from '@/lib/cn';
import { commands, type GitHubStatus, type MyRepo } from '@/lib/ipc';

import { relativeTime } from '../git/format';
import { useGitHubStatus } from './github';
import { GitHubGate } from './GitHubGate';
import { epochOf } from './pulls';

/** A repository picked on a host. */
export interface PickedRepo {
  host: string;
  owner: string;
  name: string;
}

export const myReposKey = (host: string) => ['githubMyRepos', host];

/** The hosts the GitHub CLI is logged in to, github.com first. */
export function loggedInHosts(status: GitHubStatus | undefined): string[] {
  const hosts = [...new Set((status?.accounts ?? []).map((a) => a.host))];
  return hosts.sort((a, b) =>
    a === 'github.com' ? -1 : b === 'github.com' ? 1 : a.localeCompare(b),
  );
}

/**
 * The host a GitHub dialog works on: the one chosen while the CLI is still logged in to it, else
 * the first logged-in one (github.com when there is none), and whether it is logged in.
 */
export function pickHost(
  hosts: readonly string[],
  chosen: string | null,
): { host: string; loggedIn: boolean } {
  const known = new Set(hosts);
  const host = chosen !== null && known.has(chosen) ? chosen : (hosts[0] ?? 'github.com');
  return { host, loggedIn: known.has(host) };
}

/** The logged-in hosts, the host a dialog works on (see [`pickHost`]) and how to choose another. */
export function useGitHubHost() {
  const status = useGitHubStatus();
  const hosts = loggedInHosts(status.data);
  const [chosen, setHost] = useState<string | null>(null);
  return { status, hosts, setHost, ...pickHost(hosts, chosen) };
}

/** The URL to clone `r` with: over ssh when the account uses ssh for git, else https. */
export function cloneUrl(status: GitHubStatus | undefined, r: PickedRepo): string {
  const accounts = (status?.accounts ?? []).filter((a) => a.host === r.host);
  const account = accounts.find((a) => a.active) ?? accounts[0];
  return account?.protocol === 'ssh'
    ? `git@${r.host}:${r.owner}/${r.name}.git`
    : `https://${r.host}/${r.owner}/${r.name}.git`;
}

/** The repositories in `repos` whose name, owner or description contain every word of `text`. */
export function filterRepos(repos: MyRepo[], text: string, owner: string | null): MyRepo[] {
  const words = text.toLowerCase().split(/\s+/).filter(Boolean);
  return repos.filter((r) => {
    if (owner && r.owner !== owner) return false;
    const hay = `${r.owner}/${r.name} ${r.description ?? ''}`.toLowerCase();
    return words.every((w) => hay.includes(w));
  });
}

export function RepoPicker({
  value,
  onPick,
}: {
  value: PickedRepo | null;
  onPick: (r: PickedRepo) => void;
}) {
  const { t, i18n } = useTranslation();
  const { hosts, host, loggedIn, setHost } = useGitHubHost();
  const [text, setText] = useState('');
  const [owner, setOwner] = useState<string | null>(null);
  const [now] = useState(Date.now);
  const repos = useQuery({
    queryKey: myReposKey(host),
    queryFn: () => commands.githubMyRepos(host),
    enabled: loggedIn,
    staleTime: 5 * 60_000,
    retry: false,
  });
  const all = useMemo(() => repos.data?.repos ?? [], [repos.data]);
  const owners = useMemo(() => {
    const login = repos.data?.login;
    const set = [...new Set(all.map((r) => r.owner))];
    // Your own first, then the others by name.
    return set.sort((a, b) => (a === login ? -1 : b === login ? 1 : a.localeCompare(b)));
  }, [all, repos.data?.login]);
  const shown = filterRepos(all, text, owner && owners.includes(owner) ? owner : null);
  const key = (r: { owner: string; name: string }) => `${r.owner}/${r.name}`;
  const picked = value?.host === host ? key(value) : null;

  return (
    <div data-github-repo-picker className="flex flex-col gap-2">
      {hosts.length > 1 ? (
        <Select
          aria-label={t('github.clone.host')}
          value={host}
          onChange={(e) => {
            setHost(e.target.value);
            setOwner(null);
          }}
        >
          {hosts.map((h) => (
            <option key={h} value={h}>
              {h}
            </option>
          ))}
        </Select>
      ) : null}
      <GitHubGate host={host} error={repos.error} retryKey={myReposKey(host)}>
        <Command
          shouldFilter={false}
          loop
          value={picked ?? ''}
          label={t('github.clone.list')}
          className="flex min-h-0 flex-col gap-2"
        >
          <div className="flex gap-2">
            <Command.Input
              value={text}
              onValueChange={setText}
              autoFocus
              placeholder={t('github.clone.search')}
              className="border-border-input bg-surface-2 text-text placeholder:text-subtle focus:border-accent focus:ring-accent-soft h-8 min-w-0 flex-1 rounded-[var(--radius-control)] border px-2.5 text-[13px] outline-none focus:ring-2 pointer-coarse:h-11 pointer-coarse:text-[15px]"
            />
            {owners.length > 1 ? (
              <div className="w-[clamp(7.5rem,35%,11rem)] shrink-0">
                <Select
                  aria-label={t('github.clone.owner')}
                  className="truncate"
                  value={owner ?? ''}
                  onChange={(e) => setOwner(e.target.value || null)}
                >
                  <option value="">{t('github.clone.allOwners')}</option>
                  {owners.map((o) => (
                    <option key={o} value={o}>
                      {o}
                    </option>
                  ))}
                </Select>
              </div>
            ) : null}
          </div>
          <Command.List className="border-border max-h-[min(40dvh,18rem)] min-h-24 overflow-y-auto rounded-[var(--radius-card)] border p-1">
            {repos.isLoading ? (
              <Command.Loading>
                <p className="text-subtle py-6 text-center text-[13px]">{t('common.loading')}</p>
              </Command.Loading>
            ) : shown.length === 0 ? (
              <p className="text-subtle py-6 text-center text-[13px]">
                {all.length === 0 ? t('github.clone.none') : t('palette.empty')}
              </p>
            ) : null}
            {shown.map((r) => {
              const k = key(r);
              const Icon = r.private ? Lock : r.fork ? GitFork : BookMarked;
              return (
                <Command.Item
                  key={k}
                  value={k}
                  data-github-repo={k}
                  data-picked={k === picked ? 'true' : undefined}
                  onSelect={() => onPick({ host, owner: r.owner, name: r.name })}
                  className={cn(
                    'data-[selected=true]:bg-text/[0.08] flex min-h-11 cursor-default items-start gap-2.5 rounded-[var(--radius-tab)] px-2.5 py-2 text-[13px]',
                    k === picked && 'bg-accent/[0.10] data-[selected=true]:bg-accent/[0.14]',
                  )}
                >
                  <Icon
                    aria-label={
                      r.private
                        ? t('github.clone.private')
                        : r.fork
                          ? t('github.clone.fork')
                          : t('github.clone.public')
                    }
                    className="text-subtle mt-0.5 size-3.5 shrink-0"
                  />
                  <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                    <span className="flex min-w-0 items-center gap-1.5">
                      <span className="min-w-0 truncate">
                        <span className="text-muted">{r.owner}/</span>
                        <span className="text-text font-semibold">{r.name}</span>
                      </span>
                      {r.archived ? (
                        <span className="text-warning border-warning/40 inline-flex shrink-0 items-center gap-1 rounded-[5px] border px-1.5 text-[10.5px] font-medium">
                          <Archive className="size-2.5" />
                          {t('github.clone.archived')}
                        </span>
                      ) : null}
                    </span>
                    {r.description ? (
                      <span className="text-subtle truncate text-[12px]">{r.description}</span>
                    ) : null}
                  </span>
                  {k === picked ? (
                    <Check className="text-accent-text mt-0.5 size-4 shrink-0" />
                  ) : r.pushedAt ? (
                    <span className="text-subtle mt-0.5 shrink-0 text-[11.5px] tabular-nums">
                      {relativeTime(epochOf(r.pushedAt), now, i18n.language)}
                    </span>
                  ) : null}
                </Command.Item>
              );
            })}
          </Command.List>
          {repos.data && repos.data.total > all.length ? (
            <p className="text-subtle text-[12px]">
              {t('github.clone.limited', { count: all.length, total: repos.data.total })}
            </p>
          ) : null}
        </Command>
      </GitHubGate>
    </div>
  );
}
