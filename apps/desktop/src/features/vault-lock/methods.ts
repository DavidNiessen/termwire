// SPDX-License-Identifier: GPL-3.0-or-later
/** Which unlock methods the lock screen offers, and in which order. */
import type { DeviceKind, MethodsInfo } from '@/lib/ipc';

export type LockMethod = 'device' | 'pin' | 'passkey' | 'twoFactor' | 'password' | 'recoveryCode';

/**
 * The methods configured for this vault on this device, the most convenient first: device
 * (Windows Hello / Touch ID), PIN, passkey, then the master password (alone or with a
 * security key), and recovery codes last. Auto-unlock is never offered here: a vault the user
 * locked stays locked.
 */
export function availableMethods(m: MethodsInfo): LockMethod[] {
  const out: LockMethod[] = [];
  if (m.device) out.push('device');
  if (m.pin && m.pinAttemptsLeft > 0) out.push('pin');
  if (m.passkeys.some((p) => !p.twoFactor)) out.push('passkey');
  if (m.twoFactor) out.push('twoFactor');
  if (m.password) out.push('password');
  if (m.recoveryCodes > 0) out.push('recoveryCode');
  return out;
}

/** The i18n key naming the device method on this platform. */
export function deviceLabelKey(kind: DeviceKind): string {
  switch (kind) {
    case 'windowsHello':
      return 'unlock.windowsHello';
    case 'touchId':
      return 'unlock.touchId';
    case 'keyStore':
      return 'unlock.keyStore';
  }
}
