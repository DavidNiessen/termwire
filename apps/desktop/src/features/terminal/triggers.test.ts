// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, it } from 'vitest';

import { compileTriggers, COOLDOWN_MS, matchLine, type TriggerRule } from './triggers';

const rule = (pattern: string, extra: Partial<TriggerRule> = {}): TriggerRule => ({
  pattern,
  caseSensitive: false,
  action: 'notify',
  ...extra,
});

describe('triggers', () => {
  it('skips invalid, empty, disabled and out-of-scope rules', () => {
    const compiled = compileTriggers(
      [
        rule('('),
        rule(' '),
        rule('x', { enabled: false }),
        rule('prod only', { hosts: 'prod' }),
        rule('ok'),
      ],
      { label: 'web-staging', tags: ['staging'] },
    );
    expect(compiled.map((c) => c.index)).toEqual([4]);
    expect(
      compileTriggers([rule('a', { hosts: 'PROD' })], { label: 'db', tags: ['prod'] }).length,
    ).toBe(1);
    // Local shells have no host: scoped rules do not apply.
    expect(compileTriggers([rule('a', { hosts: 'prod' })], null).length).toBe(0);
  });

  it('fires on a matching line once per cooldown', () => {
    const t = compileTriggers([rule('error|fatal'), rule('Done', { caseSensitive: true })], null);
    const fired = new Map<number, number>();
    expect(matchLine(t, '  FATAL: disk full ', 0, fired)).toEqual([
      { trigger: t[0], line: 'FATAL: disk full' },
    ]);
    expect(matchLine(t, 'error again', 1000, fired)).toEqual([]);
    expect(matchLine(t, 'error again', COOLDOWN_MS + 1, fired).length).toBe(1);
    expect(matchLine(t, 'done', 0, fired)).toEqual([]);
    expect(matchLine(t, 'Done', 0, fired).length).toBe(1);
    expect(matchLine(t, '   ', 0, fired)).toEqual([]);
  });
});
