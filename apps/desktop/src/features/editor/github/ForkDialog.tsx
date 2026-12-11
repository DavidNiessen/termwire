// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * The Fork dialog: who the fork belongs to (the account or one of its organizations), its name,
 * and how it joins the local repository's remotes. Forks on GitHub, then sets up the remotes.
 */
import { useQuery } from '@tanstack/react-query';
import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { Button } from '@/components/ui/button';
import { Select } from '@/components/ui/controls';
import { Field, Input } from '@/components/ui/input';
import { Dialog } from '@/components/ui/overlay';
import { cn } from '@/lib/cn';
import { commands, errorMessage } from '@/lib/ipc';
import { queryClient } from '@/lib/queries';

import { remotesKey, type Repo } from '../git/status';
import { applyForkPlan, forkPlan, remoteNames, useFork, type ForkRemotes } from './fork';
import type { RepoOnGitHub } from './github';
import { useGitHubStatus } from './github';
import { GitHubGate } from './GitHubGate';
import { validRepoName } from './publish';
import { cloneUrl, myReposKey } from './RepoPicker';

/** Mount once near the root: shows the dialog while one is asked for. */
export function ForkHost() {
  const req = useFork((s) => s.req);
  if (!req) return null;
  return (
    <ForkDialog
      key={req.repo.key}
      repo={req.repo}
      on={req.on}
      close={() => useFork.setState({ req: null })}
    />
  );
}

const ownersKey = (host: string) => ['githubOwners', host];

function ForkDialog({ repo, on, close }: { repo: Repo; on: RepoOnGitHub; close: () => void }) {
  const { t } = useTranslation();
  const ids = useId();
  const source = on.repo;
  const host = source.host;
  const status = useGitHubStatus();
  const owners = useQuery({
    queryKey: ownersKey(host),
    queryFn: () => commands.githubOwners(host),
    staleTime: 5 * 60_000,
    retry: false,
  });
  const remotes = useQuery({
    queryKey: remotesKey(repo.key),
    queryFn: () => commands.gitRemotes(repo.source, repo.status.root),
    staleTime: 60_000,
  });
  const [org, setOrg] = useState('');
  const [name, setName] = useState(source.name);
  const [how, setHow] = useState<ForkRemotes>('swap');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const login = owners.data?.login;
  const owner = org || (login ?? '');
  const names = remoteNames(remotes.data ?? []);
  const swapPlan = forkPlan(names, on.remote, owner, 'swap');
  const chosen = how === 'swap' && !swapPlan ? 'beside' : how;
  const plan = forkPlan(names, on.remote, owner, chosen);
  const nameOk = validRepoName(name.trim());
  // Your own repository cannot be forked into your own account.
  const itself = owner.toLowerCase() === source.owner.toLowerCase();
  const ready = Boolean(login) && Boolean(remotes.data) && nameOk && !itself && !busy;

  const fork = async () => {
    if (!ready || !plan) return;
    setBusy(true);
    setError(null);
    let made;
    try {
      made = await commands.githubFork(
        { host, owner: source.owner, name: source.name },
        { org: org || null, name: name.trim() === source.name ? null : name.trim() },
      );
    } catch (e) {
      setError(errorMessage(e));
      setBusy(false);
      return;
    }
    void queryClient.invalidateQueries({ queryKey: myReposKey(host) });
    const id = `${made.owner}/${made.name}`;
    // The fork's own owner: GitHub may have named it differently (an existing fork).
    const final = forkPlan(names, on.remote, made.owner, chosen) ?? plan;
    try {
      await applyForkPlan(repo, final, cloneUrl(status.data, { host, ...made }), id);
      close();
    } catch (e) {
      setError(t('github.fork.notAdded', { fork: id, error: errorMessage(e) }));
      setBusy(false);
    }
  };

  const option = (value: ForkRemotes, title: string, text: string, disabled = false) => (
    <label
      className={cn(
        'border-border grid cursor-pointer grid-cols-[auto_minmax(0,1fr)] items-start gap-x-2.5 gap-y-0.5 rounded-[var(--radius-card)] border px-3 py-2.5 text-[13px]',
        chosen === value && 'border-accent bg-accent/[0.06]',
        disabled && 'cursor-not-allowed opacity-50',
      )}
    >
      <input
        type="radio"
        name={`${ids}-how`}
        value={value}
        checked={chosen === value}
        disabled={disabled}
        onChange={() => setHow(value)}
        className="accent-accent row-span-2 mt-0.5 size-3.5"
      />
      <span className="text-text font-semibold">{title}</span>
      <span className="text-subtle text-[12px] break-words">{text}</span>
    </label>
  );

  return (
    <Dialog
      open
      onOpenChange={(o) => (o || busy ? undefined : close())}
      title={t('github.fork.title', { repo: `${source.owner}/${source.name}` })}
      description={t('github.fork.description')}
      footer={
        <>
          <Button variant="ghost" disabled={busy} onClick={close}>
            {t('common.cancel')}
          </Button>
          <Button
            variant="primary"
            data-github-fork
            disabled={!ready}
            loading={busy}
            onClick={() => void fork()}
          >
            {t('github.fork.button')}
          </Button>
        </>
      }
    >
      <GitHubGate host={host} error={owners.error} retryKey={ownersKey(host)}>
        <form
          className="flex flex-col gap-3.5"
          onSubmit={(e) => {
            e.preventDefault();
            void fork();
          }}
        >
          <fieldset disabled={busy} className="flex flex-col gap-3.5">
            <div className="grid grid-cols-1 gap-3.5 min-[30rem]:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
              <Field
                label={t('github.clone.owner')}
                error={itself && login ? t('github.fork.itself') : undefined}
              >
                {(id) => (
                  <Select
                    id={id}
                    className="truncate"
                    value={org}
                    disabled={!login}
                    onChange={(e) => {
                      setOrg(e.target.value);
                      setError(null);
                    }}
                  >
                    <option value="">{login ?? t('common.loading')}</option>
                    {(owners.data?.orgs ?? []).map((o) => (
                      <option key={o} value={o}>
                        {o}
                      </option>
                    ))}
                  </Select>
                )}
              </Field>
              <Field
                label={t('github.publish.name')}
                error={name.trim() && !nameOk ? t('github.publish.badName') : undefined}
              >
                {(id) => (
                  <Input
                    id={id}
                    autoFocus
                    spellCheck={false}
                    autoCapitalize="off"
                    autoCorrect="off"
                    value={name}
                    onChange={(e) => {
                      setName(e.target.value);
                      setError(null);
                    }}
                  />
                )}
              </Field>
            </div>
            <div
              role="radiogroup"
              aria-label={t('github.fork.remotes')}
              className="flex flex-col gap-2"
            >
              <span className="text-text text-[12.5px] font-medium">
                {t('github.fork.remotes')}
              </span>
              {option(
                'swap',
                t('github.fork.swap', { remote: on.remote }),
                swapPlan
                  ? t('github.fork.swapHint', { remote: on.remote })
                  : t('github.fork.swapTaken'),
                !swapPlan,
              )}
              {option(
                'beside',
                t('github.fork.beside', {
                  remote: forkPlan(names, on.remote, owner, 'beside')?.add ?? owner,
                }),
                t('github.fork.besideHint', { remote: on.remote }),
              )}
            </div>
          </fieldset>
          {error ? (
            <p className="text-danger text-[12.5px] break-words" role="alert">
              {error}
            </p>
          ) : null}
          <button type="submit" hidden />
        </form>
      </GitHubGate>
    </Dialog>
  );
}
