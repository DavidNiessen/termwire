// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Asking the local AI for a command right in the terminal: type `# what you want` and press
 * Enter (or use the AI shortcut, or "Fix with AI" on a failed block). Everything happens on the
 * prompt line and the terminal rows under it; focus never leaves the terminal.
 *
 * - While it generates, a spinner line sits under the question. Esc cancels (the model
 *   stops) and leaves the question to edit; typing or Ctrl+C does the same and reaches the
 *   shell.
 * - The answer is pasted onto the prompt in place of the question, like typed text: Enter runs
 *   it through the shell, typing edits it, Esc puts the question back. A line under it says
 *   how risky it is and what it does. A high or critical risk command holds back the first
 *   Enter and asks for a second one.
 * - An error (or the AI being off) is a line under the prompt: Enter tries again (or opens
 *   the settings), Esc closes it.
 *
 * Nothing runs without the user pressing Enter on the pasted command.
 */
import type { ITheme } from '@xterm/xterm';
import { useCallback, useEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { useTranslation } from 'react-i18next';

import { commands, errorMessage, isCmdError, type AiSuggestion } from '@/lib/ipc';

import { InlinePanel, type PromptAnchor, type TerminalLook } from './InlinePanel';

export type AiRequest = { mode: 'ask'; prompt: string } | { mode: 'fix' };

/** Handles a keydown while the AI line is shown; `true` when it used the key. */
export type InlineKeys = (e: KeyboardEvent) => boolean;

/** Risks that hold back the first Enter. */
const CONFIRM_RISKS = new Set(['high', 'critical']);

/** Keys that only modify others never close the line. */
const MODIFIERS = new Set(['Shift', 'Control', 'Alt', 'Meta', 'CapsLock', 'AltGraph']);

/** A terminal-style spinner. */
const SPINNER = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏'];

type State =
  | { phase: 'loading' }
  | { phase: 'placed'; suggestion: AiSuggestion; confirming: boolean }
  | { phase: 'error'; message: string }
  | { phase: 'disabled' };

/** A key the user can press, or click: `↵ run`. Keeps the terminal focused when clicked. */
function KeyLink({
  k,
  label,
  onClick,
  fg,
  dim,
  testId,
}: {
  k: string;
  label: string;
  onClick: () => void;
  fg: string;
  dim: string;
  testId?: string;
}) {
  return (
    <button
      type="button"
      data-testid={testId}
      onMouseDown={(e) => e.preventDefault()}
      onClick={onClick}
      className="cursor-pointer underline-offset-2 hover:underline"
      style={{ color: dim, font: 'inherit' }}
    >
      <span style={{ color: fg }}>{k}</span> {label}
    </button>
  );
}

function newRequestId(): string {
  return typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
}

export function InlineAi({
  request,
  enabled,
  sessionId,
  selection,
  anchor,
  keysRef,
  look,
  theme,
  onPlace,
  onRunLine,
  onRestore,
  onClose,
  onOpenSettings,
}: {
  request: AiRequest;
  enabled: boolean;
  sessionId: string | null;
  /** Selected terminal text, given to the model as context. */
  selection: string;
  anchor: PromptAnchor;
  /** Set to this line's key handler while it is shown. */
  keysRef: RefObject<InlineKeys | null>;
  look: TerminalLook;
  /** The terminal's colours. */
  theme: ITheme;
  /** Puts the command on the prompt in place of what is there (never runs it). */
  onPlace: (command: string) => void;
  /** Runs what is on the prompt, as Enter in the shell would (a click on "run"). */
  onRunLine: () => void;
  /** Puts back what the prompt held before: the `# question`, or nothing. */
  onRestore: () => void;
  onClose: () => void;
  onOpenSettings: () => void;
}) {
  const { t } = useTranslation();
  const [state, setState] = useState<State>(enabled ? { phase: 'loading' } : { phase: 'disabled' });
  /** Bumped by "try again": starts a new generation. */
  const [attempt, setAttempt] = useState(0);
  const [frame, setFrame] = useState(0);
  const running = useRef<string | null>(null);
  const onPlaceRef = useRef(onPlace);
  useEffect(() => {
    onPlaceRef.current = onPlace;
  });

  const cancel = useCallback(() => {
    const id = running.current;
    running.current = null;
    if (id) void commands.aiCancelRequest(id).catch(() => undefined);
  }, []);

  useEffect(() => {
    if (!enabled) return;
    const id = newRequestId();
    running.current = id;
    const call =
      request.mode === 'fix'
        ? commands.aiFixCommand(sessionId ?? '', id)
        : commands.aiGenerateCommand(request.prompt, sessionId, selection || null, id);
    call.then(
      (suggestion) => {
        if (running.current !== id) return;
        running.current = null;
        setState({ phase: 'placed', suggestion, confirming: false });
        onPlaceRef.current(suggestion.command);
      },
      (e: unknown) => {
        // A cancelled request was closed by the user already: nothing to show.
        if (running.current !== id || (isCmdError(e) && e.code === 'cancelled')) return;
        running.current = null;
        setState({ phase: 'error', message: errorMessage(e) });
      },
    );
    // Closing (or leaving the tab) stops the model.
    return cancel;
  }, [attempt, cancel, enabled, request, selection, sessionId]);

  const loading = state.phase === 'loading';
  useEffect(() => {
    if (!loading) return;
    const timer = setInterval(() => setFrame((f) => (f + 1) % SPINNER.length), 80);
    return () => clearInterval(timer);
  }, [loading]);

  const close = useCallback(() => {
    cancel();
    onClose();
  }, [cancel, onClose]);

  const retry = () => {
    setState({ phase: 'loading' });
    setAttempt((n) => n + 1);
  };

  const back = () => {
    onRestore();
    close();
  };

  /** Enter on the pasted command: held back once for a risky one. */
  const enter = (): boolean => {
    if (state.phase !== 'placed') return false;
    if (CONFIRM_RISKS.has(state.suggestion.risk) && !state.confirming) {
      setState({ ...state, confirming: true });
      return true;
    }
    return false;
  };

  const keys: InlineKeys = (e) => {
    if (MODIFIERS.has(e.key)) return false;
    const plain = !e.ctrlKey && !e.metaKey && !e.altKey;
    if (e.key === 'Escape') {
      if (state.phase === 'placed') back();
      else close();
      return true;
    }
    switch (state.phase) {
      case 'loading':
        // Enter again while it works would only ask the same question twice.
        if (e.key === 'Enter') return true;
        break;
      case 'placed':
        if (e.key === 'Enter' && enter()) return true;
        break;
      case 'error':
        if (e.key === 'Enter' && plain) {
          retry();
          return true;
        }
        break;
      case 'disabled':
        if (e.key === 'Enter' && plain) {
          onOpenSettings();
          return true;
        }
        break;
    }
    // Everything else belongs to the shell: Enter runs the pasted command, typing edits it
    // (or the question), Ctrl+C clears the line. The AI line goes away; a generation still
    // running stops.
    close();
    return false;
  };
  const keysLatest = useRef(keys);
  useEffect(() => {
    keysLatest.current = keys;
  });
  useEffect(() => {
    const handler: InlineKeys = (e) => keysLatest.current(e);
    keysRef.current = handler;
    return () => {
      if (keysRef.current === handler) keysRef.current = null;
    };
  }, [keysRef]);

  const dim = theme.brightBlack ?? '#888888';
  const fg = theme.foreground ?? '#cccccc';
  const accent = theme.magenta ?? fg;
  const danger = theme.red ?? '#e05561';
  const riskColor: Partial<Record<string, string>> = {
    low: theme.green,
    medium: theme.yellow,
    high: danger,
    critical: danger,
  };

  const link = { fg, dim };
  const gap = '   ';

  let body: ReactNode;
  let testId: string;
  if (state.phase === 'disabled') {
    testId = 'ai-inline-disabled';
    body = (
      <div>
        <span style={{ color: accent }}>✦ </span>
        <span style={{ color: dim }}>{t('terminal.ai.disabledShort')}</span>
        {gap}
        <KeyLink
          {...link}
          k="↵"
          label={t('terminal.ai.openSettings').toLowerCase()}
          onClick={onOpenSettings}
        />
        {gap}
        <KeyLink {...link} k="esc" label={t('common.close').toLowerCase()} onClick={close} />
      </div>
    );
  } else if (state.phase === 'loading') {
    testId = 'ai-inline-loading';
    body = (
      <div>
        <span style={{ color: accent }}>{SPINNER[frame]} </span>
        <span style={{ color: dim }}>
          {request.mode === 'fix' ? t('terminal.ai.fixing') : t('terminal.ai.thinking')}
        </span>
        {gap}
        <KeyLink {...link} k="esc" label={t('common.cancel').toLowerCase()} onClick={close} />
      </div>
    );
  } else if (state.phase === 'error') {
    testId = 'ai-inline-error';
    body = (
      <div>
        <span style={{ color: danger }}>✗ {state.message}</span>
        {gap}
        <KeyLink {...link} k="↵" label={t('terminal.ai.retry').toLowerCase()} onClick={retry} />
        {gap}
        <KeyLink {...link} k="esc" label={t('common.close').toLowerCase()} onClick={close} />
      </div>
    );
  } else {
    testId = 'ai-inline-result';
    const { suggestion, confirming } = state;
    const risk = t(`terminal.ai.risk.${suggestion.risk}`, { defaultValue: suggestion.risk });
    body = (
      <>
        <div>
          <span style={{ color: accent }}>✦ </span>
          <span style={{ color: riskColor[suggestion.risk] ?? dim }}>{risk}</span>
          {suggestion.explanation ? (
            <span style={{ color: dim }}> · {suggestion.explanation}</span>
          ) : null}
        </div>
        {confirming ? (
          <div role="alert" style={{ color: danger }}>
            {'  '}
            {t('terminal.ai.confirmRisk', { risk })}
          </div>
        ) : null}
        <div>
          {'  '}
          <KeyLink
            {...link}
            testId="ai-inline-run"
            k="↵"
            label={(confirming ? t('terminal.ai.runAnyway') : t('terminal.run')).toLowerCase()}
            onClick={() => {
              // The same as pressing Enter on the prompt.
              if (enter()) return;
              close();
              onRunLine();
            }}
          />
          {gap}
          <KeyLink {...link} k="esc" label={t('terminal.ai.back').toLowerCase()} onClick={back} />
        </div>
      </>
    );
  }

  return (
    <InlinePanel anchor={anchor} label={t('terminal.ai.title')} testId={testId} look={look}>
      <div data-testid="ai-inline">{body}</div>
    </InlinePanel>
  );
}
