// SPDX-License-Identifier: GPL-3.0-or-later
import { beforeAll, describe, expect, it } from 'vitest';

// A classic script that sets a global, as in the isolation iframe.
import '../../isolation/index.js';

type Hook = (payload: unknown) => unknown;

let hook: Hook;

beforeAll(() => {
  hook = (window as unknown as { __TAURI_ISOLATION_HOOK__: Hook }).__TAURI_ISOLATION_HOOK__;
});

describe('isolation hook', () => {
  it('passes app and plugin commands', () => {
    for (const cmd of ['session_write', 'plugin:event|listen', 'plugin:dialog|open']) {
      const payload = { cmd, payload: {} };
      expect(hook(payload)).toBe(payload);
    }
  });

  it("passes Tauri's fetch of large channel messages", () => {
    // Rejecting it stalls the channel: a terminal stops showing output after a big burst.
    const payload = { cmd: 'plugin:__TAURI_CHANNEL__|fetch', payload: null };
    expect(hook(payload)).toBe(payload);
  });

  it('rejects malformed commands', () => {
    for (const cmd of ['plugin:__TAURI_CHANNEL__|other', 'Session_Write', 'a;b', 42]) {
      expect(() => hook({ cmd, payload: {} })).toThrow('invalid IPC command');
    }
    expect(() => hook(null)).toThrow('invalid IPC payload');
  });
});
