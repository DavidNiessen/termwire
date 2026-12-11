// SPDX-License-Identifier: GPL-3.0-or-later
/** Interactive prompts raised by the core during connection: host key trust and auth. */
import { ShieldAlert, ShieldQuestion } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { Button } from '@/components/ui/button';
import { Field, Input, PasswordInput } from '@/components/ui/input';
import { Dialog } from '@/components/ui/overlay';
import type { AuthPromptEvent, HostKeyEvent } from '@/lib/ipc';

export type PendingPrompt =
  { kind: 'hostKey'; event: HostKeyEvent } | { kind: 'auth'; event: AuthPromptEvent };

export function HostKeyDialog({
  event,
  onAccept,
  onReject,
}: {
  event: HostKeyEvent;
  onAccept: (remember: boolean) => void;
  onReject: () => void;
}) {
  const { t } = useTranslation();
  const changed = event.status === 'changed';
  const revoked = event.status === 'revoked';
  return (
    <Dialog
      open
      onOpenChange={(o) => {
        if (!o) onReject();
      }}
      title={
        <span className="flex items-center gap-2">
          {changed || revoked ? (
            <ShieldAlert className="text-danger size-5" />
          ) : (
            <ShieldQuestion className="text-warning size-5" />
          )}
          {revoked
            ? t('hostKey.revokedTitle')
            : changed
              ? t('hostKey.changedTitle')
              : t('hostKey.unknownTitle')}
        </span>
      }
      description={
        revoked
          ? t('hostKey.revokedDescription')
          : changed
            ? t('hostKey.changedDescription', { host: event.host })
            : t('hostKey.unknownDescription', { host: event.host })
      }
      footer={
        revoked ? (
          <Button variant="primary" onClick={onReject}>
            {t('common.close')}
          </Button>
        ) : (
          <>
            <Button variant="ghost" onClick={onReject}>
              {t('hostKey.reject')}
            </Button>
            {/* A changed key is only accepted by deliberately replacing the old one. */}
            {changed ? null : (
              <Button onClick={() => onAccept(false)}>{t('hostKey.acceptOnce')}</Button>
            )}
            <Button variant={changed ? 'danger' : 'primary'} onClick={() => onAccept(true)}>
              {changed ? t('hostKey.replace') : t('hostKey.trust')}
            </Button>
          </>
        )
      }
    >
      <dl className="bg-surface-2 grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 rounded-[var(--radius-card)] p-4 text-[13px]">
        <dt className="text-muted">{t('hostKey.host')}</dt>
        <dd className="selectable font-mono">
          {event.host}:{event.port}
        </dd>
        <dt className="text-muted">{t('hostKey.type')}</dt>
        <dd className="font-mono">{event.keyType}</dd>
        <dt className="text-muted">{t('hostKey.fingerprint')}</dt>
        <dd className="selectable font-mono break-all">{event.fingerprint}</dd>
        {event.previousFingerprints.length > 0 ? (
          <>
            <dt className="text-muted">{t('hostKey.previous')}</dt>
            <dd className="selectable text-danger font-mono break-all">
              {event.previousFingerprints.join('\n')}
            </dd>
          </>
        ) : null}
      </dl>
      {event.randomart ? (
        <pre className="bg-surface-2 text-muted mt-3 overflow-x-auto rounded-[var(--radius-card)] p-3 font-mono text-[11px] leading-tight">
          {event.randomart}
        </pre>
      ) : null}
      {changed ? <p className="text-danger mt-3 text-[13px]">{t('hostKey.mitmWarning')}</p> : null}
    </Dialog>
  );
}

export function AuthPromptDialog({
  event,
  onSubmit,
  onCancel,
}: {
  event: AuthPromptEvent;
  onSubmit: (answers: string[]) => void;
  onCancel: () => void;
}) {
  const { t } = useTranslation();
  const [answers, setAnswers] = useState<string[]>(() => event.prompts.map(() => ''));
  // A server's keyboard-interactive text, or a question from git or ssh, must never pass for
  // Termwire's own prompts (key passphrase, PIN): fixed title, its text only inside a marked
  // box or as the field's label.
  const fromServer = event.origin === 'server';
  const fromProgram = event.origin === 'program';
  // git or ssh asking yes or no (an unknown host key): no field, Yes answers.
  const confirmOnly = fromProgram && event.prompts.length === 0;
  return (
    <Dialog
      open
      onOpenChange={(o) => {
        if (!o) onCancel();
      }}
      title={
        fromServer
          ? t('auth.serverTitle', { target: event.target })
          : fromProgram
            ? t('auth.programTitle', { target: event.target })
            : event.name || t('auth.title', { target: event.target })
      }
      description={
        fromServer
          ? t('auth.serverNotice')
          : fromProgram
            ? t('auth.programNotice')
            : event.instructions || undefined
      }
      footer={
        <>
          <Button variant="ghost" onClick={onCancel}>
            {t('common.cancel')}
          </Button>
          <Button variant="primary" onClick={() => onSubmit(answers)}>
            {confirmOnly ? t('auth.yes') : t('auth.continue')}
          </Button>
        </>
      }
    >
      <form
        className="grid gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          onSubmit(answers);
        }}
      >
        {fromProgram && event.instructions ? (
          <div className="bg-surface-2 rounded-[var(--radius-card)] p-3 text-[13px]">
            <p className="text-muted mb-1 text-[11px]">{t('auth.programText')}</p>
            <p className="selectable font-mono text-[12px] break-words whitespace-pre-wrap">
              {event.instructions}
            </p>
          </div>
        ) : null}
        {fromServer && (event.name || event.instructions) ? (
          <div className="bg-surface-2 rounded-[var(--radius-card)] p-3 text-[13px]">
            <p className="text-muted mb-1 text-[11px]">{t('auth.serverText')}</p>
            {event.name ? <p className="selectable font-medium break-words">{event.name}</p> : null}
            {event.instructions ? (
              <p className="selectable break-words whitespace-pre-wrap">{event.instructions}</p>
            ) : null}
          </div>
        ) : null}
        {event.prompts.map((p, i) => (
          <Field key={`${p.text}-${String(i)}`} label={p.text}>
            {(id) =>
              p.echo ? (
                <Input
                  id={id}
                  autoFocus={i === 0}
                  value={answers[i] ?? ''}
                  onChange={(e) =>
                    setAnswers((a) => a.map((x, j) => (j === i ? e.target.value : x)))
                  }
                />
              ) : (
                <PasswordInput
                  id={id}
                  autoFocus={i === 0}
                  value={answers[i] ?? ''}
                  onChange={(e) =>
                    setAnswers((a) => a.map((x, j) => (j === i ? e.target.value : x)))
                  }
                />
              )
            }
          </Field>
        ))}
        <button type="submit" className="hidden" aria-hidden tabIndex={-1} />
      </form>
    </Dialog>
  );
}
