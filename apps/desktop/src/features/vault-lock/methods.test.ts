// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, it } from 'vitest';

import type { MethodsInfo } from '@/lib/ipc';

import { availableMethods, deviceUnavailableKey } from './methods';

const none: MethodsInfo = {
  password: false,
  twoFactor: false,
  device: false,
  pin: false,
  pinAttemptsLeft: 0,
  passkeys: [],
  autoUnlock: false,
  recoveryCodes: 0,
};

describe('availableMethods', () => {
  it('orders the most convenient method first', () => {
    expect(
      availableMethods({
        ...none,
        password: true,
        device: true,
        pin: true,
        pinAttemptsLeft: 5,
        passkeys: [{ id: '1', label: 'Key', createdAt: 0, twoFactor: false }],
      }),
    ).toEqual(['device', 'pin', 'passkey', 'password']);
  });

  it('offers recovery codes last, while any are left', () => {
    expect(availableMethods({ ...none, password: true, recoveryCodes: 3 })).toEqual([
      'password',
      'recoveryCode',
    ]);
    expect(availableMethods({ ...none, password: true, recoveryCodes: 0 })).toEqual(['password']);
  });

  it('never offers auto-unlock and hides a used-up PIN', () => {
    expect(availableMethods({ ...none, autoUnlock: true, password: true })).toEqual(['password']);
    expect(availableMethods({ ...none, pin: true, pinAttemptsLeft: 0, password: true })).toEqual([
      'password',
    ]);
  });

  it('keeps two-factor keys out of passkey-only unlock', () => {
    expect(
      availableMethods({
        ...none,
        twoFactor: true,
        passkeys: [{ id: '1', label: 'Key', createdAt: 0, twoFactor: true }],
      }),
    ).toEqual(['twoFactor']);
  });
});

describe('deviceUnavailableKey', () => {
  it('explains that an unsigned build cannot use the device', () => {
    expect(deviceUnavailableKey('unsignedBuild')).toBe('unlock.deviceUnsignedBuild');
  });

  it('falls back to "not set up"', () => {
    expect(deviceUnavailableKey('notSetUp')).toBe('unlock.deviceUnavailable');
    expect(deviceUnavailableKey(null)).toBe('unlock.deviceUnavailable');
  });
});
