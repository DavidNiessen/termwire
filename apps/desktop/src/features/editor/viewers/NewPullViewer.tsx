// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * The tab that opens a pull request from the current branch of a repository: where it goes
 * (the repository the fork came from, or the repository itself, and a branch of it), its title
 * and description (written, or seen as GitHub will show it), and whether it is a draft. Below,
 * the commits and files it brings, compared locally with the base branch as last fetched.
 */
import { useQuery } from '@tanstack/react-query';
import { Command } from 'cmdk';
import {
  ArrowLeft,
  CircleAlert,
  Eye,
  FileDiff,
  GitBranch,
  GitCommitHorizontal,
  GitFork,
  GitPullRequestArrow,
  GitPullRequestCreate,
  Pencil,
  RefreshCw,
} from 'lucide-react';
import { useEffect, useId, useState, type ReactNode } from 'react';
import { Trans, useTranslation } from 'react-i18next';

import { Button } from '@/components/ui/button';
import { Segmented, Select, Spinner } from '@/components/ui/controls';
import { Input, Textarea } from '@/components/ui/input';
import { Dialog } from '@/components/ui/overlay';
import { cn } from '@/lib/cn';
import { commands, errorMessage, type GitCommit, type GitHubRepo } from '@/lib/ipc';

import { closeDocs } from '../documents';
import { relativeTime, shortHash } from '../git/format';
import { useGitBusy } from '../git/ops';
import { fetchRepo } from '../git/remoteOps';
import { remotesKey, repoFor, useGit, type Repo } from '../git/status';
import { remoteOf } from '../github/checkout';
import { forkOnGitHub } from '../github/fork';
import { useGitHubOf } from '../github/github';
import { GitHubGate } from '../github/GitHubGate';
import { GitHubMarkdown } from '../github/GitHubMarkdown';
import {
  asPullFile,
  createPull,
  defaultTitle,
  headState,
  messageBody,
  newPullDocId,
  openCompareFile,
  remoteRepo,
  sameRepo,
  upstreamParts,
  useBaseBranches,
  useCompare,
  useOpenPullOf,
  useRepoInfo,
  type HeadState,
} from '../github/newPull';
import { openPull } from '../github/pulls';
import { repoUrl } from '../github/remote';
import type { EditorDoc, NewPullTarget } from '../store';
import { Branch, FileRow, SectionTabs, type SectionTab } from './pullParts';

type Section = 'commits' | 'files';

/** What was typed in each tab (kept while the app runs, as the tab comes and goes). */
interface Form {
  /** `owner/name` of the repository it goes into; `null`: the suggested one. */
  repo: string | null;
  /** `null`: the repository's default branch. */
  base: string | null;
  /** `null`: the suggested title (or description) until typed in. */
  title: string | null;
  body: string | null;
  draft: boolean;
  mode: 'write' | 'preview';
  section: Section;
}

const forms = new Map<string, Form>();
const EMPTY: Form = {
  repo: null,
  base: null,
  title: null,
  body: null,
  draft: false,
  mode: 'write',
  section: 'commits',
};

const repoId = (r: GitHubRepo) => `${r.owner}/${r.name}`;

export function NewPullViewer({ paneId, doc }: { paneId: string; doc: EditorDoc }) {
  const target = doc.newPull;
  const repo = useGit((s) => (target ? repoFor(target.source, target.root, s.repos) : null));
  if (!target) return null;
  if (!repo) {
    return (
      <p className="text-subtle flex h-full items-center justify-center gap-2 text-[13px]">
        <Spinner className="size-4" />
      </p>
    );
  }
  return <NewPull paneId={paneId} docId={doc.id} target={target} repo={repo} />;
}

function NewPull({
  paneId,
  docId,
  target,
  repo,
}: {
  paneId: string;
  docId: string;
  target: NewPullTarget;
  repo: Repo;
}) {
  const { t } = useTranslation();
  const ids = useId();
  const [form, setFormState] = useState<Form>(() => forms.get(docId) ?? EMPTY);
  const set = (patch: Partial<Form>) =>
    setFormState((f) => {
      const next = { ...f, ...patch };
      forms.set(docId, next);
      return next;
    });
  const [picking, setPicking] = useState(false);
  const [creating, setCreating] = useState(false);
  const busy = useGitBusy((s) => Boolean(s.busy[repo.key]));

  const gh = useGitHubOf(repo);
  const own = useRepoInfo(gh?.repo ?? null);
  const choices = own.data ? [own.data.parent, own.data.repo].filter((r) => r !== null) : [];
  const into = choices.find((r) => repoId(r) === form.repo) ?? choices[0] ?? null;
  const info = useRepoInfo(into);
  const base = form.base ?? info.data?.defaultBranch ?? null;

  const remotes = useQuery({
    queryKey: remotesKey(repo.key),
    queryFn: () => commands.gitRemotes(repo.source, repo.status.root),
    staleTime: 60_000,
  });
  const baseRemote = into && remotes.data ? remoteOf(remotes.data, into) : null;
  const baseRef = baseRemote && base ? `refs/remotes/${baseRemote}/${base}` : null;
  const compare = useCompare(repo, baseRef);
  const c = compare.data;

  const branch = repo.status.branch;
  const state = headState(repo);
  const up = remotes.data ? upstreamParts(repo.status.upstream, remotes.data) : null;
  const headRepo =
    up && remotes.data && into ? remoteRepo(remotes.data, up.remote, into.host) : null;
  const existing = useOpenPullOf(into, headRepo?.owner ?? null, up?.branch ?? null);

  const only = c?.commits.length === 1 ? c.commits[0] : undefined;
  const single = useQuery({
    queryKey: [...remotesKey(repo.key), 'commit', only?.commit ?? ''],
    queryFn: () =>
      only ? commands.gitCommitShow(repo.source, repo.status.root, only.commit) : null,
    enabled: Boolean(only),
    staleTime: Infinity,
  });
  const templates = info.data?.templates ?? [];
  const suggestedBody = templates[0]?.body ?? (single.data ? messageBody(single.data.message) : '');
  const title = form.title ?? (branch ? defaultTitle(branch, c?.commits ?? []) : '');
  const body = form.body ?? suggestedBody;

  // Into the branch it comes from: GitHub has no pull request for that.
  const intoItself =
    into !== null &&
    branch !== null &&
    sameRepo(headRepo ?? gh?.repo ?? into, into) &&
    (up?.branch ?? branch) === base;
  const nothing = Boolean(c?.mergeBase) && c?.commits.length === 0;
  const apart = c?.mergeBase === null;
  const ready =
    Boolean(branch && into && base && title.trim()) &&
    !intoItself &&
    !nothing &&
    !apart &&
    !existing.data &&
    state !== 'diverged';

  const create = async () => {
    if (!into || !base) return;
    setCreating(true);
    const made = await createPull(paneId, target, {
      repo: into,
      base,
      title: title.trim(),
      body,
      draft: form.draft,
    });
    setCreating(false);
    if (made !== null) {
      forms.delete(docId);
      void closeDocs(paneId, [newPullDocId(target)]);
    }
  };

  const header = (
    <header className="flex flex-col gap-1">
      <h1 className="text-text flex items-center gap-2 text-[18px] leading-snug font-semibold @max-[40rem]:text-[16px]">
        <GitPullRequestCreate className="text-accent-text size-5 shrink-0" />
        {t('github.create.title')}
      </h1>
      {branch ? (
        <p className="text-muted text-[13px]">
          <Trans
            i18nKey="github.create.intro"
            values={{ branch }}
            components={{ branch: <Branch /> }}
          />
        </p>
      ) : null}
    </header>
  );

  let content: ReactNode;
  if (!branch) {
    content = <Notice tone="warning">{t('github.create.detached')}</Notice>;
  } else if (!gh) {
    content = <Notice tone="muted">{t('github.create.notOnGitHub')}</Notice>;
  } else {
    const sections: SectionTab<Section>[] = [
      {
        id: 'commits',
        label: t('github.pr.commits'),
        icon: <GitCommitHorizontal />,
        count: c ? c.commits.length : undefined,
      },
      {
        id: 'files',
        label: t('github.pr.files'),
        icon: <FileDiff />,
        count: c ? c.files.length : undefined,
      },
    ];
    content = (
      <GitHubGate host={gh.repo.host} error={own.error ?? info.error}>
        <div className="flex flex-col gap-4">
          <CompareBar
            choices={choices}
            into={into}
            onInto={(r) => set({ repo: repoId(r), base: null })}
            base={base}
            onPickBase={() => setPicking(true)}
            branch={branch}
            state={state}
            remote={up?.remote ?? null}
            ahead={repo.status.ahead ?? 0}
          />
          {existing.data ? (
            <Notice tone="accent" marker="existing">
              <span className="min-w-0 flex-1">
                {t('github.create.existing', {
                  branch,
                  number: existing.data.number,
                  title: existing.data.title,
                })}
              </span>
              <Button
                size="sm"
                variant="secondary"
                onClick={() => {
                  const p = existing.data;
                  if (p && into)
                    openPull(paneId, { repo: into, number: p.number, local: target }, p.title);
                }}
              >
                {t('github.create.viewExisting', { number: existing.data.number })}
              </Button>
            </Notice>
          ) : null}
          {state === 'diverged' ? (
            <Notice tone="warning">{t('github.create.diverged', { branch })}</Notice>
          ) : null}
          {own.data && !own.data.canPush && state !== 'pushed' && !own.data.parent ? (
            <Notice tone="warning" marker="cannotPush">
              <span className="min-w-0 flex-1">
                {t('github.create.cannotPush', { repo: repoId(own.data.repo) })}
              </span>
              <Button
                size="sm"
                variant="secondary"
                data-github-fork-offer
                onClick={() => forkOnGitHub(repo, gh)}
              >
                <GitFork className="size-3.5" />
                {t('github.fork.menu')}
              </Button>
            </Notice>
          ) : null}
          {intoItself ? (
            <Notice tone="warning" marker="itself">
              {t('github.create.itself', { branch: base })}
            </Notice>
          ) : null}
          <CompareNotice
            repo={repo}
            into={into}
            base={base}
            baseRemote={baseRemote}
            remotesLoaded={Boolean(remotes.data)}
            error={compare.error}
            nothing={nothing && !intoItself}
            apart={apart}
            branch={branch}
          />

          <section
            className="border-border bg-surface-1 flex flex-col gap-3 rounded-[var(--radius-card)] border p-4 @max-[40rem]:p-3"
            aria-label={t('github.create.details')}
          >
            <label className="flex flex-col gap-1.5">
              <span className="text-text text-[12.5px] font-medium">
                {t('github.create.titleLabel')}
              </span>
              <Input
                value={title}
                maxLength={256}
                data-github-new-title
                onChange={(e) => set({ title: e.target.value })}
                placeholder={t('github.create.titlePlaceholder')}
              />
            </label>
            <div className="flex flex-col gap-1.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-text text-[12.5px] font-medium" id={`${ids}-body`}>
                  {t('github.create.bodyLabel')}
                </span>
                <div className="flex flex-wrap items-center gap-2">
                  {templates.length > 1 ? (
                    <Select
                      aria-label={t('github.create.template')}
                      className="h-8 text-[12.5px] pointer-coarse:h-10"
                      value=""
                      onChange={(e) => {
                        const tpl = templates.find((x) => x.filename === e.target.value);
                        if (tpl) set({ body: tpl.body });
                      }}
                    >
                      <option value="" disabled>
                        {t('github.create.template')}
                      </option>
                      {templates.map((x) => (
                        <option key={x.filename} value={x.filename}>
                          {x.filename.split('/').pop()}
                        </option>
                      ))}
                    </Select>
                  ) : null}
                  <Segmented
                    ariaLabel={t('github.create.bodyMode')}
                    value={form.mode}
                    onChange={(mode) => set({ mode })}
                    options={[
                      { value: 'write', label: t('github.create.write'), icon: <Pencil /> },
                      { value: 'preview', label: t('github.create.preview'), icon: <Eye /> },
                    ]}
                  />
                </div>
              </div>
              {form.mode === 'write' ? (
                <Textarea
                  aria-labelledby={`${ids}-body`}
                  data-github-new-body
                  value={body}
                  rows={12}
                  spellCheck
                  autoCorrect="on"
                  className="min-h-48 resize-y text-[13px]"
                  placeholder={t('github.create.bodyPlaceholder')}
                  onChange={(e) => set({ body: e.target.value })}
                />
              ) : (
                <div
                  aria-labelledby={`${ids}-body`}
                  role="region"
                  className="border-border min-h-48 rounded-[var(--radius-card)] border px-4 py-3"
                  data-github-new-preview
                >
                  {body.trim() ? (
                    <GitHubMarkdown
                      source={body}
                      base={into ? repoUrl(into) : ''}
                      host={gh.repo.host}
                    />
                  ) : (
                    <p className="text-subtle text-[13px]">{t('github.create.nothingToPreview')}</p>
                  )}
                </div>
              )}
              <p className="text-subtle text-[12px]">{t('github.create.markdown')}</p>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-3">
              <label className="text-muted flex items-center gap-2 text-[13px]">
                <input
                  type="checkbox"
                  className="accent-accent size-3.5"
                  checked={form.draft}
                  data-github-new-draft
                  onChange={(e) => set({ draft: e.target.checked })}
                />
                {t('github.create.draft')}
              </label>
              <div className="flex flex-wrap items-center justify-end gap-3 @max-[40rem]:w-full">
                <PushHint
                  state={state}
                  remote={up?.remote ?? null}
                  ahead={repo.status.ahead ?? 0}
                />
                <Button
                  variant="accent"
                  data-github-create
                  disabled={!ready || creating || busy}
                  loading={creating}
                  onClick={() => void create()}
                  className="@max-[40rem]:w-full"
                >
                  <GitPullRequestCreate className="size-4" />
                  {form.draft ? t('github.create.createDraft') : t('github.create.create')}
                </Button>
              </div>
            </div>
          </section>

          {c?.mergeBase ? (
            <section className="flex flex-col gap-3">
              <div className="border-border border-b">
                <SectionTabs
                  tabs={sections}
                  section={form.section}
                  onSection={(section) => set({ section })}
                  ids={ids}
                />
              </div>
              <div role="tabpanel" id={`${ids}-panel`} aria-labelledby={`${ids}-${form.section}`}>
                {form.section === 'commits' ? (
                  <Commits commits={c.commits} more={c.moreCommits} />
                ) : (
                  <ul className="border-border divide-border divide-y rounded-[var(--radius-card)] border">
                    {c.files.map((f) => {
                      const file = asPullFile(f);
                      return (
                        <FileRow
                          key={f.path}
                          f={file}
                          onOpen={() => void openCompareFile(paneId, target, c, file, base ?? '')}
                        />
                      );
                    })}
                  </ul>
                )}
              </div>
            </section>
          ) : null}
        </div>
      </GitHubGate>
    );
  }

  return (
    <div className="@container h-full min-h-0 overflow-y-auto" data-github-new-pull>
      <div className="mx-auto flex w-full max-w-[880px] flex-col gap-4 px-5 py-5 @max-[40rem]:px-3 @max-[40rem]:py-3">
        {header}
        {content}
      </div>
      {picking && into ? (
        <BaseBranchPicker
          repo={into}
          current={base}
          onPick={(b) => set({ base: b })}
          onClose={() => setPicking(false)}
        />
      ) : null}
    </div>
  );
}

/** Where the pull request goes, and from where. */
function CompareBar({
  choices,
  into,
  onInto,
  base,
  onPickBase,
  branch,
  state,
  remote,
  ahead,
}: {
  choices: GitHubRepo[];
  into: GitHubRepo | null;
  onInto: (r: GitHubRepo) => void;
  base: string | null;
  onPickBase: () => void;
  branch: string;
  state: HeadState;
  remote: string | null;
  ahead: number;
}) {
  const { t } = useTranslation();
  return (
    <div
      className="border-border bg-surface-1 flex flex-wrap items-center gap-x-3 gap-y-2 rounded-[var(--radius-card)] border px-4 py-3 @max-[40rem]:px-3"
      data-github-compare
    >
      <GitPullRequestArrow className="text-subtle size-4 shrink-0 @max-[40rem]:hidden" />
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <span className="text-subtle text-[12px] font-medium">{t('github.create.into')}</span>
        {choices.length > 1 && into ? (
          <Select
            aria-label={t('github.create.intoRepo')}
            className="h-8 text-[12.5px] pointer-coarse:h-10"
            value={repoId(into)}
            data-github-new-repo
            onChange={(e) => {
              const r = choices.find((x) => repoId(x) === e.target.value);
              if (r) onInto(r);
            }}
          >
            {choices.map((r) => (
              <option key={repoId(r)} value={repoId(r)}>
                {repoId(r)}
              </option>
            ))}
          </Select>
        ) : into ? (
          <span className="text-text text-[13px] font-semibold">{repoId(into)}</span>
        ) : (
          <Spinner className="size-3.5" />
        )}
        <Button
          size="sm"
          variant="secondary"
          onClick={onPickBase}
          disabled={!into}
          data-github-new-base={base ?? ''}
          aria-label={t('github.create.baseBranch', { branch: base ?? '' })}
        >
          <GitBranch className="size-3.5" />
          <span className="max-w-48 truncate font-mono text-[12.5px]">{base ?? '…'}</span>
        </Button>
      </div>
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <ArrowLeft className="text-subtle size-4 shrink-0" aria-label={t('github.create.from')} />
        <Branch>{branch}</Branch>
        <HeadBadge state={state} remote={remote} ahead={ahead} />
      </div>
    </div>
  );
}

const HEAD_TONE: Record<HeadState, string> = {
  unpublished: 'bg-warning/15 text-warning',
  ahead: 'bg-info/15 text-info',
  diverged: 'bg-danger/15 text-danger',
  pushed: 'bg-success/15 text-success',
};

/** Where the branch stands with GitHub. */
function HeadBadge({
  state,
  remote,
  ahead,
}: {
  state: HeadState;
  remote: string | null;
  ahead: number;
}) {
  const { t } = useTranslation();
  const label =
    state === 'unpublished'
      ? t('github.create.unpublished')
      : state === 'ahead'
        ? t('github.create.toPush', { count: ahead })
        : state === 'diverged'
          ? t('github.create.divergedBadge')
          : t('github.create.onRemote', { remote: remote ?? '' });
  return (
    <span
      data-github-head-state={state}
      className={cn('rounded-[6px] px-2 py-0.5 text-[11.5px] font-medium', HEAD_TONE[state])}
    >
      {label}
    </span>
  );
}

/** What creating does to the branch first. */
function PushHint({
  state,
  remote,
  ahead,
}: {
  state: HeadState;
  remote: string | null;
  ahead: number;
}) {
  const { t } = useTranslation();
  const hint =
    state === 'unpublished'
      ? t('github.create.willPublish')
      : state === 'ahead'
        ? t('github.create.willPush', { count: ahead, remote: remote ?? '' })
        : null;
  return hint ? <span className="text-subtle text-[12px]">{hint}</span> : null;
}

/** Why there is nothing to show of the changes, if there is a reason. */
function CompareNotice({
  repo,
  into,
  base,
  baseRemote,
  remotesLoaded,
  error,
  nothing,
  apart,
  branch,
}: {
  repo: Repo;
  into: GitHubRepo | null;
  base: string | null;
  baseRemote: string | null;
  remotesLoaded: boolean;
  error: unknown;
  nothing: boolean;
  apart: boolean;
  branch: string;
}) {
  const { t } = useTranslation();
  if (!into || !base || !remotesLoaded) return null;
  if (!baseRemote) {
    return <Notice tone="muted">{t('github.create.noBaseRemote', { repo: repoId(into) })}</Notice>;
  }
  if (error) {
    return (
      <Notice tone="muted">
        <span className="min-w-0 flex-1">
          {t('github.create.baseNotFetched', { branch: `${baseRemote}/${base}` })}
        </span>
        <Button size="sm" variant="secondary" onClick={() => void fetchRepo(repo)}>
          <RefreshCw className="size-3.5" />
          {t('git.fetch')}
        </Button>
      </Notice>
    );
  }
  if (nothing) {
    return (
      <Notice tone="muted" marker="nothing">
        {t('github.create.nothing', { base, branch })}
      </Notice>
    );
  }
  if (apart) return <Notice tone="warning">{t('github.create.apart', { base, branch })}</Notice>;
  return null;
}

const NOTICE_TONE = {
  accent: 'border-accent/40 bg-accent/[0.07] text-text',
  warning: 'border-warning/40 bg-warning/[0.08] text-text',
  muted: 'border-border bg-surface-1 text-muted',
};

function Notice({
  tone,
  marker,
  children,
}: {
  tone: keyof typeof NOTICE_TONE;
  /** Names it for tests (`data-github-notice`). */
  marker?: string;
  children: ReactNode;
}) {
  return (
    <div
      data-github-notice={marker}
      role={tone === 'warning' ? 'alert' : 'status'}
      className={cn(
        'flex flex-wrap items-center gap-x-3 gap-y-2 rounded-[var(--radius-card)] border px-4 py-2.5 text-[13px]',
        NOTICE_TONE[tone],
      )}
    >
      {tone === 'warning' ? <CircleAlert className="text-warning size-4 shrink-0" /> : null}
      {children}
    </div>
  );
}

function Commits({ commits, more }: { commits: GitCommit[]; more: boolean }) {
  const { t, i18n } = useTranslation();
  const [now] = useState(Date.now);
  return (
    <div className="flex flex-col gap-2">
      <ul className="border-border divide-border divide-y rounded-[var(--radius-card)] border">
        {commits.map((c) => (
          <li
            key={c.commit}
            data-github-commit={c.commit}
            className="flex min-w-0 items-center gap-3 px-4 py-2.5"
          >
            <GitCommitHorizontal className="text-subtle size-4 shrink-0" />
            <span className="min-w-0 flex-1">
              <span className="text-text block truncate text-[13px] font-semibold">
                {c.subject}
              </span>
              <span className="text-muted block truncate text-[12px]">
                {c.author} ·{' '}
                <span title={new Date(c.time * 1000).toLocaleString(i18n.language)}>
                  {relativeTime(c.time, now, i18n.language)}
                </span>
              </span>
            </span>
            <span className="text-subtle shrink-0 font-mono text-[12px]">
              {shortHash(c.commit)}
            </span>
          </li>
        ))}
      </ul>
      {more ? (
        <p className="text-subtle text-center text-[12px]">{t('github.create.moreCommits')}</p>
      ) : null}
    </div>
  );
}

/** Picks the branch the pull request goes into, searching the repository's branches on GitHub. */
function BaseBranchPicker({
  repo,
  current,
  onPick,
  onClose,
}: {
  repo: GitHubRepo;
  current: string | null;
  onPick: (branch: string) => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const [query, setQuery] = useState('');
  const [text, setText] = useState('');
  // Asks GitHub once typing pauses.
  useEffect(() => {
    const timer = setTimeout(() => setText(query.trim()), 250);
    return () => clearTimeout(timer);
  }, [query]);
  const branches = useBaseBranches(repo, text);
  const names = branches.data?.names ?? [];
  return (
    <Dialog
      open
      onOpenChange={(o) => (o ? undefined : onClose())}
      title={t('github.create.pickBase')}
      description={repoId(repo)}
      className="sm:top-[18%] sm:translate-y-0"
    >
      <Command shouldFilter={false} className="flex min-h-0 flex-col" loop>
        <Command.Input
          value={query}
          onValueChange={setQuery}
          placeholder={t('github.create.searchBranches')}
          className="border-border-input bg-surface-2 text-text placeholder:text-subtle focus:border-accent focus:ring-accent-soft mx-2 mb-2 h-9 w-[calc(100%-1rem)] rounded-[var(--radius-control)] border px-2.5 text-[13px] outline-none focus:ring-2 pointer-coarse:h-11 pointer-coarse:text-[15px]"
        />
        <Command.List className="max-h-[min(50dvh,420px)] overflow-y-auto px-2 pb-2">
          {branches.isLoading ? (
            <p className="text-subtle flex items-center justify-center gap-2 py-6 text-[13px]">
              <Spinner className="size-3.5" />
              {t('common.loading')}
            </p>
          ) : branches.error ? (
            <p className="text-danger py-6 text-center text-[13px]">
              {errorMessage(branches.error)}
            </p>
          ) : names.length === 0 ? (
            <p className="text-subtle py-6 text-center text-[13px]">{t('palette.empty')}</p>
          ) : null}
          {names.map((name) => (
            <Command.Item
              key={name}
              value={name}
              data-github-base-branch={name}
              onSelect={() => {
                onPick(name);
                onClose();
              }}
              className="data-[selected=true]:bg-text/[0.08] flex h-8 items-center gap-2.5 rounded-[var(--radius-tab)] px-2.5 text-[13px] pointer-coarse:h-10 [&>svg]:size-4 [&>svg]:shrink-0"
            >
              <GitBranch className="text-muted" />
              <span className="text-text min-w-0 flex-1 truncate font-mono">{name}</span>
              {name === current ? (
                <span className="text-accent-text text-[11px] font-medium">
                  {t('github.create.chosen')}
                </span>
              ) : null}
            </Command.Item>
          ))}
          {branches.data && branches.data.total > names.length ? (
            <p className="text-subtle px-3 py-2 text-[12px]">
              {t('github.create.moreBranches', { count: branches.data.total - names.length })}
            </p>
          ) : null}
        </Command.List>
      </Command>
    </Dialog>
  );
}
