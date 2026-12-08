// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * The Publish to GitHub dialog: where the new repository goes (the account or one of its
 * organizations, on one of the hosts the GitHub CLI is logged in to), its name, description
 * and visibility. Creates it empty, then adds it to the local repository as a remote.
 */
import { useQuery } from '@tanstack/react-query';
import { Globe, Lock } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { Button } from '@/components/ui/button';
import { Segmented, Select } from '@/components/ui/controls';
import { Field, Input } from '@/components/ui/input';
import { Dialog } from '@/components/ui/overlay';
import { commands, errorMessage } from '@/lib/ipc';

import { useGitHubStatus } from './github';
import { GitHubGate } from './GitHubGate';
import { addGitHubRemote, repoNameFor, usePublish, validRepoName } from './publish';
import { cloneUrl, loggedInHosts, myReposKey } from './RepoPicker';
import { queryClient } from '@/lib/queries';
import type { Repo } from '../git/status';

/** Mount once near the root: shows the dialog while one is asked for. */
export function PublishHost() {
  const req = usePublish((s) => s.req);
  if (!req) return null;
  const done = (remote: string | null) => {
    usePublish.setState({ req: null });
    req.resolve(remote);
  };
  return <PublishDialog key={req.repo.key} repo={req.repo} done={done} />;
}

const ownersKey = (host: string) => ['githubOwners', host];

function PublishDialog({ repo, done }: { repo: Repo; done: (remote: string | null) => void }) {
  const { t } = useTranslation();
  const status = useGitHubStatus();
  const hosts = loggedInHosts(status.data);
  const [chosenHost, setHost] = useState<string | null>(null);
  const host = chosenHost && hosts.includes(chosenHost) ? chosenHost : (hosts[0] ?? 'github.com');
  const owners = useQuery({
    queryKey: ownersKey(host),
    queryFn: () => commands.githubOwners(host),
    enabled: hosts.includes(host),
    staleTime: 5 * 60_000,
    retry: false,
  });
  const folder = repo.status.root.split(/[\\/]/).filter(Boolean).pop() ?? '';
  const [org, setOrg] = useState<string>('');
  const [name, setName] = useState(() => repoNameFor(folder));
  const [description, setDescription] = useState('');
  const [visibility, setVisibility] = useState<'private' | 'public'>('private');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const nameOk = validRepoName(name.trim());
  const login = owners.data?.login;
  const ready = Boolean(login) && nameOk && !busy;

  const publish = async () => {
    if (!ready || !login) return;
    setBusy(true);
    setError(null);
    try {
      const made = await commands.githubCreateRepo(host, {
        org: org || null,
        name: name.trim(),
        description,
        private: visibility === 'private',
      });
      void queryClient.invalidateQueries({ queryKey: myReposKey(host) });
      const url = cloneUrl(status.data, { host, owner: made.owner, name: made.name });
      let remote: string;
      try {
        remote = await addGitHubRemote(repo, url);
      } catch (e) {
        // Made on GitHub, but not added here: say so, with the address to add by hand.
        setError(t('github.publish.notAdded', { url, error: errorMessage(e) }));
        setBusy(false);
        return;
      }
      done(remote);
    } catch (e) {
      setError(errorMessage(e));
      setBusy(false);
    }
  };

  return (
    <Dialog
      open
      onOpenChange={(o) => (o || busy ? undefined : done(null))}
      title={t('github.publish.title')}
      description={t('github.publish.description', { folder })}
      footer={
        <>
          <Button variant="ghost" disabled={busy} onClick={() => done(null)}>
            {t('common.cancel')}
          </Button>
          <Button
            variant="primary"
            data-github-publish
            disabled={!ready}
            loading={busy}
            onClick={() => void publish()}
          >
            {t('github.publish.button')}
          </Button>
        </>
      }
    >
      <GitHubGate host={host} error={owners.error} retryKey={ownersKey(host)}>
        <form
          className="flex flex-col gap-3.5"
          onSubmit={(e) => {
            e.preventDefault();
            void publish();
          }}
        >
          <fieldset disabled={busy} className="flex flex-col gap-3.5">
            {hosts.length > 1 ? (
              <Field label={t('github.clone.host')}>
                {(id) => (
                  <Select
                    id={id}
                    value={host}
                    onChange={(e) => {
                      setHost(e.target.value);
                      setOrg('');
                      setError(null);
                    }}
                  >
                    {hosts.map((h) => (
                      <option key={h} value={h}>
                        {h}
                      </option>
                    ))}
                  </Select>
                )}
              </Field>
            ) : null}
            <div className="grid grid-cols-1 gap-3.5 min-[30rem]:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
              <Field label={t('github.clone.owner')}>
                {(id) => (
                  <Select
                    id={id}
                    data-github-publish-owner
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
            <Field label={t('github.publish.descriptionLabel')} hint={t('github.publish.optional')}>
              {(id) => (
                <Input
                  id={id}
                  value={description}
                  maxLength={350}
                  onChange={(e) => setDescription(e.target.value)}
                />
              )}
            </Field>
            <div className="flex flex-col gap-1.5">
              <Segmented
                ariaLabel={t('github.publish.visibility')}
                className="self-start"
                value={visibility}
                onChange={setVisibility}
                options={[
                  { value: 'private', label: t('github.publish.private'), icon: <Lock /> },
                  { value: 'public', label: t('github.publish.public'), icon: <Globe /> },
                ]}
              />
              <p className="text-subtle text-[12px]">
                {visibility === 'private'
                  ? t('github.publish.privateHint', { owner: org || (login ?? '') })
                  : t('github.publish.publicHint')}
              </p>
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
