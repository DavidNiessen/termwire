// SPDX-License-Identifier: GPL-3.0-or-later
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { AiCommandBar } from './AiCommandBar';

vi.mock('@/lib/ipc', () => ({
  commands: {
    aiGenerateCommand: vi.fn(() =>
      Promise.resolve({ command: 'echo hello world', explanation: 'Prints it.', risk: 'low' }),
    ),
    aiFixCommand: vi.fn(),
    platformInfo: vi.fn(() => new Promise(() => undefined)),
  },
  errorMessage: (e: unknown) => String(e),
}));

function renderBar(onRun: (c: string) => void) {
  const client = new QueryClient();
  return render(
    <QueryClientProvider client={client}>
      <AiCommandBar
        request={{ mode: 'ask', prompt: 'echo hello world' }}
        enabled
        sessionId="s1"
        selection=""
        onInsert={() => undefined}
        onRun={onRun}
        onClose={() => undefined}
        onOpenSettings={() => undefined}
      />
    </QueryClientProvider>,
  );
}

describe('AI command bar', () => {
  it('runs the suggestion with Ctrl+Enter from the prompt', async () => {
    const onRun = vi.fn();
    renderBar(onRun);
    await screen.findByText('echo hello world', { selector: 'code' });
    // The prompt gets focus in an effect, which can land after the answer is shown.
    await waitFor(() => {
      expect(screen.getByTestId('ai-bar').contains(document.activeElement)).toBe(true);
    });
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Enter', ctrlKey: true });
    expect(onRun).toHaveBeenCalledWith('echo hello world');
  });

  it('runs it with Ctrl+Enter after a click on the suggested command', async () => {
    const onRun = vi.fn();
    renderBar(onRun);
    const code = await screen.findByText('echo hello world', { selector: 'code' });
    // A click to read or select the command moves focus out of the prompt.
    const result = code.closest<HTMLElement>('[tabindex]');
    result?.focus();
    fireEvent.keyDown(result ?? code, { key: 'Enter', ctrlKey: true });
    expect(onRun).toHaveBeenCalledWith('echo hello world');
  });

  it('takes the focus back when the answer arrives', async () => {
    const outside = document.createElement('button');
    document.body.append(outside);
    const onRun = vi.fn();
    renderBar(onRun);
    outside.focus();
    await screen.findByText('echo hello world', { selector: 'code' });
    await waitFor(() => {
      expect(screen.getByTestId('ai-bar').contains(document.activeElement)).toBe(true);
    });
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Enter', metaKey: true });
    expect(onRun).toHaveBeenCalledWith('echo hello world');
    outside.remove();
  });
});
