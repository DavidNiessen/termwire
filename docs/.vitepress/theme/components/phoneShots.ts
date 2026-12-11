// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * The phone screenshots in `public/screens` (786×1518: an iPhone 15's app area, no system UI) and
 * the colours of their first and last pixel rows, which the phone mockup extends into its status
 * bar and home strip. `apps/desktop/scripts/capture-screens.mjs` measures them with the shots.
 */
import SHOTS from './phone/shots.json';

export interface PhoneStrips {
  /** A CSS background for the status bar: the screenshot's first row. */
  top: string;
  /** A CSS background for the home strip: the screenshot's last row. */
  bottom: string;
}

export const PHONE_SHOTS = SHOTS satisfies Record<string, PhoneStrips>;

export type PhoneShot = keyof typeof PHONE_SHOTS;
