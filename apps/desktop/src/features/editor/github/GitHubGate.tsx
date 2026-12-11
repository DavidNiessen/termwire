// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * What stands between a GitHub view and its content: the GitHub CLI must be installed, and
 * logged in to the repository's host. Says what is missing and offers the way there (the CLI's
 * download page; `gh auth login` in a terminal), then checks again.
 */
import { openUrl } from '@tauri-apps/plugin-opener';
import { LogIn, RefreshCw, Download } from 'lucide-react';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/controls';
import { cn } from '@/lib/cn';
import { errorMessage, isCmdError, type GitHubStatus } from '@/lib/ipc';
import { usePlatform } from '@/lib/platform';
import { queryClient } from '@/lib/queries';
import { useApp } from '@/stores/app';

import { localTerminalTab } from '../../terminal/tabActions';
import { GITHUB_STATUS_KEY, useGitHubStatus } from './github';
import { GitHubMark } from './GitHubMark';

export const CLI_URL = 'https://cli.github.com';

/** What the GitHub CLI allows on `host`. */
export type GitHubAccess = 'loading' | 'missing' | 'loggedOut' | 'broken' | 'ok';

export function accessOf(status: GitHubStatus | undefined, host: string): GitHubAccess {
  if (!status) return 'loading';
  if (!status.installed) return 'missing';
  // Too old to say who is logged in: let it try, and its errors say the rest.
  if (status.tooOld) return 'ok';
  const accounts = status.accounts.filter((a) => a.host === host);
  const active = accounts.find((a) => a.active) ?? accounts[0];
  if (!active) return 'loggedOut';
  return active.ok ? 'ok' : 'broken';
}

/** The command that logs the GitHub CLI in to `host`, for a terminal. */
export function loginCommand(host: string): string {
  // Hosts come from remotes and are checked like the CLI's: nothing a shell would read.
  const safe = /^[a-z0-9.-]+$/i.test(host) ? host : 'github.com';
  return safe === 'github.com' ? 'gh auth login' : `gh auth login --hostname ${safe}`;
}

/** Runs `gh auth login` for `host` in a new local terminal. */
export function loginInTerminal(host: string): void {
  useApp.getState().openTab({ ...localTerminalTab(), initialInput: `${loginCommand(host)}\r` });
}

/** Asks the GitHub CLI again who it is logged in as, and reads `also` again. */
export function checkAgain(also?: readonly unknown[]): void {
  void queryClient.invalidateQueries({ queryKey: GITHUB_STATUS_KEY });
  if (also) void queryClient.invalidateQueries({ queryKey: also });
}

/** An error that means the GitHub CLI has no (working) login for the host. */
export function isLoginError(e: unknown): boolean {
  return isCmdError(e) && e.code === 'authentication';
}

/**
 * `children` once the GitHub CLI can be used on `host`, else what to do about it. `error`, a
 * failed read of the content, shows here too (a login that stopped working, a network error).
 * `compact` for the side bar.
 */
export function GitHubGate({
  host,
  compact = false,
  error,
  retryKey,
  children,
}: {
  host: string;
  compact?: boolean;
  error?: unknown;
  /** What to read again with Check Again / Retry. */
  retryKey?: readonly unknown[];
  children: ReactNode;
}) {
  const { t } = useTranslation();
  const status = useGitHubStatus();
  const platform = usePlatform();
  let access = accessOf(status.data, host);
  if (access === 'ok' && isLoginError(error)) access = 'loggedOut';

  if (access === 'loading') {
    return status.error ? (
      <Note compact={compact} tone="danger" text={errorMessage(status.error)}>
        <Action compact={compact} icon={<RefreshCw />} onClick={() => checkAgain(retryKey)}>
          {t('github.gate.retry')}
        </Action>
      </Note>
    ) : (
      <div
        className={cn(
          'text-subtle flex items-center gap-2 text-[12.5px]',
          compact ? 'py-1 pl-6' : 'p-6',
        )}
      >
        <Spinner className="size-3.5" />
        {t('common.loading')}
      </div>
    );
  }
  if (access === 'missing') {
    return (
      <Note
        compact={compact}
        title={t('github.gate.missingTitle')}
        text={platform.mobile ? t('github.gate.missingMobile') : t('github.gate.missing')}
      >
        {platform.mobile ? null : (
          <>
            <Action compact={compact} icon={<Download />} onClick={() => void openUrl(CLI_URL)}>
              {t('github.gate.install')}
            </Action>
            <Action compact={compact} icon={<RefreshCw />} onClick={() => checkAgain(retryKey)}>
              {t('github.gate.checkAgain')}
            </Action>
          </>
        )}
      </Note>
    );
  }
  if (access === 'loggedOut' || access === 'broken') {
    return (
      <Note
        compact={compact}
        title={t('github.gate.loginTitle', { host })}
        text={
          access === 'broken'
            ? t('github.gate.broken', { host })
            : t('github.gate.loggedOut', { host, command: loginCommand(host) })
        }
      >
        {platform.localTerminal ? (
          <Action compact={compact} icon={<LogIn />} onClick={() => loginInTerminal(host)}>
            {t('github.gate.login')}
          </Action>
        ) : null}
        <Action compact={compact} icon={<RefreshCw />} onClick={() => checkAgain(retryKey)}>
          {t('github.gate.checkAgain')}
        </Action>
      </Note>
    );
  }
  if (error) {
    return (
      <Note compact={compact} tone="danger" text={errorMessage(error)}>
        <Action compact={compact} icon={<RefreshCw />} onClick={() => checkAgain(retryKey)}>
          {t('github.gate.retry')}
        </Action>
      </Note>
    );
  }
  return <>{children}</>;
}

function Note({
  compact,
  title,
  text,
  tone,
  children,
}: {
  compact: boolean;
  title?: string;
  text: string;
  tone?: 'danger';
  children?: ReactNode;
}) {
  if (compact) {
    return (
      <div data-github-gate className="flex flex-col items-start gap-1.5 py-1 pr-2 pl-6">
        {title ? <p className="text-text text-[12.5px] font-semibold">{title}</p> : null}
        <p className={cn('text-[12px] leading-snug', tone ? 'text-danger' : 'text-muted')}>
          {text}
        </p>
        {children ? <div className="flex flex-wrap gap-1.5">{children}</div> : null}
      </div>
    );
  }
  return (
    <div
      data-github-gate
      className="mx-auto flex max-w-md flex-col items-center gap-3 px-6 py-12 text-center"
    >
      <span className="bg-text/[0.06] text-muted flex size-12 items-center justify-center rounded-[var(--radius-card)]">
        <GitHubMark className="size-6" />
      </span>
      {title ? <h2 className="text-text text-[15px] font-semibold">{title}</h2> : null}
      <p className={cn('text-[13px] leading-relaxed', tone ? 'text-danger' : 'text-muted')}>
        {text}
      </p>
      {children ? <div className="flex flex-wrap justify-center gap-2">{children}</div> : null}
    </div>
  );
}

function Action({
  compact,
  icon,
  onClick,
  children,
}: {
  compact: boolean;
  icon: ReactNode;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <Button
      size="sm"
      variant="secondary"
      onClick={onClick}
      className={cn('[&_svg]:size-3.5', compact && 'h-7 px-2.5 text-[12px]')}
    >
      {icon}
      {children}
    </Button>
  );
}
