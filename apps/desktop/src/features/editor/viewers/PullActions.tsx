// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * What can be done to a pull request in its tab: comment on it and review it (the box at the
 * end of the conversation), merge it (the merge box), mark it ready for review or a draft,
 * bring its branch up to date, close or reopen it, and choose who reviews it.
 */
import { useQuery } from '@tanstack/react-query';
import { Command } from 'cmdk';
import {
  Check,
  ChevronDown,
  CircleCheck,
  CircleDot,
  Eye,
  FileDiff,
  GitMerge,
  GitPullRequestClosed,
  Trash2,
  GitPullRequestDraft,
  MessageSquare,
  Pencil,
  RefreshCw,
  Settings2,
} from 'lucide-react';
import { useEffect, useId, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { Button } from '@/components/ui/button';
import { Segmented, Spinner } from '@/components/ui/controls';
import { Input, Textarea } from '@/components/ui/input';
import { Dialog, DropdownMenu, type MenuItemDef } from '@/components/ui/overlay';
import { cn } from '@/lib/cn';
import {
  commands,
  errorMessage,
  type MergeMethod,
  type PullDetail,
  type ReviewEvent,
} from '@/lib/ipc';

import {
  canDeleteBranch,
  commentOn,
  deleteBranch as deleteBranchOf,
  mergeDefaults,
  mergePull,
  requestReviewers,
  reviewPull,
  setDraft,
  setPullOpen,
  updateBranch,
} from '../github/actions';
import { GitHubMarkdown } from '../github/GitHubMarkdown';
import { pullDocId } from '../github/pulls';
import type { PullTarget } from '../store';

/** What was typed in each pull request's comment box (while the app runs). */
const drafts = new Map<string, string>();
/** The merge method last used per repository. */
const methods = new Map<string, MergeMethod>();

const repoKey = (target: PullTarget) =>
  `${target.repo.host}/${target.repo.owner}/${target.repo.name}`;

/** The box at the end of the conversation: a comment or a review, and closing or reopening. */
export function Composer({ target, d }: { target: PullTarget; d: PullDetail }) {
  const { t } = useTranslation();
  const id = pullDocId(target.repo, target.number);
  const ids = useId();
  const [text, setTextState] = useState(() => drafts.get(id) ?? '');
  const setText = (v: string) => {
    drafts.set(id, v);
    setTextState(v);
  };
  const [mode, setMode] = useState<'write' | 'preview'>('write');
  const [busy, setBusy] = useState<string | null>(null);
  const p = d.pull;
  const open = p.state === 'open';
  const empty = !text.trim();

  const run = async (what: string, work: () => Promise<boolean>) => {
    setBusy(what);
    const ok = await work();
    setBusy(null);
    if (ok) {
      setText('');
      setMode('write');
    }
  };
  const review = (event: ReviewEvent) => void run(event, () => reviewPull(target, d, event, text));

  // Only someone else's pull request can be approved or have changes asked for.
  const reviewItems: MenuItemDef[] = [
    {
      label: t('github.compose.approve'),
      icon: <CircleCheck />,
      disabled: d.viewerDidAuthor,
      onSelect: () => review('approve'),
    },
    {
      label: t('github.compose.requestChanges'),
      icon: <FileDiff />,
      disabled: d.viewerDidAuthor || empty,
      onSelect: () => review('requestChanges'),
    },
    {
      label: t('github.compose.comment'),
      icon: <MessageSquare />,
      disabled: empty,
      onSelect: () => review('comment'),
    },
  ];

  return (
    <section
      aria-labelledby={`${ids}-title`}
      data-github-composer
      className="border-border flex flex-col gap-2 rounded-[var(--radius-card)] border p-3"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id={`${ids}-title`} className="text-text text-[13.5px] font-semibold">
          {t('github.compose.title')}
        </h2>
        <Segmented
          ariaLabel={t('github.create.bodyMode')}
          value={mode}
          onChange={setMode}
          options={[
            { value: 'write', label: t('github.create.write'), icon: <Pencil /> },
            { value: 'preview', label: t('github.create.preview'), icon: <Eye /> },
          ]}
        />
      </div>
      {mode === 'write' ? (
        <Textarea
          aria-labelledby={`${ids}-title`}
          data-github-comment-text
          value={text}
          rows={5}
          spellCheck
          autoCorrect="on"
          className="min-h-28 resize-y text-[13px]"
          placeholder={t('github.compose.placeholder')}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if ((e.metaKey || e.ctrlKey) && e.key === 'Enter' && !empty && !busy) {
              e.preventDefault();
              void run('comment', () => commentOn(target, text));
            }
          }}
        />
      ) : (
        <div
          role="region"
          aria-labelledby={`${ids}-title`}
          className="border-border min-h-28 rounded-[var(--radius-card)] border px-4 py-3"
        >
          {empty ? (
            <p className="text-subtle text-[13px]">{t('github.create.nothingToPreview')}</p>
          ) : (
            <GitHubMarkdown source={text} base={p.url} host={target.repo.host} />
          )}
        </div>
      )}
      <div className="flex flex-wrap items-center justify-end gap-2">
        {d.viewerCanUpdate && p.state !== 'merged' ? (
          <Button
            size="sm"
            variant="secondary"
            className="mr-auto"
            data-github-toggle-open={open ? 'close' : 'reopen'}
            disabled={busy !== null}
            loading={busy === 'state'}
            onClick={() => void run('state', () => setPullOpen(target, !open, text))}
          >
            {open ? (
              <GitPullRequestClosed className="text-danger size-3.5" />
            ) : (
              <CircleDot className="text-success size-3.5" />
            )}
            {open
              ? empty
                ? t('github.compose.close')
                : t('github.compose.closeWithComment')
              : empty
                ? t('github.compose.reopen')
                : t('github.compose.reopenWithComment')}
          </Button>
        ) : null}
        {open ? (
          <DropdownMenu
            align="end"
            items={reviewItems}
            trigger={
              <Button
                size="sm"
                variant="secondary"
                data-github-review-menu
                disabled={busy !== null}
                loading={busy === 'approve' || busy === 'requestChanges'}
              >
                {t('github.compose.review')}
                <ChevronDown className="size-3.5" />
              </Button>
            }
          />
        ) : null}
        <Button
          size="sm"
          variant="accent"
          data-github-comment
          disabled={empty || busy !== null}
          loading={busy === 'comment'}
          onClick={() => void run('comment', () => commentOn(target, text))}
        >
          <MessageSquare className="size-3.5" />
          {t('github.compose.commentButton')}
        </Button>
      </div>
    </section>
  );
}

/** The actions at the foot of the merge box of an open pull request. */
export function MergeActions({ target, d }: { target: PullTarget; d: PullDetail }) {
  const { t } = useTranslation();
  const p = d.pull;
  const allowed = d.mergeMethods;
  const [method, setMethodState] = useState<MergeMethod | null>(
    () => methods.get(repoKey(target)) ?? null,
  );
  const chosen = method && allowed.includes(method) ? method : (allowed[0] ?? null);
  const setMethod = (m: MergeMethod) => {
    methods.set(repoKey(target), m);
    setMethodState(m);
  };
  // The head the merge is being confirmed for: another one (pushed meanwhile) asks again.
  const [confirmFor, setConfirmFor] = useState<string | null>(null);
  const confirming = confirmFor === d.headOid;
  const [title, setTitle] = useState('');
  const [message, setMessage] = useState('');
  const [deleteBranch, setDeleteBranch] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);

  if (p.state !== 'open') return null;
  const run = async (what: string, work: () => Promise<boolean>) => {
    setBusy(what);
    await work();
    setBusy(null);
  };

  if (p.draft) {
    return d.viewerCanUpdate ? (
      <Foot>
        {/* Takes the row while it can stay readable; below 12rem the button wraps under it. */}
        <span className="text-muted min-w-0 flex-[1_1_12rem] text-[13px]">
          {t('github.merge.draftHint')}
        </span>
        <Button
          size="sm"
          variant="secondary"
          data-github-ready
          loading={busy === 'ready'}
          disabled={busy !== null}
          onClick={() => void run('ready', () => setDraft(target, d, false))}
        >
          <CircleCheck className="size-3.5" />
          {t('github.merge.ready')}
        </Button>
      </Foot>
    ) : null;
  }

  const update =
    d.mergeState === 'behind' && d.viewerCanUpdate ? (
      <Button
        size="sm"
        variant="secondary"
        data-github-update-branch
        loading={busy === 'update'}
        disabled={busy !== null}
        onClick={() => void run('update', () => updateBranch(target, d))}
      >
        <RefreshCw className="size-3.5" />
        {t('github.merge.updateBranch')}
      </Button>
    ) : null;

  if (!d.viewerCanPush || !chosen) {
    return update ? <Foot>{update}</Foot> : null;
  }
  const conflicts = d.mergeable === 'conflicting' || d.mergeState === 'dirty';
  const defaults = mergeDefaults(d, chosen);
  const methodItems: MenuItemDef[] = allowed.map((m) => ({
    label: t(`github.merge.method.${m}`),
    icon: m === chosen ? <Check /> : <span />,
    onSelect: () => setMethod(m),
  }));

  if (confirming) {
    return (
      <Foot column>
        {chosen === 'rebase' ? (
          <p className="text-muted text-[13px]">
            {t('github.merge.rebaseHint', { count: d.commitCount, base: p.baseRef })}
          </p>
        ) : (
          <>
            <Input
              aria-label={t('github.merge.commitTitle')}
              data-github-merge-title
              value={title}
              placeholder={defaults.title}
              onChange={(e) => setTitle(e.target.value)}
            />
            <Textarea
              aria-label={t('github.merge.commitMessage')}
              value={message}
              rows={3}
              placeholder={defaults.message || t('github.merge.messagePlaceholder')}
              className="text-[13px]"
              onChange={(e) => setMessage(e.target.value)}
            />
            <p className="text-subtle text-[12px]">{t('github.merge.defaultsHint')}</p>
          </>
        )}
        <div className="flex flex-wrap items-center justify-end gap-2">
          {canDeleteBranch(d) ? (
            <label className="text-muted mr-auto flex items-center gap-2 text-[13px]">
              <input
                type="checkbox"
                className="accent-accent size-3.5"
                checked={deleteBranch}
                data-github-delete-branch
                onChange={(e) => setDeleteBranch(e.target.checked)}
              />
              {t('github.merge.deleteBranch', { branch: p.headRef })}
            </label>
          ) : null}
          <Button size="sm" variant="ghost" onClick={() => setConfirmFor(null)}>
            {t('common.cancel')}
          </Button>
          <Button
            size="sm"
            variant="accent"
            data-github-confirm-merge
            title={t(`github.merge.confirm.${chosen}`)}
            className="max-w-full min-w-0 shrink"
            loading={busy === 'merge'}
            disabled={busy !== null}
            onClick={() =>
              void run('merge', () => mergePull(target, d, chosen, title, message, deleteBranch))
            }
          >
            <GitMerge className="size-3.5" />
            <span className="truncate">{t(`github.merge.confirm.${chosen}`)}</span>
          </Button>
        </div>
      </Foot>
    );
  }

  return (
    <Foot>
      {update}
      <div className="ml-auto flex max-w-full min-w-0 items-center">
        <Button
          size="sm"
          variant="accent"
          title={t(`github.merge.button.${chosen}`)}
          className={cn('min-w-0 shrink', allowed.length > 1 && 'rounded-r-none')}
          data-github-merge={chosen}
          disabled={conflicts || busy !== null}
          onClick={() => {
            setTitle('');
            setMessage('');
            setConfirmFor(d.headOid);
          }}
        >
          <GitMerge className="size-3.5" />
          <span className="truncate">{t(`github.merge.button.${chosen}`)}</span>
        </Button>
        {allowed.length > 1 ? (
          <DropdownMenu
            align="end"
            items={methodItems}
            trigger={
              <Button
                size="sm"
                variant="accent"
                aria-label={t('github.merge.chooseMethod')}
                data-github-merge-method
                disabled={busy !== null}
                className="border-accent-fg/25 rounded-l-none border-l px-2"
              >
                <ChevronDown className="size-3.5" />
              </Button>
            }
          />
        ) : null}
      </div>
    </Foot>
  );
}

function Foot({ children, column = false }: { children: React.ReactNode; column?: boolean }) {
  return (
    <div
      className={cn(
        'bg-text/[0.02] flex gap-2 px-4 py-3',
        column ? 'flex-col' : 'flex-wrap items-center',
      )}
    >
      {children}
    </div>
  );
}

/** Deletes the branch of a merged or closed pull request, while it is still there. */
export function DeleteBranch({ target, d }: { target: PullTarget; d: PullDetail }) {
  const { t } = useTranslation();
  const [busy, setBusy] = useState(false);
  if (d.pull.state === 'open' || !canDeleteBranch(d)) return null;
  return (
    <Button
      size="sm"
      variant="secondary"
      className="ml-auto"
      data-github-delete-branch-now
      loading={busy}
      disabled={busy}
      onClick={() => {
        setBusy(true);
        void deleteBranchOf(target, d).finally(() => setBusy(false));
      }}
    >
      <Trash2 className="size-3.5" />
      {t('github.merge.deleteBranchNow')}
    </Button>
  );
}

/** Turns an open pull request back into a draft. */
export function DraftLink({ target, d }: { target: PullTarget; d: PullDetail }) {
  const { t } = useTranslation();
  const [busy, setBusy] = useState(false);
  if (d.pull.state !== 'open' || d.pull.draft || !d.viewerCanUpdate) return null;
  return (
    <button
      type="button"
      data-github-to-draft
      disabled={busy}
      onClick={() => {
        setBusy(true);
        void setDraft(target, d, true).finally(() => setBusy(false));
      }}
      className="text-muted hover:text-text flex items-center gap-1.5 text-[12px] disabled:opacity-50"
    >
      <GitPullRequestDraft className="size-3.5" />
      {t('github.merge.toDraft')}
    </button>
  );
}

/** The button by the reviewers that picks who is asked to review. */
export function ReviewersButton({ target, d }: { target: PullTarget; d: PullDetail }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  if (d.pull.state !== 'open' || !(d.viewerCanUpdate || d.viewerCanPush)) return null;
  return (
    <>
      <Button
        size="icon-sm"
        variant="ghost"
        aria-label={t('github.reviewers.edit')}
        data-github-edit-reviewers
        onClick={() => setOpen(true)}
        className="-my-1"
      >
        <Settings2 className="size-3.5" />
      </Button>
      {open ? <ReviewersDialog target={target} d={d} onClose={() => setOpen(false)} /> : null}
    </>
  );
}

function ReviewersDialog({
  target,
  d,
  onClose,
}: {
  target: PullTarget;
  d: PullDetail;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  // Asked now: people whose review is still requested (not teams, not those who reviewed).
  const asked = d.reviewers.filter((r) => !r.team && r.state === null).map((r) => r.login);
  const [chosen, setChosen] = useState<Set<string>>(() => new Set(asked));
  const [query, setQuery] = useState('');
  const [text, setText] = useState('');
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setText(query.trim()), 250);
    return () => clearTimeout(timer);
  }, [query]);
  const people = useQuery({
    queryKey: ['githubReviewers', target.repo.host, target.repo.owner, target.repo.name, text],
    queryFn: () => commands.githubReviewerCandidates(target.repo, text),
    staleTime: 60_000,
    retry: false,
  });
  // Not the author, who cannot review their own pull request.
  const list = (people.data ?? []).filter((u) => u.login !== d.pull.author);
  const known = new Set(list.map((u) => u.login));
  const others = [...chosen].filter((l) => !known.has(l));
  const toggle = (login: string) =>
    setChosen((s) => {
      const next = new Set(s);
      if (next.has(login)) next.delete(login);
      else next.add(login);
      return next;
    });
  const add = [...chosen].filter((l) => !asked.includes(l));
  const remove = asked.filter((l) => !chosen.has(l));

  const row = (login: string, name: string | null) => (
    <Command.Item
      key={login}
      value={login}
      data-github-candidate={login}
      onSelect={() => toggle(login)}
      className="data-[selected=true]:bg-text/[0.08] flex h-8 items-center gap-2.5 rounded-[var(--radius-tab)] px-2.5 text-[13px] pointer-coarse:h-10"
    >
      <span
        className={cn(
          'flex size-4 shrink-0 items-center justify-center rounded border',
          chosen.has(login) ? 'bg-accent border-accent text-accent-fg' : 'border-border-input',
        )}
      >
        {chosen.has(login) ? <Check className="size-3" /> : null}
      </span>
      <span className="text-text font-semibold">{login}</span>
      {name ? <span className="text-subtle min-w-0 truncate">{name}</span> : null}
    </Command.Item>
  );

  return (
    <Dialog
      open
      onOpenChange={(o) => (o ? undefined : onClose())}
      title={t('github.reviewers.title')}
      description={t('github.reviewers.description')}
      className="sm:top-[18%] sm:translate-y-0"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {t('common.cancel')}
          </Button>
          <Button
            variant="accent"
            data-github-save-reviewers
            loading={saving}
            disabled={saving || (add.length === 0 && remove.length === 0)}
            onClick={() => {
              setSaving(true);
              void requestReviewers(target, add, remove).then((ok) => {
                setSaving(false);
                if (ok) onClose();
              });
            }}
          >
            {t('github.reviewers.save')}
          </Button>
        </>
      }
    >
      <Command shouldFilter={false} className="flex min-h-0 flex-col" loop>
        <Command.Input
          value={query}
          onValueChange={setQuery}
          placeholder={t('github.reviewers.search')}
          className="border-border-input bg-surface-2 text-text placeholder:text-subtle focus:border-accent focus:ring-accent-soft mx-2 mb-2 h-9 w-[calc(100%-1rem)] rounded-[var(--radius-control)] border px-2.5 text-[13px] outline-none focus:ring-2 pointer-coarse:h-11 pointer-coarse:text-[15px]"
        />
        <Command.List className="max-h-[min(45dvh,360px)] overflow-y-auto px-2 pb-2">
          {people.isLoading ? (
            <p className="text-subtle flex items-center justify-center gap-2 py-6 text-[13px]">
              <Spinner className="size-3.5" />
              {t('common.loading')}
            </p>
          ) : people.error ? (
            <p className="text-danger py-6 text-center text-[13px]">{errorMessage(people.error)}</p>
          ) : list.length === 0 && others.length === 0 ? (
            <p className="text-subtle py-6 text-center text-[13px]">{t('palette.empty')}</p>
          ) : null}
          {others.map((login) => row(login, null))}
          {list.map((u) => row(u.login, u.name))}
        </Command.List>
      </Command>
    </Dialog>
  );
}
