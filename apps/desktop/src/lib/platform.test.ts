// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, it } from 'vitest';

import type { PlatformInfo } from './ipc';
import { formatShortcut, guessKind } from './platform';

describe('guessKind', () => {
  it('tells the system from the web view’s user agent', () => {
    // WebView2 on Windows, WKWebView on macOS, WebKitGTK on Linux.
    expect(
      guessKind(
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0',
      ),
    ).toBe('windows');
    expect(
      guessKind(
        'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko)',
      ),
    ).toBe('macos');
    expect(
      guessKind('Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/605.1.15 (KHTML, like Gecko)'),
    ).toBe('linux');
    expect(
      guessKind('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15'),
    ).toBe('ios');
    expect(guessKind('Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36')).toBe(
      'android',
    );
  });
});

describe('formatShortcut', () => {
  const on = (kind: PlatformInfo['kind']): PlatformInfo => ({
    kind,
    mobile: false,
    arch: 'x86_64',
    version: '1',
    decorationLayout: null,
    nativeDecorations: false,
    localTerminal: true,
    windowsBuild: null,
  });

  it('writes each chord of a key sequence', () => {
    expect(formatShortcut(on('linux'), 'Mod+K Mod+S')).toBe('Ctrl+K Ctrl+S');
    expect(formatShortcut(on('macos'), 'Mod+K Mod+S')).toBe('⌘K ⌘S');
    expect(formatShortcut(on('macos'), 'Ctrl+A %')).toBe('⌃A %');
    expect(formatShortcut(on('windows'), 'Mod+Shift+T')).toBe('Ctrl+Shift+T');
  });
});
