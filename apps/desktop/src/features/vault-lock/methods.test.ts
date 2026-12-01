// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, it } from 'vitest';

import type { MethodsInfo } from '@/lib/ipc';

import { availableMethods, deviceUnavailableKey, quickUnlockWaiting } from './methods';

const none: MethodsInfo = {
  canRemovePassword: false,
  password: false,
  twoFactor: false,
  device: false,
  deviceReady: false,
  pin: false,
  sessionPin: false,
  pinReady: false,
  pinAttemptsLeft: 0,
  sessionBound: true,
  passkeys: [],
  autoUnlock: false,
  autoUnlockReady: false,
  recoveryCodes: 0,
};

describe('availableMethods', () => {
  it('orders the most convenient method first', () => {
    expect(
      availableMethods({
        ...none,
        password: true,
        device: true,
        deviceReady: true,
        pin: true,
        pinReady: true,
        pinAttemptsLeft: 5,
        passkeys: [{ id: '1', label: 'Key', createdAt: 0, twoFactor: false }],
      }),
    ).toEqual(['device', 'pin', 'passkey', 'password']);
  });

  it('holds back PIN and device unlock until another unlock since Termwire started', () => {
    const waiting = {
      ...none,
      password: true,
      device: true,
      pin: true,
      sessionPin: true,
    };
    expect(availableMethods(waiting)).toEqual(['password']);
    expect(quickUnlockWaiting(waiting)).toBe(true);
    const ready = { ...waiting, deviceReady: true, pinReady: true, pinAttemptsLeft: 5 };
    expect(availableMethods(ready)).toEqual(['device', 'pin', 'password']);
    expect(quickUnlockWaiting(ready)).toBe(false);
    expect(quickUnlockWaiting({ ...none, password: true })).toBe(false);
  });

  it('offers recovery codes last, while any are left', () => {
    expect(availableMethods({ ...none, password: true, recoveryCodes: 3 })).toEqual([
      'password',
      'recoveryCode',
    ]);
    expect(availableMethods({ ...none, password: true, recoveryCodes: 0 })).toEqual(['password']);
  });

  it('offers auto-unlock only after an automatic lock, and hides a used-up PIN', () => {
    expect(availableMethods({ ...none, autoUnlock: true, password: true })).toEqual(['password']);
    expect(
      availableMethods({ ...none, autoUnlock: true, autoUnlockReady: true, password: true }),
    ).toEqual(['autoUnlock', 'password']);
    expect(
      availableMethods({ ...none, pin: true, pinReady: true, pinAttemptsLeft: 0, password: true }),
    ).toEqual(['password']);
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
