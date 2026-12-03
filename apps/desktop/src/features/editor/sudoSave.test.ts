// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, it } from 'vitest';

import { sudoCommand } from './sudoSave';

describe('save with sudo', () => {
  it('copies the temporary file over the file as root and cleans up', () => {
    expect(
      sudoCommand('/etc/hosts', '/tmp/termwire-sudo-a1', '/tmp/termwire-sudo-a1/content'),
    ).toBe(
      'sudo tee -- /etc/hosts < /tmp/termwire-sudo-a1/content > /dev/null; rm -rf -- /tmp/termwire-sudo-a1',
    );
    expect(sudoCommand("/etc/it's here", '/tmp/d', '/tmp/d/c')).toBe(
      "sudo tee -- '/etc/it'\\''s here' < /tmp/d/c > /dev/null; rm -rf -- /tmp/d",
    );
  });
});
