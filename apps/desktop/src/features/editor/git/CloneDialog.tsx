// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * The Clone Repository dialog: the repository's URL, the folder to clone into (on this device
 * or a server) and, on this device, whether to trust the new folder. It stays open while git
 * clones, with its progress and a stop button; git's questions (passwords, host keys) come up
 * in the prompt dialog above it. Outside trusted folders, files that need git filters (Git LFS)
 * are not written: the dialog says so and offers to trust the folder and write them.
 */
import { Channel } from '@tauri-apps/api/core';
import { FolderOpen, Link } from 'lucide-react';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';

import { Button } from '@/components/ui/button';
import { Segmented, Switch } from '@/components/ui/controls';
import { Field, Input } from '@/components/ui/input';
import { Dialog } from '@/components/ui/overlay';
import {
  commands,
  errorMessage,
  isCmdError,
  type GitCloneResult,
  type GitNetEvent,
} from '@/lib/ipc';

import { isSameOrInside } from '../../sftp/paths';
import { useGitHubStatus } from '../github/github';
import { GitHubMark } from '../github/GitHubMark';
import { cloneUrl, RepoPicker, type PickedRepo } from '../github/RepoPicker';
import { LSP_DOC, loadPrefs, savePrefs } from '../lsp/manager';
import { openFolder } from '../open';
import { pickFolder } from '../pickers';
import {
  folderForUrl,
  joinFolder,
  lastCloneParent,
  rememberCloneParent,
  useClone,
  validFolderName,
  type CloneRequest,
} from './clone';
import { NetProgress } from './NetProgress';

interface Progress {
  phase: string | null;
  percent: number | null;
  notice: string | null;
}

type Stage =
  | { kind: 'form' }
  | { kind: 'cloning' }
  | { kind: 'filtered'; result: GitCloneResult }
  | { kind: 'writing'; result: GitCloneResult };

/** Mount once near the root: shows the dialog while one is asked for ([`openClone`]). */
export function CloneHost() {
  const req = useClone((s) => s.req);
  if (!req) return null;
  return <CloneDialog req={req} close={() => useClone.setState({ req: null })} />;
}

/** Adds `folder` to the trusted folders. */
async function trust(folder: string): Promise<void> {
  const prefs = await loadPrefs();
  if (prefs.trusted.includes(folder)) return;
  await savePrefs({ ...prefs, trusted: [...prefs.trusted, folder] });
}

/** Takes `folder` off the trusted folders again. */
async function untrust(folder: string): Promise<void> {
  const prefs = await loadPrefs();
  await savePrefs({ ...prefs, trusted: prefs.trusted.filter((t) => t !== folder) });
}

function CloneDialog({ req, close }: { req: CloneRequest; close: () => void }) {
  const { t } = useTranslation();
  const { source } = req;
  const local = source.type === 'local';
  const [from, setFrom] = useState<'url' | 'github'>(req.from ?? 'url');
  const [url, setUrl] = useState('');
  const [picked, setPicked] = useState<PickedRepo | null>(null);
  const github = useGitHubStatus(from === 'github');
  const [parent, setParent] = useState(req.parent ?? '');
  const [name, setName] = useState('');
  // The name follows the URL until it is edited.
  const [nameEdited, setNameEdited] = useState(false);
  const [trustNew, setTrustNew] = useState(false);
  const [stage, setStage] = useState<Stage>({ kind: 'form' });
  const [progress, setProgress] = useState<Progress>({ phase: null, percent: null, notice: null });
  const [error, setError] = useState<string | null>(null);
  const op = useRef<string | null>(null);
  const trustId = useId();

  // No folder given: the one the last clone went to, else the home folder there.
  useEffect(() => {
    if (parent) return;
    let live = true;
    void lastCloneParent(source)
      .then(async (last) => last ?? (await commands.fsList(source, null)).path)
      .then((folder) => {
        if (live) setParent((p) => p || folder);
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
    // Only once, for the source the dialog opened with.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // The trusted folders, as saved (trusting one updates them).
  const prefs = useQuery({ queryKey: ['settings', LSP_DOC], queryFn: loadPrefs, enabled: local });
  const parentTrusted =
    local &&
    parent.trim() !== '' &&
    (prefs.data?.trusted.some((f) => isSameOrInside(f, parent.trim())) ?? false);

  const shownName = nameEdited ? name : (folderForUrl(url) ?? '');
  const nameOk = validFolderName(shownName);
  // From GitHub, the repository picked there (its URL is kept for the URL field).
  const ready =
    (from === 'url' ? url.trim() !== '' : picked !== null) && parent.trim() !== '' && nameOk;
  const running = stage.kind === 'cloning' || stage.kind === 'writing';

  /** Runs one git operation of the dialog, its progress shown; `null` when it was stopped. */
  const run = async <T,>(
    start: (op: string, events: Channel<GitNetEvent>) => Promise<T>,
  ): Promise<{ value: T } | null> => {
    const id = crypto.randomUUID();
    op.current = id;
    setProgress({ phase: null, percent: null, notice: null });
    const events = new Channel<GitNetEvent>();
    events.onmessage = (e) => {
      if (op.current !== id) return;
      if (e.type === 'progress')
        setProgress((p) => ({ ...p, phase: e.phase, percent: e.percent ?? null }));
      else setProgress((p) => ({ ...p, notice: e.text ?? null }));
    };
    try {
      return { value: await start(id, events) };
    } catch (e) {
      if (isCmdError(e) && e.code === 'cancelled') return null;
      throw e;
    } finally {
      op.current = null;
    }
  };

  const stop = () => {
    if (op.current) void commands.gitStop(op.current);
  };

  /** Closes the dialog and shows the new folder. */
  const finish = (result: GitCloneResult, written: boolean) => {
    close();
    openFolder(source, result.root, req.near);
    const folder = result.root.split(/[\\/]/).pop() ?? result.root;
    if (written) toast.success(t('git.clone.done', { name: folder }));
    else toast.warning(t('git.clone.notWritten', { name: folder }));
  };

  const clone = async () => {
    if (!ready || running) return;
    const at = parent.trim();
    const dest = joinFolder(source, at, shownName);
    const trusting = local && trustNew && !parentTrusted;
    setError(null);
    setStage({ kind: 'cloning' });
    try {
      if (trusting) await trust(dest);
      const ran = await run((id, events) =>
        commands.gitClone(source, url.trim(), at, shownName, id, events),
      );
      if (!ran) {
        if (trusting) await untrust(dest);
        setStage({ kind: 'form' });
        setError(t('git.stopped', { action: t('git.clone.cloning') }));
        return;
      }
      void rememberCloneParent(source, at);
      const result = ran.value;
      if (result.checkedOut) finish(result, true);
      else setStage({ kind: 'filtered', result });
    } catch (e) {
      if (trusting) await untrust(dest).catch(() => undefined);
      setStage({ kind: 'form' });
      setError(errorMessage(e));
    }
  };

  const writeFiles = async (result: GitCloneResult) => {
    setError(null);
    setStage({ kind: 'writing', result });
    try {
      await trust(result.root);
      const done = await run((id, events) =>
        commands.gitCloneCheckout(source, result.root, id, events),
      );
      if (!done) {
        setStage({ kind: 'filtered', result });
        setError(t('git.stopped', { action: t('git.clone.writing') }));
        return;
      }
      finish(result, true);
    } catch (e) {
      setStage({ kind: 'filtered', result });
      setError(errorMessage(e));
    }
  };

  const onOpenChange = (open: boolean) => {
    if (open) return;
    if (running) {
      stop();
      return;
    }
    if (stage.kind === 'filtered') finish(stage.result, false);
    else close();
  };

  if (stage.kind === 'filtered' || stage.kind === 'writing') {
    const r = stage.result;
    const folder = r.root.split(/[\\/]/).pop() ?? r.root;
    return (
      <Dialog
        open
        onOpenChange={onOpenChange}
        title={t('git.clone.filteredTitle', { name: folder })}
        footer={
          <>
            <Button variant="ghost" disabled={running} onClick={() => finish(r, false)}>
              {t('git.clone.notNow')}
            </Button>
            <Button variant="primary" disabled={running} onClick={() => void writeFiles(r)}>
              {t('git.clone.trustAndWrite')}
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-3 text-[13px]">
          <p className="text-muted">
            {r.filtered === null
              ? t('git.clone.filteredUnknown')
              : t('git.clone.filteredBody', { count: r.filtered })}
          </p>
          {r.filteredPaths.length ? (
            <ul className="bg-text/[0.04] max-h-32 overflow-y-auto rounded-[var(--radius-control)] px-3 py-2 font-mono text-[12px]">
              {r.filteredPaths.map((p) => (
                <li key={p} className="truncate">
                  {p}
                </li>
              ))}
              {r.filtered !== null && r.filtered > r.filteredPaths.length ? (
                <li className="text-subtle font-sans">
                  {t('git.clone.more', { count: r.filtered - r.filteredPaths.length })}
                </li>
              ) : null}
            </ul>
          ) : null}
          <p className="text-muted">{t('git.clone.trustExplain', { folder: r.root })}</p>
          {stage.kind === 'writing' ? (
            <NetProgress
              label={t('git.clone.writing')}
              phase={progress.phase}
              percent={progress.percent}
              notice={progress.notice}
              onStop={stop}
            />
          ) : null}
          {error ? (
            <p className="text-danger text-[12.5px]" role="alert">
              {error}
            </p>
          ) : null}
        </div>
      </Dialog>
    );
  }

  return (
    <Dialog
      open
      onOpenChange={onOpenChange}
      title={t('git.clone.title')}
      description={local ? t('git.clone.descLocal') : t('git.clone.descServer')}
      footer={
        <>
          <Button variant="ghost" onClick={() => (running ? stop() : close())}>
            {running ? t('git.stop') : t('common.cancel')}
          </Button>
          <Button variant="primary" disabled={!ready || running} onClick={() => void clone()}>
            {t('git.clone.clone')}
          </Button>
        </>
      }
    >
      <form
        className="flex flex-col gap-3.5"
        onSubmit={(e) => {
          e.preventDefault();
          void clone();
        }}
      >
        <fieldset disabled={running} className="flex flex-col gap-3.5">
          <Segmented
            ariaLabel={t('git.clone.from')}
            className="self-start"
            value={from}
            onChange={setFrom}
            options={[
              { value: 'url', label: t('git.clone.fromUrl'), icon: <Link /> },
              { value: 'github', label: 'GitHub', icon: <GitHubMark /> },
            ]}
          />
          {from === 'url' ? (
            <Field label={t('git.clone.url')} hint={t('git.clone.urlHint')}>
              {(id) => (
                <Input
                  id={id}
                  autoFocus
                  spellCheck={false}
                  autoCapitalize="off"
                  autoCorrect="off"
                  value={url}
                  placeholder="https://github.com/owner/repository.git"
                  onChange={(e) => {
                    setUrl(e.target.value);
                    setPicked(null);
                  }}
                />
              )}
            </Field>
          ) : (
            <div className="flex flex-col gap-1.5">
              <RepoPicker
                value={picked}
                onPick={(r) => {
                  setPicked(r);
                  setUrl(cloneUrl(github.data, r));
                }}
              />
              {picked ? (
                <p className="text-subtle text-[12px] break-all" data-github-clone-url>
                  {t('git.clone.fromGitHub', { url })}
                </p>
              ) : null}
            </div>
          )}
          <Field label={t('git.clone.parent')}>
            {(id) => (
              <div className="flex gap-2">
                <Input
                  id={id}
                  spellCheck={false}
                  value={parent}
                  className="min-w-0 flex-1"
                  onChange={(e) => setParent(e.target.value)}
                />
                <Button
                  type="button"
                  variant="secondary"
                  aria-label={t('git.clone.browse')}
                  onClick={() =>
                    void pickFolder(source, parent.trim() || undefined).then((p) => {
                      if (p) setParent(p);
                    })
                  }
                >
                  <FolderOpen className="size-4" />
                </Button>
              </div>
            )}
          </Field>
          <Field
            label={t('git.clone.name')}
            error={shownName && !nameOk ? t('git.clone.badName') : undefined}
            hint={
              shownName && parent.trim()
                ? t('git.clone.into', { path: joinFolder(source, parent.trim(), shownName) })
                : undefined
            }
          >
            {(id) => (
              <Input
                id={id}
                spellCheck={false}
                value={shownName}
                onChange={(e) => {
                  setNameEdited(true);
                  setName(e.target.value);
                }}
              />
            )}
          </Field>
          {local ? (
            parentTrusted ? (
              <p className="text-subtle text-[12px]">{t('git.clone.inTrusted')}</p>
            ) : (
              <div className="flex items-start justify-between gap-3">
                <span className="flex flex-col gap-0.5">
                  <label htmlFor={trustId} className="text-[12.5px] font-medium">
                    {t('git.clone.trust')}
                  </label>
                  <span className="text-subtle text-xs">{t('git.clone.trustHint')}</span>
                </span>
                <Switch id={trustId} checked={trustNew} onCheckedChange={setTrustNew} />
              </div>
            )
          ) : null}
        </fieldset>
        {stage.kind === 'cloning' ? (
          <NetProgress
            label={t('git.clone.cloning')}
            phase={progress.phase}
            percent={progress.percent}
            notice={progress.notice}
            onStop={stop}
          />
        ) : null}
        {error ? (
          <p className="text-danger text-[12.5px]" role="alert">
            {error}
          </p>
        ) : null}
        {/* Enter submits. */}
        <button type="submit" hidden />
      </form>
    </Dialog>
  );
}
