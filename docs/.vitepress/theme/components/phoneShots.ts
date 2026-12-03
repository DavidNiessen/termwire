// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * The phone screenshots in `public/screens` (786×1518: an iPhone 15's app area, no system UI) and the colours of their
 * first and last pixel rows, which the phone mockup extends into its status bar and home strip.
 */
export const PHONE_SHOTS = {
  'phone-hosts': {
    top: 'linear-gradient(90deg, rgb(20 17 36), rgb(13 11 21), rgb(12 13 22))',
    bottom: 'linear-gradient(90deg, rgb(12 11 16), rgb(8 7 12) 50%, rgb(22 31 48))',
  },
  'phone-editor': {
    top: 'linear-gradient(90deg, rgb(18 17 38), rgb(14 12 22), rgb(11 12 19))',
    bottom: 'linear-gradient(90deg, rgb(10 10 15), rgb(10 10 15) 50%, rgb(17 22 36))',
  },
  'phone-terminal': {
    top: 'linear-gradient(90deg, rgb(18 17 38), rgb(14 12 22), rgb(11 12 19))',
    bottom: 'linear-gradient(90deg, rgb(12 11 16), rgb(29 28 33) 12%, rgb(31 32 39))',
  },
} as const;

export type PhoneShot = keyof typeof PHONE_SHOTS;
