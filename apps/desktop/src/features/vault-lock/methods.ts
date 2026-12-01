// SPDX-License-Identifier: GPL-3.0-or-later
/** Which unlock methods the lock screen offers, and in which order. */
import type { DeviceKind, MethodsInfo } from '@/lib/ipc';

export type LockMethod = 'device' | 'pin' | 'passkey' | 'twoFactor' | 'password' | 'recoveryCode';

/**
 * The methods configured for this vault on this device that can be used now, the most
 * convenient first: device (Windows Hello / Touch ID), PIN, passkey, then the master password
 * (alone or with a security key), and recovery codes last. Auto-unlock is never offered here:
 * a vault the user locked stays locked. PIN and device unlock tied to the session wait for
 * another unlock first (see {@link quickUnlockWaiting}).
 */
export function availableMethods(m: MethodsInfo): LockMethod[] {
  const out: LockMethod[] = [];
  if (m.device && m.deviceReady) out.push('device');
  if (m.pin && m.pinReady && m.pinAttemptsLeft > 0) out.push('pin');
  if (m.passkeys.some((p) => !p.twoFactor)) out.push('passkey');
  if (m.twoFactor) out.push('twoFactor');
  if (m.password) out.push('password');
  if (m.recoveryCodes > 0) out.push('recoveryCode');
  return out;
}

/**
 * Whether a PIN or device unlock is set up but cannot be used yet: they are tied to
 * Termwire's session and the vault was not opened with another method since it started (or
 * too many wrong PINs were entered since).
 */
export function quickUnlockWaiting(m: MethodsInfo): boolean {
  return (m.device && !m.deviceReady) || (m.pin && !m.pinReady);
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
