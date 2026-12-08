// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * A pull request in a tab, as GitHub shows it: its title and state, then the conversation
 * (description, comments and reviews, and whether it can be merged), its commits, its checks
 * and the files it changes. A changed file opens as a comparison. Read through the GitHub CLI.
 */
import { useQuery } from '@tanstack/react-query';
import { writeText } from '@tauri-apps/plugin-clipboard-manager';
import { openUrl } from '@tauri-apps/plugin-opener';
import {
  ArrowLeft,
  CircleCheck,
  CircleDashed,
  CircleMinus,
  CircleSlash,
  CircleX,
  FileDiff,
  GitBranch,
  GitCommitHorizontal,
  Link,
  ListChecks,
  MessageSquare,
  RefreshCw,
  SquareArrowOutUpRight,
} from 'lucide-react';
import {
  useEffect,
  useId,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type ReactNode,
} from 'react';
import { Trans, useTranslation } from 'react-i18next';
import { toast } from 'sonner';

import { Button } from '@/components/ui/button';
import { Spinner, Tooltip } from '@/components/ui/controls';
import { useEdgeFade } from '@/components/ui/edgeFade';
import { cn } from '@/lib/cn';
import {
  commands,
  errorMessage,
  type CheckState,
  type FileChange,
  type GitChange,
  type PullCheck,
  type PullDetail,
  type PullEvent,
  type PullFile,
  type ReviewState,
} from '@/lib/ipc';
import { queryClient } from '@/lib/queries';

import { EntryIcon } from '../../files/fileIcons';
import { relativeTime, shortHash } from '../git/format';
import { GitLetter } from '../git/GitLetter';
import { useGitBusy } from '../git/ops';
import { remotesKey, repoFor, useGit } from '../git/status';
import { checkoutPull, isCheckedOut, remoteOf } from '../github/checkout';
import { GitHubGate } from '../github/GitHubGate';
import { GitHubMarkdown } from '../github/GitHubMarkdown';
import { GitHubMark } from '../github/GitHubMark';
import { ChecksIcon, LOOK_BADGE, PullIcon } from '../github/pullIcons';
import {
  epochOf,
  namePullTab,
  openPullFile,
  pullKey,
  pullLook,
  usePull,
  usePullFiles,
} from '../github/pulls';
import { commitUrl } from '../github/remote';
import type { EditorDoc, PullTarget } from '../store';

type Section = 'conversation' | 'commits' | 'checks' | 'files';

/** The section each pull request tab shows (while the app runs). */
const sections = new Map<string, Section>();

export function PullViewer({ paneId, doc }: { paneId: string; doc: EditorDoc }) {
  const target = doc.pull;
  if (!target) return null;
  return <PullView paneId={paneId} docId={doc.id} target={target} />;
}

function PullView({
  paneId,
  docId,
  target,
}: {
  paneId: string;
  docId: string;
  target: PullTarget;
}) {
  const { t } = useTranslation();
  const pull = usePull(target);
  const [section, setSection] = useState<Section>(() => sections.get(docId) ?? 'conversation');
  const [now, setNow] = useState(Date.now);
  const d = pull.data;

  useEffect(() => {
    if (d) namePullTab(target, d.pull.title);
  }, [d, target]);

  const choose = (s: Section) => {
    sections.set(docId, s);
    setSection(s);
  };
  const ids = useId();
  const refresh = () => {
    setNow(Date.now());
    void queryClient.invalidateQueries({ queryKey: pullKey(target.repo, target.number) });
  };

  return (
    <div className="@container flex h-full min-h-0 flex-col" data-github-pull-view={target.number}>
      <GitHubGate
        host={target.repo.host}
        error={pull.error}
        retryKey={pullKey(target.repo, target.number)}
      >
        {!d ? (
          <div className="text-subtle flex h-full items-center justify-center gap-2 text-[13px]">
            <Spinner className="size-4" />
            {t('common.loading')}
          </div>
        ) : (
          <>
            <Header
              target={target}
              d={d}
              refreshing={pull.isFetching}
              onRefresh={refresh}
              section={section}
              onSection={choose}
              ids={ids}
              now={now}
            />
            <div
              className="min-h-0 flex-1 overflow-y-auto"
              role="tabpanel"
              id={`${ids}-panel`}
              aria-labelledby={`${ids}-${section}`}
            >
              <div className="mx-auto w-full max-w-[1080px] px-5 py-4 @max-[40rem]:px-3">
                {section === 'conversation' ? (
                  <Conversation d={d} target={target} now={now} />
                ) : section === 'commits' ? (
                  <Commits d={d} target={target} now={now} />
                ) : section === 'checks' ? (
                  <Checks d={d} />
                ) : (
                  <Files d={d} target={target} paneId={paneId} />
                )}
              </div>
            </div>
          </>
        )}
      </GitHubGate>
    </div>
  );
}

function Header({
  target,
  d,
  refreshing,
  onRefresh,
  section,
  onSection,
  ids,
  now,
}: {
  target: PullTarget;
  d: PullDetail;
  refreshing: boolean;
  onRefresh: () => void;
  section: Section;
  onSection: (s: Section) => void;
  /** Where the ids of the tabs and their panel start. */
  ids: string;
  now: number;
}) {
  const { t, i18n } = useTranslation();
  const p = d.pull;
  const look = pullLook(p);
  const author = p.author ?? t('github.ghost');
  const head = p.crossRepository && p.headOwner ? `${p.headOwner}:${p.headRef}` : p.headRef;
  const tabs: SectionTab[] = [
    { id: 'conversation', label: t('github.pr.conversation'), icon: <MessageSquare /> },
    {
      id: 'commits',
      label: t('github.pr.commits'),
      icon: <GitCommitHorizontal />,
      count: d.commitCount,
    },
    { id: 'checks', label: t('github.pr.checks'), icon: <ListChecks />, count: d.checks.length },
    { id: 'files', label: t('github.pr.files'), icon: <FileDiff />, count: d.changedFiles },
  ];
  return (
    <header className="border-border shrink-0 border-b px-5 pt-4 @max-[40rem]:px-3 @max-[40rem]:pt-3">
      <div className="mx-auto flex w-full max-w-[1080px] flex-col gap-2">
        {/* Narrow, the actions go under the title rather than squeeze it. */}
        <div className="flex items-start gap-3 @max-[40rem]:flex-col @max-[40rem]:gap-2">
          <h1 className="text-text min-w-0 flex-1 text-[19px] leading-snug font-bold break-words @max-[40rem]:text-[16px]">
            {p.title} <span className="text-subtle font-normal">#{p.number}</span>
          </h1>
          <div className="flex shrink-0 items-center gap-1 @max-[40rem]:-ml-1.5">
            <Tooltip content={t('github.pr.refresh')}>
              <Button
                size="icon-sm"
                variant="ghost"
                aria-label={t('github.pr.refresh')}
                onClick={onRefresh}
              >
                <RefreshCw className={cn('size-3.5', refreshing && 'animate-spin')} />
              </Button>
            </Tooltip>
            <Tooltip content={t('github.copyLink')}>
              <Button
                size="icon-sm"
                variant="ghost"
                aria-label={t('github.copyLink')}
                onClick={() =>
                  void writeText(p.url).then(
                    () => toast.success(t('github.linkCopied')),
                    (e: unknown) => toast.error(errorMessage(e)),
                  )
                }
              >
                <Link className="size-3.5" />
              </Button>
            </Tooltip>
            <CheckoutButton target={target} d={d} />
            <Button
              size="sm"
              variant="secondary"
              onClick={() => void openUrl(p.url)}
              aria-label={t('github.openOnGitHub')}
            >
              <GitHubMark className="size-3.5" />
              <span className="@max-[40rem]:hidden">{t('github.pr.onGitHub')}</span>
            </Button>
          </div>
        </div>
        <div className="text-muted flex flex-wrap items-center gap-x-2 gap-y-1 text-[12.5px]">
          <span
            data-github-state={look}
            className={cn(
              'inline-flex h-6 items-center gap-1 rounded-full px-2.5 text-[12px] font-bold',
              LOOK_BADGE[look],
            )}
          >
            <PullIcon look={look} className="size-3.5 text-current" />
            {t(`github.look.${look}`)}
          </span>
          <span className="min-w-0">
            <Trans
              i18nKey={p.state === 'merged' ? 'github.pr.mergedLine' : 'github.pr.wantsLine'}
              count={d.commitCount}
              values={{
                author: p.state === 'merged' ? (d.mergedBy ?? author) : author,
                base: p.baseRef,
                head,
              }}
              components={{
                user: <span className="text-text font-semibold" />,
                branch: <Branch />,
              }}
            />
          </span>
          <span className="text-subtle" title={new Date(p.updatedAt).toLocaleString(i18n.language)}>
            {t('github.pr.updated', {
              when: relativeTime(epochOf(p.updatedAt), now, i18n.language),
            })}
          </span>
        </div>
        <SectionTabs tabs={tabs} section={section} onSection={onSection} ids={ids} />
      </div>
    </header>
  );
}

interface SectionTab {
  id: Section;
  label: string;
  icon: ReactNode;
  count?: number;
}

/**
 * The sections of a pull request as tabs: a strip that scrolls sideways when the pane is
 * narrow, its ends fading out while there is more, with the arrow keys, Home and End moving
 * between them.
 */
function SectionTabs({
  tabs,
  section,
  onSection,
  ids,
}: {
  tabs: SectionTab[];
  section: Section;
  onSection: (s: Section) => void;
  ids: string;
}) {
  const { t } = useTranslation();
  const strip = useRef<HTMLDivElement>(null);
  const fade = useEdgeFade(strip);
  // The chosen tab in view, also when chosen with the keyboard past the end of the strip.
  useEffect(() => {
    strip.current
      ?.querySelector(`[data-github-section="${section}"]`)
      ?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [section]);
  const onKeyDown = (e: KeyboardEvent<HTMLButtonElement>) => {
    const at = tabs.findIndex((tab) => tab.id === section);
    const rtl = strip.current ? getComputedStyle(strip.current).direction === 'rtl' : false;
    const step = { ArrowRight: rtl ? -1 : 1, ArrowLeft: rtl ? 1 : -1 }[e.key];
    const to =
      e.key === 'Home'
        ? 0
        : e.key === 'End'
          ? tabs.length - 1
          : step === undefined
            ? null
            : (at + step + tabs.length) % tabs.length;
    if (to === null) return;
    e.preventDefault();
    const id = tabs[to].id;
    onSection(id);
    strip.current?.querySelector<HTMLElement>(`[data-github-section="${id}"]`)?.focus();
  };
  return (
    <div
      ref={strip}
      aria-label={t('github.pr.sections')}
      className="-mb-px flex [scrollbar-width:none] gap-1 overflow-x-auto"
      role="tablist"
      style={fade}
    >
      {tabs.map((tab) => (
        <button
          key={tab.id}
          type="button"
          role="tab"
          id={`${ids}-${tab.id}`}
          aria-selected={section === tab.id}
          aria-controls={`${ids}-panel`}
          tabIndex={section === tab.id ? 0 : -1}
          data-github-section={tab.id}
          onClick={() => onSection(tab.id)}
          onKeyDown={onKeyDown}
          className={cn(
            'flex h-9 shrink-0 items-center gap-1.5 border-b-2 px-2.5 text-[13px] font-semibold transition-colors @max-[30rem]:px-1.5 [&>svg]:size-3.5 @max-[30rem]:[&>svg]:hidden',
            section === tab.id
              ? 'border-accent text-text'
              : 'text-muted hover:text-text border-transparent',
          )}
        >
          {tab.icon}
          {tab.label}
          {tab.count === undefined ? null : (
            <span className="bg-text/[0.08] text-muted rounded-full px-1.5 text-[11px] font-bold tabular-nums">
              {tab.count}
            </span>
          )}
        </button>
      ))}
    </div>
  );
}

/**
 * Checks the pull request out in the repository the tab was opened from; once it is, brings
 * it up to date instead.
 */
function CheckoutButton({ target, d }: { target: PullTarget; d: PullDetail }) {
  const { t } = useTranslation();
  const local = target.local;
  const repo = useGit((s) => (local ? repoFor(local.source, local.root, s.repos) : null));
  const busy = useGitBusy((s) => (repo ? Boolean(s.busy[repo.key]) : false));
  const remotes = useQuery({
    queryKey: repo ? remotesKey(repo.key) : ['gitRemotes', 'none'],
    queryFn: () => (repo ? commands.gitRemotes(repo.source, repo.status.root) : []),
    enabled: Boolean(repo),
    staleTime: 60_000,
  });
  const [running, setRunning] = useState(false);
  if (!local) return null;
  const remote = remotes.data ? remoteOf(remotes.data, target.repo) : null;
  const out = repo ? isCheckedOut(repo.status, d.pull, target.repo, remote) : false;
  const label = out ? t('github.checkout.update') : t('github.checkout.button');
  return (
    <Tooltip content={out ? t('github.checkout.updateHint') : t('github.checkout.hint')}>
      <Button
        size="sm"
        variant={out ? 'secondary' : 'accent'}
        data-github-checkout={out ? 'update' : 'checkout'}
        disabled={busy || running}
        loading={running}
        onClick={() => {
          setRunning(true);
          void checkoutPull(target, d.pull).finally(() => setRunning(false));
        }}
      >
        {out ? <RefreshCw className="size-3.5" /> : <GitBranch className="size-3.5" />}
        {label}
      </Button>
    </Tooltip>
  );
}

/** A branch name in a line of text. */
function Branch({ children }: { children?: ReactNode }) {
  return (
    <span className="bg-text/[0.07] text-text rounded px-1 py-px font-mono text-[11.5px] font-semibold break-all">
      {children}
    </span>
  );
}

/** A person: the first letter of their login in a colour of their own. */
function Avatar({ login, className }: { login: string | null; className?: string }) {
  const name = login ?? '?';
  let hash = 0;
  for (const ch of name) hash = (hash * 31 + (ch.codePointAt(0) ?? 0)) >>> 0;
  return (
    <span
      aria-hidden
      style={{ background: `var(--graph-${String((hash % 7) + 1)})` }}
      className={cn(
        'inline-flex size-6 shrink-0 items-center justify-center rounded-full text-[11px] font-bold text-white uppercase',
        className,
      )}
    >
      {name.slice(0, 1)}
    </span>
  );
}

function Conversation({ d, target, now }: { d: PullDetail; target: PullTarget; now: number }) {
  const { t, i18n } = useTranslation();
  const p = d.pull;
  const host = target.repo.host;
  return (
    <div className="grid gap-6 @[56rem]:grid-cols-[minmax(0,1fr)_15rem]">
      <div className="flex min-w-0 flex-col gap-3">
        <Card
          author={p.author}
          action={t('github.pr.opened')}
          at={p.createdAt}
          url={p.url}
          now={now}
        >
          {d.body.trim() ? (
            <GitHubMarkdown source={d.body} base={p.url} host={host} className="px-4 py-3" />
          ) : (
            <p className="text-subtle px-4 py-3 text-[13px] italic">{t('github.pr.noBody')}</p>
          )}
        </Card>
        {d.hiddenEvents > 0 ? (
          <button
            type="button"
            onClick={() => void openUrl(p.url)}
            className="text-accent-text hover:bg-text/[0.05] flex items-center justify-center gap-1.5 rounded-lg py-2 text-[12.5px] font-semibold"
          >
            {t('github.pr.hiddenEvents', { count: d.hiddenEvents })}
            <SquareArrowOutUpRight className="size-3" />
          </button>
        ) : null}
        {d.events.map((e) => (
          <Event key={e.id} e={e} host={host} now={now} />
        ))}
        <StatusBox d={d} now={now} />
      </div>
      <aside className="order-first flex flex-col gap-4 @[56rem]:order-none">
        <Side title={t('github.pr.reviewers')}>
          {d.reviewers.length === 0 ? (
            <p className="text-subtle text-[12.5px]">{t('github.pr.noReviewers')}</p>
          ) : (
            <ul className="flex flex-wrap gap-x-3 gap-y-1.5 @[56rem]:flex-col">
              {d.reviewers.map((r) => (
                <li
                  key={r.login}
                  data-github-reviewer={r.login}
                  className="flex min-w-0 items-center gap-1.5 text-[12.5px]"
                >
                  <Avatar login={r.login} className="size-5 text-[10px]" />
                  <span className="text-text min-w-0 truncate font-semibold">{r.login}</span>
                  <ReviewMark state={r.state} />
                </li>
              ))}
            </ul>
          )}
        </Side>
        {p.labels.length > 0 ? (
          <Side title={t('github.pr.labels')}>
            <ul className="flex flex-wrap gap-1">
              {p.labels.map((l) => (
                <li
                  key={l.name}
                  className="inline-flex h-5 items-center rounded-full border px-2 text-[11.5px] font-semibold"
                  style={labelStyle(l.color)}
                >
                  {l.name}
                </li>
              ))}
            </ul>
          </Side>
        ) : null}
        <Side title={t('github.pr.changes')}>
          <p className="text-muted text-[12.5px] tabular-nums">
            <span className="text-success font-semibold">+{d.additions}</span>{' '}
            <span className="text-danger font-semibold">−{d.deletions}</span>{' '}
            {t('github.pr.inFiles', { count: d.changedFiles })}
          </p>
          <p
            className="text-subtle mt-1 text-[12px]"
            title={new Date(p.createdAt).toLocaleString(i18n.language)}
          >
            {t('github.pr.openedAgo', {
              when: relativeTime(epochOf(p.createdAt), now, i18n.language),
            })}
          </p>
        </Side>
      </aside>
    </div>
  );
}

/** A label's colours: its own as the border and tint, text readable on the theme. */
function labelStyle(color: string): CSSProperties {
  const hex = /^[0-9a-f]{6}$/i.test(color) ? `#${color}` : 'var(--text-muted)';
  return {
    borderColor: `color-mix(in oklab, ${hex} 60%, transparent)`,
    background: `color-mix(in oklab, ${hex} 18%, transparent)`,
    color: `color-mix(in oklab, ${hex} 45%, var(--text))`,
  };
}

function Side({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="border-border @[56rem]:border-b @[56rem]:pb-4">
      <h2 className="text-subtle mb-1.5 text-[11px] font-extrabold tracking-[0.08em] uppercase">
        {title}
      </h2>
      {children}
    </section>
  );
}

function Card({
  author,
  action,
  at,
  url,
  now,
  tone,
  children,
}: {
  author: string | null;
  action: string;
  at: string;
  url: string;
  now: number;
  tone?: string;
  children: ReactNode;
}) {
  const { t, i18n } = useTranslation();
  return (
    <article className={cn('border-border overflow-hidden rounded-xl border', tone)}>
      <header className="bg-text/[0.035] border-border flex min-w-0 items-center gap-2 border-b px-3 py-2 text-[12.5px]">
        <Avatar login={author} />
        <span className="text-text truncate font-semibold">{author ?? t('github.ghost')}</span>
        <span className="text-muted min-w-0 flex-1 truncate">
          {action} ·{' '}
          <span title={new Date(at).toLocaleString(i18n.language)}>
            {relativeTime(epochOf(at), now, i18n.language)}
          </span>
        </span>
        <Tooltip content={t('github.openOnGitHub')}>
          <button
            type="button"
            aria-label={t('github.openOnGitHub')}
            onClick={() => void openUrl(url)}
            className="text-subtle hover:text-text hover:bg-text/[0.08] flex size-6 shrink-0 items-center justify-center rounded-md"
          >
            <SquareArrowOutUpRight className="size-3" />
          </button>
        </Tooltip>
      </header>
      {children}
    </article>
  );
}

const REVIEW_TONE: Record<ReviewState, string> = {
  approved: 'text-success',
  changesRequested: 'text-danger',
  commented: 'text-muted',
  dismissed: 'text-subtle',
  pending: 'text-warning',
};

function ReviewMark({ state }: { state: ReviewState | null }) {
  const { t } = useTranslation();
  const label = state ? t(`github.review.${state}`) : t('github.review.requested');
  const Icon =
    state === 'approved'
      ? CircleCheck
      : state === 'changesRequested'
        ? CircleX
        : state === 'commented'
          ? MessageSquare
          : state === 'dismissed'
            ? CircleSlash
            : CircleDashed;
  return (
    <span title={label} className="inline-flex shrink-0">
      <Icon
        aria-label={label}
        className={cn('size-3.5', state ? REVIEW_TONE[state] : 'text-warning')}
      />
    </span>
  );
}

function Event({ e, host, now }: { e: PullEvent; host: string; now: number }) {
  const { t, i18n } = useTranslation();
  if (e.kind === 'comment') {
    return (
      <div data-github-event="comment">
        <Card author={e.author} action={t('github.pr.commented')} at={e.at} url={e.url} now={now}>
          <GitHubMarkdown source={e.body} base={e.url} host={host} className="px-4 py-3" />
        </Card>
      </div>
    );
  }
  const state = e.state ?? 'commented';
  const action = t(`github.reviewed.${state}`);
  if (!e.body.trim()) {
    // A review without a summary: one line, like GitHub's timeline.
    return (
      <div
        data-github-event="review"
        className="text-muted flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 px-3 py-1 text-[12.5px]"
      >
        <ReviewMark state={state} />
        <span className="text-text font-semibold">{e.author ?? t('github.ghost')}</span>
        <span>{action}</span>
        <span className="text-subtle" title={new Date(e.at).toLocaleString(i18n.language)}>
          · {relativeTime(epochOf(e.at), now, i18n.language)}
        </span>
        {e.codeComments > 0 ? (
          <button
            type="button"
            onClick={() => void openUrl(e.url)}
            className="text-accent-text inline-flex items-center gap-1 hover:underline"
          >
            {t('github.pr.codeComments', { count: e.codeComments })}
            <SquareArrowOutUpRight className="size-3" />
          </button>
        ) : null}
      </div>
    );
  }
  return (
    <div data-github-event="review">
      <Card
        author={e.author}
        action={action}
        at={e.at}
        url={e.url}
        now={now}
        tone={
          state === 'approved'
            ? 'border-success/50'
            : state === 'changesRequested'
              ? 'border-danger/50'
              : undefined
        }
      >
        <GitHubMarkdown source={e.body} base={e.url} host={host} className="px-4 py-3" />
        {e.codeComments > 0 ? (
          <button
            type="button"
            onClick={() => void openUrl(e.url)}
            className="text-accent-text border-border flex w-full items-center gap-1 border-t px-4 py-2 text-[12.5px] hover:underline"
          >
            {t('github.pr.codeComments', { count: e.codeComments })}
            <SquareArrowOutUpRight className="size-3" />
          </button>
        ) : null}
      </Card>
    </div>
  );
}

/** How many checks went which way. */
function checkCounts(checks: PullCheck[]) {
  const n = { failure: 0, pending: 0, success: 0, skipped: 0 };
  for (const c of checks) {
    if (c.state === 'failure' || c.state === 'cancelled') n.failure += 1;
    else if (c.state === 'pending') n.pending += 1;
    else if (c.state === 'skipped') n.skipped += 1;
    else n.success += 1;
  }
  return n;
}

/** Whether the pull request can be merged: checks, reviews, conflicts (GitHub's merge box). */
function StatusBox({ d, now }: { d: PullDetail; now: number }) {
  const { t, i18n } = useTranslation();
  const p = d.pull;
  if (p.state !== 'open') {
    const merged = p.state === 'merged';
    const at = merged ? d.mergedAt : d.closedAt;
    return (
      <div
        data-github-status={p.state}
        className={cn(
          'flex items-center gap-2.5 rounded-xl border px-4 py-3 text-[13px]',
          merged ? 'border-merged/50 bg-merged/[0.06]' : 'border-danger/40 bg-danger/[0.05]',
        )}
      >
        <PullIcon look={merged ? 'merged' : 'closed'} className="size-4" />
        <span className="text-text font-semibold">
          {merged
            ? t('github.status.merged', { who: d.mergedBy ?? t('github.ghost') })
            : t('github.status.closed')}
        </span>
        {at ? (
          <span className="text-subtle" title={new Date(at).toLocaleString(i18n.language)}>
            · {relativeTime(epochOf(at), now, i18n.language)}
          </span>
        ) : null}
      </div>
    );
  }
  const n = checkCounts(d.checks);
  const rows: { key: string; tone: 'success' | 'danger' | 'warning' | 'muted'; text: string }[] =
    [];
  if (d.checks.length > 0) {
    rows.push(
      n.failure > 0
        ? {
            key: 'checks',
            tone: 'danger',
            text: t('github.status.checksFailed', { count: n.failure }),
          }
        : n.pending > 0
          ? {
              key: 'checks',
              tone: 'warning',
              text: t('github.status.checksPending', { count: n.pending }),
            }
          : { key: 'checks', tone: 'success', text: t('github.status.checksPassed') },
    );
  }
  if (p.review === 'approved')
    rows.push({ key: 'review', tone: 'success', text: t('github.status.approved') });
  else if (p.review === 'changesRequested')
    rows.push({ key: 'review', tone: 'danger', text: t('github.status.changesRequested') });
  else if (p.review === 'reviewRequired')
    rows.push({ key: 'review', tone: 'warning', text: t('github.status.reviewRequired') });
  if (p.draft) rows.push({ key: 'merge', tone: 'muted', text: t('github.status.draft') });
  else if (d.mergeable === 'conflicting' || d.mergeState === 'dirty')
    rows.push({
      key: 'merge',
      tone: 'danger',
      text: t('github.status.conflicts', { base: p.baseRef }),
    });
  else if (d.mergeState === 'behind')
    rows.push({
      key: 'merge',
      tone: 'warning',
      text: t('github.status.behind', { base: p.baseRef }),
    });
  else if (d.mergeable === 'mergeable')
    rows.push({
      key: 'merge',
      tone: 'success',
      text: t('github.status.noConflicts', { base: p.baseRef }),
    });
  else rows.push({ key: 'merge', tone: 'muted', text: t('github.status.checking') });
  const toneClass = {
    success: 'text-success',
    danger: 'text-danger',
    warning: 'text-warning',
    muted: 'text-subtle',
  };
  const iconFor = (tone: string) =>
    tone === 'success'
      ? CircleCheck
      : tone === 'danger'
        ? CircleX
        : tone === 'warning'
          ? CircleDashed
          : CircleMinus;
  return (
    <section
      data-github-status="open"
      aria-label={t('github.status.title')}
      className="border-border divide-border divide-y rounded-xl border"
    >
      {rows.map((r) => {
        const Icon = iconFor(r.tone);
        return (
          <div
            key={r.key}
            data-github-status-row={r.key}
            className="flex items-center gap-2.5 px-4 py-2.5 text-[13px]"
          >
            <Icon className={cn('size-4 shrink-0', toneClass[r.tone])} />
            <span className="text-text">{r.text}</span>
          </div>
        );
      })}
    </section>
  );
}

function Commits({ d, target, now }: { d: PullDetail; target: PullTarget; now: number }) {
  const { t, i18n } = useTranslation();
  const hidden = d.commitCount - d.commits.length;
  return (
    <div className="flex flex-col gap-2">
      {hidden > 0 ? (
        <button
          type="button"
          onClick={() => void openUrl(`${d.pull.url}/commits`)}
          className="text-accent-text hover:bg-text/[0.05] flex items-center justify-center gap-1.5 rounded-lg py-2 text-[12.5px] font-semibold"
        >
          {t('github.pr.hiddenCommits', { count: hidden })}
          <SquareArrowOutUpRight className="size-3" />
        </button>
      ) : null}
      <ul className="border-border divide-border divide-y rounded-xl border">
        {d.commits.map((c) => (
          <li key={c.oid}>
            <button
              type="button"
              data-github-commit={c.oid}
              onClick={() => void openUrl(commitUrl(target.repo, c.oid))}
              title={t('github.openCommit')}
              className="hover:bg-text/[0.04] flex w-full min-w-0 items-center gap-3 px-4 py-2.5 text-left"
            >
              <GitCommitHorizontal className="text-subtle size-4 shrink-0" />
              <span className="min-w-0 flex-1">
                <span className="text-text block truncate text-[13px] font-semibold">
                  {c.headline}
                </span>
                <span className="text-muted block truncate text-[12px]">
                  {c.author ?? t('github.ghost')} ·{' '}
                  <span title={new Date(c.date).toLocaleString(i18n.language)}>
                    {relativeTime(epochOf(c.date), now, i18n.language)}
                  </span>
                </span>
              </span>
              <ChecksIcon state={c.checks} className="size-4" />
              <span className="text-subtle shrink-0 font-mono text-[12px]">{shortHash(c.oid)}</span>
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

const CHECK_ICON: Record<CheckState, { icon: typeof CircleCheck; tone: string }> = {
  success: { icon: CircleCheck, tone: 'text-success' },
  failure: { icon: CircleX, tone: 'text-danger' },
  pending: { icon: CircleDashed, tone: 'text-warning' },
  neutral: { icon: CircleMinus, tone: 'text-subtle' },
  skipped: { icon: CircleSlash, tone: 'text-subtle' },
  cancelled: { icon: CircleSlash, tone: 'text-danger' },
};

function Checks({ d }: { d: PullDetail }) {
  const { t } = useTranslation();
  if (d.checks.length === 0) {
    return <p className="text-subtle py-6 text-center text-[13px]">{t('github.pr.noChecks')}</p>;
  }
  const n = checkCounts(d.checks);
  const summary = [
    n.failure ? t('github.checks.failing', { count: n.failure }) : null,
    n.pending ? t('github.checks.running', { count: n.pending }) : null,
    n.success ? t('github.checks.passed', { count: n.success }) : null,
    n.skipped ? t('github.checks.skipped', { count: n.skipped }) : null,
  ].filter(Boolean);
  return (
    <div className="flex flex-col gap-2">
      <p className="text-muted text-[12.5px]">{summary.join(' · ')}</p>
      <ul className="border-border divide-border divide-y rounded-xl border">
        {d.checks.map((c, i) => {
          const { icon: Icon, tone } = CHECK_ICON[c.state];
          const label = t(`github.checkState.${c.state}`);
          const body = (
            <>
              <span title={label} className="inline-flex shrink-0">
                <Icon aria-label={label} className={cn('size-4', tone)} />
              </span>
              <span className="min-w-0 flex-1">
                <span className="text-text block truncate text-[13px]">
                  {c.workflow ? <span className="text-muted">{c.workflow} / </span> : null}
                  <span className="font-semibold">{c.name}</span>
                </span>
                {c.description ? (
                  <span className="text-subtle block truncate text-[12px]">{c.description}</span>
                ) : null}
              </span>
              {c.url ? <SquareArrowOutUpRight className="text-subtle size-3 shrink-0" /> : null}
            </>
          );
          return (
            <li key={`${c.name}\n${String(i)}`} data-github-check={c.name} data-state={c.state}>
              {c.url ? (
                <button
                  type="button"
                  onClick={() => (c.url ? void openUrl(c.url) : undefined)}
                  className="hover:bg-text/[0.04] flex w-full min-w-0 items-center gap-3 px-4 py-2.5 text-left"
                >
                  {body}
                </button>
              ) : (
                <div className="flex min-w-0 items-center gap-3 px-4 py-2.5">{body}</div>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/** The letter a changed file shows, as in the source control view. */
const FILE_LETTER: Record<FileChange, GitChange> = {
  added: 'added',
  modified: 'modified',
  deleted: 'deleted',
  renamed: 'renamed',
  copied: 'copied',
  changed: 'typeChanged',
  unchanged: 'modified',
};

function Files({ d, target, paneId }: { d: PullDetail; target: PullTarget; paneId: string }) {
  const { t } = useTranslation();
  const files = usePullFiles(target, d, true);
  if (files.isLoading) {
    return (
      <p className="text-subtle flex items-center gap-2 py-6 text-[13px]">
        <Spinner className="size-3.5" />
        {t('common.loading')}
      </p>
    );
  }
  if (!files.data) {
    return (
      <p className="text-danger py-6 text-[13px]">{files.error ? errorMessage(files.error) : ''}</p>
    );
  }
  const data = files.data;
  return (
    <div className="flex flex-col gap-2">
      <p className="text-muted text-[12.5px] tabular-nums">
        <span className="text-success font-semibold">+{d.additions}</span>{' '}
        <span className="text-danger font-semibold">−{d.deletions}</span>{' '}
        {t('github.pr.inFiles', { count: d.changedFiles })} ·{' '}
        {t('github.pr.comparedWith', { commit: shortHash(data.mergeBase) })}
      </p>
      <ul className="border-border divide-border divide-y rounded-xl border">
        {data.files.map((f) => (
          <FileRow key={f.path} f={f} onOpen={() => void openPullFile(paneId, target, data, f)} />
        ))}
      </ul>
      {data.truncated ? (
        <button
          type="button"
          onClick={() => void openUrl(`${d.pull.url}/files`)}
          className="text-accent-text hover:bg-text/[0.05] flex items-center justify-center gap-1.5 rounded-lg py-2 text-[12.5px] font-semibold"
        >
          {t('github.pr.moreFiles')}
          <SquareArrowOutUpRight className="size-3" />
        </button>
      ) : null}
    </div>
  );
}

function FileRow({ f, onOpen }: { f: PullFile; onOpen: () => void }) {
  const { t } = useTranslation();
  const name = f.path.split('/').pop() ?? f.path;
  const dir = f.path.slice(0, f.path.length - name.length).replace(/\/$/, '');
  return (
    <li>
      <button
        type="button"
        data-github-file={f.path}
        onClick={onOpen}
        title={f.previous ? `${f.previous} → ${f.path}` : f.path}
        className="hover:bg-text/[0.04] flex w-full min-w-0 items-center gap-2 px-4 py-2 text-left text-[13px]"
      >
        <EntryIcon name={name} kind="file" className="size-4 shrink-0" />
        <span
          className={cn(
            'text-text shrink-0 truncate font-semibold',
            f.change === 'deleted' && 'decoration-text/50 line-through',
          )}
        >
          {name}
        </span>
        <span className="text-subtle min-w-0 flex-1 truncate text-[12px]">
          {dir}
          {f.previous ? (
            <>
              {dir ? ' ' : null}
              <ArrowLeft className="mr-0.5 inline size-3 align-[-2px]" />
              {f.previous}
            </>
          ) : null}
        </span>
        <span className="shrink-0 text-[12px] tabular-nums">
          {f.additions ? <span className="text-success">+{f.additions}</span> : null}
          {f.additions && f.deletions ? ' ' : null}
          {f.deletions ? <span className="text-danger">−{f.deletions}</span> : null}
        </span>
        <GitLetter change={FILE_LETTER[f.change]} className="w-4 shrink-0 text-center" />
        <span className="sr-only">{t('github.pr.compare')}</span>
      </button>
    </li>
  );
}
