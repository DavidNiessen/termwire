// SPDX-License-Identifier: GPL-3.0-or-later
import type { TFunction } from 'i18next';
import { describe, expect, it } from 'vitest';

import { joinErrorMessage, joinStatus, pairingPercent } from './pairing';

const t = ((key: string, opts?: Record<string, unknown>) =>
  opts ? `${key} ${JSON.stringify(opts)}` : key) as unknown as TFunction;

describe('pairing helpers', () => {
  it('computes bounded percentages', () => {
    expect(pairingPercent(0, 0)).toBe(0);
    expect(pairingPercent(5, 0)).toBe(100);
    expect(pairingPercent(1, 3)).toBe(33);
    expect(pairingPercent(9, 3)).toBe(100);
  });

  it('describes the joining phases', () => {
    expect(joinStatus(null, t)).toBe('lock.pairConnecting');
    expect(joinStatus({ type: 'connected', address: '192.168.1.2:5000' }, t)).toContain(
      '192.168.1.2:5000',
    );
    expect(joinStatus({ type: 'progress', done: 1, total: 2 }, t)).toContain('"percent":50');
    expect(joinStatus({ type: 'saving' }, t)).toBe('lock.pairSaving');
  });

  it('maps error codes to explanations', () => {
    expect(joinErrorMessage({ code: 'network', message: 'x' }, t)).toBe('lock.pairUnreachable');
    expect(
      joinErrorMessage({ code: 'network', message: 'x' }, t, {
        type: 'progress',
        done: 1,
        total: 2,
      }),
    ).toBe('lock.pairLost');
    expect(joinErrorMessage({ code: 'authentication', message: 'x' }, t)).toBe(
      'lock.pairWrongCode',
    );
    expect(joinErrorMessage({ code: 'timeout', message: 'x' }, t)).toBe('lock.pairExpired');
    expect(joinErrorMessage({ code: 'invalid', message: 'bad text' }, t)).toBe('bad text');
    expect(joinErrorMessage(new Error('boom'), t)).toBe('boom');
  });
});
