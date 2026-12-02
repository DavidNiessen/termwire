// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, it } from 'vitest';

import { installCommand, installUrl } from './install';

describe('language server install commands', () => {
  it('has one command for every platform, or one per platform', () => {
    expect(installCommand('typescript', 'linux')).toBe(
      'npm install -g typescript typescript-language-server',
    );
    expect(installCommand('typescript', 'windows')).toBe(installCommand('typescript', 'macos'));
    expect(installCommand('clangd', 'macos')).toBe('brew install llvm');
    expect(installCommand('clangd', 'linux')).toBe('sudo apt install clangd');
  });

  it('has none where it knows none, but the install page', () => {
    expect(installCommand('lua', 'linux')).toBeNull();
    expect(installUrl('lua')).toMatch(/^https:\/\//);
    expect(installCommand('my-own-server', 'linux')).toBeNull();
    expect(installUrl('my-own-server')).toBeNull();
  });
});
