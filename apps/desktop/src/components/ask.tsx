// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Promise-based confirmation and text prompts in the app's own dialog, instead of the browser's
 * `window.confirm` / `window.prompt` (which look foreign in the app and block its window).
 * Mount [`AskHost`] once; [`askConfirm`], [`askChoice`] and [`askText`] can then be awaited from
 * anywhere.
 */
import { useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { create } from 'zustand';

import { Button } from '@/components/ui/button';
import { Field, Input } from '@/components/ui/input';
import { Dialog } from '@/components/ui/overlay';

interface ConfirmOptions {
  title: ReactNode;
  description?: ReactNode;
  /** Label of the confirming button (default: OK). */
  confirm?: string;
  /** Label of the cancelling button (default: Cancel). */
  cancel?: string;
  /** The action destroys something: the button is red. */
  danger?: boolean;
}

interface TextOptions {
  title: ReactNode;
  description?: ReactNode;
  /** Label of the text field. */
  label: string;
  initial?: string;
  placeholder?: string;
  /** Label of the confirming button (default: OK). */
  confirm?: string;
  /** Whether an empty answer may be confirmed (default: no). */
  allowEmpty?: boolean;
  /** Label of a second way to confirm (left of the confirming button), e.g. "Preview". */
  alternative?: string;
  /** Checks the text as it is typed: a problem to show, which also blocks confirming. */
  validate?: (value: string) => string | null;
}

/** An answer of [`askTextOr`]: the text, and whether the alternative button gave it. */
export interface TextAnswer {
  value: string;
  alternative: boolean;
}

interface ChoiceOptions {
  title: ReactNode;
  description?: ReactNode;
  /** The answers, left to right; the last one is the default (focused) one. */
  choices: { value: string; label: string; variant?: 'primary' | 'danger' | 'secondary' }[];
  /** Label of the cancelling button (default: Cancel). */
  cancel?: string;
}

type Request =
  | { kind: 'confirm'; id: number; opts: ConfirmOptions; resolve: (ok: boolean) => void }
  | { kind: 'text'; id: number; opts: TextOptions; resolve: (value: TextAnswer | null) => void }
  | { kind: 'choice'; id: number; opts: ChoiceOptions; resolve: (value: string | null) => void };

let nextId = 1;

const useAsk = create<{ req: Request | null }>()(() => ({ req: null }));

/** A question still open is answered with "cancel" when another one replaces it. */
function cancelPending() {
  const r = useAsk.getState().req;
  if (r?.kind === 'confirm') r.resolve(false);
  else r?.resolve(null);
}

/** Asks a yes/no question; resolves `true` when confirmed. */
export function askConfirm(opts: ConfirmOptions): Promise<boolean> {
  return new Promise((resolve) => {
    cancelPending();
    useAsk.setState({ req: { kind: 'confirm', id: nextId++, opts, resolve } });
  });
}

/** Asks to pick one of several answers; resolves the chosen `value`, or `null` when cancelled. */
export function askChoice(opts: ChoiceOptions): Promise<string | null> {
  return new Promise((resolve) => {
    cancelPending();
    useAsk.setState({ req: { kind: 'choice', id: nextId++, opts, resolve } });
  });
}

/** Asks for a line of text; resolves `null` when cancelled. */
export async function askText(opts: TextOptions): Promise<string | null> {
  return (await askTextOr(opts))?.value ?? null;
}

/**
 * Asks for a line of text, with a second way to confirm it (`opts.alternative`); resolves
 * `null` when cancelled.
 */
export function askTextOr(opts: TextOptions): Promise<TextAnswer | null> {
  return new Promise((resolve) => {
    cancelPending();
    useAsk.setState({ req: { kind: 'text', id: nextId++, opts, resolve } });
  });
}

function TextDialog({
  opts,
  done,
}: {
  opts: TextOptions;
  done: (value: TextAnswer | null) => void;
}) {
  const { t } = useTranslation();
  const [value, setValue] = useState(opts.initial ?? '');
  const problem = value ? (opts.validate?.(value) ?? null) : null;
  const ok = problem === null && ((opts.allowEmpty ?? false) || value.trim().length > 0);
  return (
    <Dialog
      open
      onOpenChange={(o) => (o ? undefined : done(null))}
      title={opts.title}
      description={opts.description}
      footer={
        <>
          <Button variant="ghost" onClick={() => done(null)}>
            {t('common.cancel')}
          </Button>
          {opts.alternative ? (
            <Button
              variant="secondary"
              disabled={!ok}
              onClick={() => done({ value, alternative: true })}
            >
              {opts.alternative}
            </Button>
          ) : null}
          <Button
            variant="primary"
            disabled={!ok}
            onClick={() => done({ value, alternative: false })}
          >
            {opts.confirm ?? t('common.ok')}
          </Button>
        </>
      }
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (ok) done({ value, alternative: false });
        }}
      >
        <Field label={opts.label} error={problem ?? undefined}>
          {(id) => (
            <Input
              id={id}
              autoFocus
              value={value}
              aria-invalid={problem !== null}
              placeholder={opts.placeholder}
              onFocus={(e) => e.currentTarget.select()}
              onChange={(e) => setValue(e.target.value)}
            />
          )}
        </Field>
      </form>
    </Dialog>
  );
}

/** Renders the open question, if any. Mount once near the root. */
export function AskHost() {
  const { t } = useTranslation();
  const req = useAsk((s) => s.req);
  if (!req) return null;
  const finish = <T,>(resolve: (v: T) => void, value: T) => {
    useAsk.setState({ req: null });
    resolve(value);
  };
  if (req.kind === 'text') {
    return <TextDialog key={req.id} opts={req.opts} done={(v) => finish(req.resolve, v)} />;
  }
  if (req.kind === 'choice') {
    const { choices } = req.opts;
    return (
      <Dialog
        open
        onOpenChange={(o) => (o ? undefined : finish(req.resolve, null))}
        title={req.opts.title}
        description={req.opts.description}
        footer={
          <>
            <Button variant="ghost" onClick={() => finish(req.resolve, null)}>
              {req.opts.cancel ?? t('common.cancel')}
            </Button>
            {choices.map((c, i) => (
              <Button
                key={c.value}
                autoFocus={i === choices.length - 1}
                variant={c.variant ?? (i === choices.length - 1 ? 'primary' : 'secondary')}
                onClick={() => finish(req.resolve, c.value)}
              >
                {c.label}
              </Button>
            ))}
          </>
        }
      >
        {null}
      </Dialog>
    );
  }
  const { opts } = req;
  return (
    <Dialog
      open
      onOpenChange={(o) => (o ? undefined : finish(req.resolve, false))}
      title={opts.title}
      description={opts.description}
      footer={
        <>
          <Button variant="ghost" onClick={() => finish(req.resolve, false)}>
            {opts.cancel ?? t('common.cancel')}
          </Button>
          <Button
            autoFocus
            variant={opts.danger ? 'danger' : 'primary'}
            onClick={() => finish(req.resolve, true)}
          >
            {opts.confirm ?? t('common.ok')}
          </Button>
        </>
      }
    >
      {null}
    </Dialog>
  );
}
