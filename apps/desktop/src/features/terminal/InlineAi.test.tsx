// SPDX-License-Identifier: GPL-3.0-or-later
import { act, render, screen, waitFor } from '@testing-library/react';
import { createRef } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { commands } from '@/lib/ipc';

import { InlineAi, type AiRequest, type InlineKeys } from './InlineAi';

vi.mock('@/lib/ipc', () => ({
  commands: {
    aiGenerateCommand: vi.fn(),
    aiFixCommand: vi.fn(),
    aiCancelRequest: vi.fn(() => Promise.resolve(null)),
  },
  errorMessage: (e: unknown) => (e instanceof Error ? e.message : String(e)),
  isCmdError: (e: unknown) => typeof e === 'object' && e !== null && 'code' in e,
}));

const generate = vi.mocked(commands.aiGenerateCommand);
const cancelRequest = vi.mocked(commands.aiCancelRequest);
const ASK: AiRequest = { mode: 'ask', prompt: 'find big files' };
const ANCHOR = { left: 10, width: 600, rowTop: 20, rowBottom: 40, height: 400, shown: true };

/** A generation the test settles by hand. */
function pending<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function setup({ request = ASK, enabled = true }: { request?: AiRequest; enabled?: boolean } = {}) {
  const keysRef = createRef<InlineKeys | null>();
  const props = {
    onPlace: vi.fn(),
    onRunLine: vi.fn(),
    onRestore: vi.fn(),
    onClose: vi.fn(),
    onOpenSettings: vi.fn(),
  };
  render(
    <InlineAi
      request={request}
      enabled={enabled}
      sessionId="s1"
      selection=""
      anchor={ANCHOR}
      keysRef={keysRef}
      look={{ fontFamily: 'monospace', fontSize: 13, background: '#000' }}
      theme={{ green: '#0a0', red: '#a00', magenta: '#a0a' }}
      {...props}
    />,
  );
  /** Presses a key in the terminal; returns whether the panel used it. */
  const press = (key: string, init: KeyboardEventInit = {}) => {
    let used = false;
    act(() => {
      used = keysRef.current?.(new KeyboardEvent('keydown', { key, ...init })) ?? false;
    });
    return used;
  };
  return { ...props, press, keysRef };
}

beforeEach(() => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe = vi.fn();
      disconnect = vi.fn();
    },
  );
});

afterEach(() => {
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

describe('inline AI answer', () => {
  it('shows a loading state that Esc cancels in the model too', () => {
    const job = pending<never>();
    generate.mockReturnValue(job.promise);
    const { press, onClose } = setup();
    expect(screen.getByTestId('ai-inline-loading')).toHaveTextContent('terminal.ai.thinking');
    const id = generate.mock.calls[0]?.[3];
    expect(id).toBeTruthy();
    // Enter again while it works is swallowed, not asked twice.
    expect(press('Enter')).toBe(true);
    expect(generate).toHaveBeenCalledTimes(1);
    expect(press('Escape')).toBe(true);
    expect(cancelRequest).toHaveBeenCalledWith(id);
    expect(onClose).toHaveBeenCalled();
  });

  it('lets typing go back to the question and stops the model', () => {
    generate.mockReturnValue(pending<never>().promise);
    const { press, onClose } = setup();
    // The key is not used: it reaches the shell and edits the question.
    expect(press('x')).toBe(false);
    expect(onClose).toHaveBeenCalled();
    expect(cancelRequest).toHaveBeenCalled();
    // Ctrl+C as well, so the shell still gets it.
    expect(press('c', { ctrlKey: true })).toBe(false);
  });

  it('pastes the answer onto the prompt, where Enter runs it in the shell', async () => {
    generate.mockResolvedValue({ command: 'du -sh *', explanation: 'Sizes.', risk: 'low' });
    const { press, onPlace, onClose } = setup();
    await screen.findByTestId('ai-inline-result');
    // On the prompt in place of the question, not run.
    expect(onPlace).toHaveBeenCalledWith('du -sh *');
    expect(screen.getByTestId('ai-inline')).toHaveTextContent('low · Sizes.');
    // Enter is the shell's: it runs the pasted line, and the AI line goes away.
    expect(press('Enter')).toBe(false);
    expect(onClose).toHaveBeenCalled();
  });

  it('puts the question back with Esc', async () => {
    generate.mockResolvedValue({ command: 'du -sh *', explanation: '', risk: 'low' });
    const { press, onRestore, onClose } = setup();
    await screen.findByTestId('ai-inline-result');
    expect(press('Escape')).toBe(true);
    expect(onRestore).toHaveBeenCalled();
    expect(onClose).toHaveBeenCalled();
  });

  it('runs the pasted command from a click as well', async () => {
    generate.mockResolvedValue({ command: 'ls', explanation: '', risk: 'low' });
    const { onRunLine } = setup();
    await screen.findByTestId('ai-inline-result');
    act(() => {
      screen.getByTestId('ai-inline-run').click();
    });
    expect(onRunLine).toHaveBeenCalled();
  });

  it('holds back the first Enter on a risky command', async () => {
    generate.mockResolvedValue({ command: 'rm -rf build', explanation: '', risk: 'high' });
    const { press, onRunLine, onClose } = setup();
    await screen.findByTestId('ai-inline-result');
    expect(press('Enter')).toBe(true);
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByRole('alert', { hidden: true })).toHaveTextContent(
      'terminal.ai.confirmRisk',
    );
    expect(screen.getByTestId('ai-inline-run')).toHaveTextContent('terminal.ai.runanyway');
    // The second Enter reaches the shell.
    expect(press('Enter')).toBe(false);
    expect(onClose).toHaveBeenCalled();
    expect(onRunLine).not.toHaveBeenCalled();
  });

  it('shows an error inline and tries again with Enter', async () => {
    generate.mockRejectedValueOnce(new Error('model failed to load'));
    generate.mockResolvedValueOnce({ command: 'ls', explanation: '', risk: 'low' });
    const { press } = setup();
    expect(await screen.findByTestId('ai-inline-error')).toHaveTextContent(
      '✗ model failed to load',
    );
    expect(press('Enter')).toBe(true);
    await screen.findByTestId('ai-inline-result');
    expect(generate).toHaveBeenCalledTimes(2);
  });

  it('ignores an answer that arrives after it was cancelled', async () => {
    const job = pending<{ command: string; explanation: string; risk: string }>();
    generate.mockReturnValue(job.promise);
    const { press } = setup();
    press('Escape');
    await act(async () => {
      job.resolve({ command: 'ls', explanation: '', risk: 'low' });
      await job.promise;
    });
    expect(screen.queryByTestId('ai-inline-result')).toBeNull();
  });

  it('fixes the last failed command', async () => {
    vi.mocked(commands.aiFixCommand).mockResolvedValue({
      command: 'git push -u origin main',
      explanation: '',
      risk: 'low',
    });
    setup({ request: { mode: 'fix' } });
    expect(screen.getByTestId('ai-inline-loading')).toHaveTextContent('terminal.ai.fixing');
    await waitFor(() => {
      expect(commands.aiFixCommand).toHaveBeenCalledWith('s1', expect.any(String));
    });
    await screen.findByTestId('ai-inline-result');
  });

  it('says how to turn the AI on when it is off', () => {
    const { press, onOpenSettings } = setup({ enabled: false });
    expect(screen.getByTestId('ai-inline')).toHaveTextContent('terminal.ai.disabledShort');
    expect(generate).not.toHaveBeenCalled();
    expect(press('Enter')).toBe(true);
    expect(onOpenSettings).toHaveBeenCalled();
  });
});
