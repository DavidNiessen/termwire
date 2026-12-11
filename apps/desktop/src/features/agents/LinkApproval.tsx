// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * The approval dialog's look for links that `tw open URL` or `$BROWSER` in a terminal asks to
 * open: where each goes, the whole link as the browser gets it (ASCII; an international host
 * name in punycode), and notes on what may surprise (an international name, an unencrypted
 * link, `localhost` of a server). Cancel, Open, or Open and allow for this host; for a saved
 * host, "Always" keeps that.
 */
import { Globe, Mail, TriangleAlert } from 'lucide-react';
import { useId, useState, type RefObject } from 'react';
import { useTranslation } from 'react-i18next';

import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/overlay';
import { cn } from '@/lib/cn';
import type { AgentApprovalRequest, AgentDecision, LinkView } from '@/lib/ipc';

/** The approval dialog for a link request. */
export function LinkDialog({
  request,
  terminal,
  armed,
  cancelRef,
  answer,
  more,
}: {
  request: AgentApprovalRequest & { link: NonNullable<AgentApprovalRequest['link']> };
  /** The name of the terminal it was asked in (its tab). */
  terminal: string;
  /** The Open buttons work (the request has been on screen for a moment). */
  armed: boolean;
  cancelRef: RefObject<HTMLButtonElement | null>;
  answer: (d: AgentDecision) => void;
  /** Requests waiting after this one. */
  more: number;
}) {
  const { t } = useTranslation();
  // "Always allow links from this host" (the dialog is mounted anew for each request).
  const [always, setAlways] = useState(false);
  const { link, origin } = request;
  const host = origin?.host ?? null;
  const count = link.links.length;
  const title = host
    ? t('agents.links.title', { host, count })
    : link.remote
      ? t('agents.links.titleServer', { count })
      : t('agents.links.titleLocal', { count });
  const description = host
    ? t('agents.approval.twDescriptionHost', { terminal, host })
    : t('agents.approval.twDescription', { terminal });
  const canAlways = link.canAlways && host !== null;
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && answer('deny')}
      title={title}
      description={description}
      footer={
        <>
          <Button ref={cancelRef} variant="ghost" onClick={() => answer('deny')} autoFocus>
            {t('agents.links.cancel')}
          </Button>
          {always ? null : (
            <Button disabled={!armed} onClick={() => answer('allowSession')}>
              {t(host ? 'agents.links.openHost' : 'agents.links.openTerminal')}
            </Button>
          )}
          <Button
            variant="primary"
            disabled={!armed}
            onClick={() => answer(always ? 'allowAlways' : 'allowOnce')}
          >
            {always ? t('agents.links.openAlways') : t('agents.links.open', { count })}
          </Button>
        </>
      }
    >
      <LinkBody
        request={request}
        host={host}
        canAlways={canAlways}
        always={always}
        setAlways={setAlways}
      />
      {more > 0 ? (
        <p className="text-subtle mt-3 text-xs">{t('agents.approval.more', { count: more })}</p>
      ) : null}
    </Dialog>
  );
}

function LinkBody({
  request,
  host,
  canAlways,
  always,
  setAlways,
}: {
  request: AgentApprovalRequest & { link: NonNullable<AgentApprovalRequest['link']> };
  host: string | null;
  canAlways: boolean;
  always: boolean;
  setAlways: (v: boolean) => void;
}) {
  const { t } = useTranslation();
  const alwaysId = useId();
  const { link } = request;
  return (
    <div className="grid gap-3" data-testid="link-approval">
      <ul className="grid max-h-[min(50dvh,360px)] gap-2.5 overflow-y-auto">
        {link.links.map((l, i) => (
          <LinkItem key={`${String(i)}-${l.url}`} link={l} remote={link.remote} host={host} />
        ))}
      </ul>
      {canAlways && host ? (
        <label
          htmlFor={alwaysId}
          className="flex cursor-pointer items-start gap-2.5 text-[13px] pointer-coarse:min-h-11 pointer-coarse:items-center"
        >
          <input
            id={alwaysId}
            type="checkbox"
            className="mt-0.5 size-4 shrink-0 accent-[var(--color-accent)] pointer-coarse:mt-0"
            checked={always}
            onChange={(e) => setAlways(e.target.checked)}
          />
          <span>{t('agents.links.always', { host })}</span>
        </label>
      ) : null}
      <p className="text-subtle text-xs">
        {always && host
          ? t('agents.links.alwaysHint', { host })
          : host
            ? t('agents.links.hostHint', { host })
            : t('agents.links.terminalHint')}
      </p>
    </div>
  );
}

function LinkItem({
  link,
  remote,
  host,
}: {
  link: LinkView;
  remote: boolean;
  host: string | null;
}) {
  const { t } = useTranslation();
  const mail = link.scheme === 'mailto';
  const notes: string[] = [];
  if (link.idn) notes.push(t('agents.links.idn'));
  if (link.scheme === 'http' && !link.loopback) notes.push(t('agents.links.http'));
  if (link.loopback && remote) {
    notes.push(host ? t('agents.links.loopbackHost', { host }) : t('agents.links.loopback'));
  }
  return (
    <li className="grid gap-1.5">
      <div className="flex min-w-0 items-center gap-2">
        {mail ? (
          <Mail className="text-muted size-4 shrink-0" aria-hidden />
        ) : (
          <Globe className="text-muted size-4 shrink-0" aria-hidden />
        )}
        <span
          className={cn(
            'min-w-0 text-[13px] font-semibold break-all',
            // Punycode reads apart in a fixed-width font (`xn--` keeps both dashes).
            link.idn && 'font-mono',
          )}
        >
          {mail
            ? link.site
              ? t('agents.links.mailTo', { to: decodeSafely(link.site) })
              : t('agents.links.newMail')
            : link.site}
        </span>
      </div>
      <pre className="bg-text/[0.05] max-h-40 overflow-auto rounded-[var(--radius-control)] p-2.5 font-mono text-xs break-all whitespace-pre-wrap select-text">
        {link.url}
      </pre>
      {notes.map((n) => (
        <p key={n} className="text-warning flex items-start gap-1.5 text-xs">
          <TriangleAlert className="mt-px size-3.5 shrink-0" aria-hidden />
          <span>{n}</span>
        </p>
      ))}
    </li>
  );
}

/** A mail link's recipients for reading: percent-escapes decoded where that leaves plain ASCII. */
function decodeSafely(s: string): string {
  try {
    const d = decodeURIComponent(s);
    return /^[\x21-\x7e]*$/.test(d) ? d : s;
  } catch {
    return s;
  }
}
