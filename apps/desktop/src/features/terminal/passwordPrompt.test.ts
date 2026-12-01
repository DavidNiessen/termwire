// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, it } from 'vitest';

import { isPasswordPrompt } from './passwordPrompt';

describe('password prompts', () => {
  it('recognises login password prompts', () => {
    for (const p of [
      '[sudo] password for deploy: ',
      'Password:',
      "deploy@db-1's password:",
      'doas (deploy@web) password:',
      'Password for root:',
      'Current password:',
    ]) {
      expect(isPasswordPrompt(p), p).toBe(true);
    }
  });

  it('ignores other lines', () => {
    for (const p of [
      '',
      'deploy@router:~$ ',
      'password is wrong',
      "Enter passphrase for key '/home/me/.ssh/id_ed25519':",
      'New password:',
      'Retype new password:',
      'Enter PIN:',
      'Please enter your password again:',
      'the password: field is required, and more text after it',
    ]) {
      expect(isPasswordPrompt(p), p).toBe(false);
    }
  });
});
