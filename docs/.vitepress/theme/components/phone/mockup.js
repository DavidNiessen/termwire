// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * A phone drawn in CSS (mockup.css) around a phone screenshot: bezel, side buttons, a status bar
 * with the camera island, and the home indicator. The screenshots have no system UI of their
 * own, so the status bar and the bottom strip take the colours of the app's first and last
 * rows (`top`, `bottom`: see shots.json). Everything scales with the element's width.
 *
 * Plain JavaScript and plain HTML, so the website's PhoneMockup and the script that composes
 * the README's phone picture (apps/desktop/scripts/capture-screens.mjs) draw the same phone.
 */

/** The size of the phone screenshots (an iPhone 15's app area, no system UI). */
export const PHONE_SHOT_SIZE = { width: 786, height: 1518 };

const SIGNAL = `<svg viewBox="0 0 18 12" class="signal"><rect x="0" y="8" width="3" height="4" rx="1"/><rect x="5" y="5.5" width="3" height="6.5" rx="1"/><rect x="10" y="3" width="3" height="9" rx="1"/><rect x="15" y="0" width="3" height="12" rx="1"/></svg>`;
const BATTERY = `<svg viewBox="0 0 26 12" class="battery"><rect x="0.5" y="0.5" width="22" height="11" rx="3" fill="none" stroke="currentColor"/><rect x="2.5" y="2.5" width="16" height="7" rx="1.5"/><rect x="24" y="4" width="1.6" height="4" rx="0.8"/></svg>`;

const escape = (s) =>
  String(s).replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c],
  );

/**
 * The inside of a `.tw-phone` element (which sets `--top` and `--bottom`) for screenshot `src`.
 *
 * @param {{ src: string; alt?: string; lazy?: boolean }} shot
 * @returns {string}
 */
export function phoneMarkup({ src, alt = '', lazy = true }) {
  const { width, height } = PHONE_SHOT_SIZE;
  return `<div class="tw-phone-body"><span class="tw-phone-side tw-phone-power" aria-hidden="true"></span><span class="tw-phone-side tw-phone-vol-up" aria-hidden="true"></span><span class="tw-phone-side tw-phone-vol-down" aria-hidden="true"></span><div class="tw-phone-screen"><div class="tw-phone-status" aria-hidden="true"><span class="tw-phone-time">9:41</span><span class="tw-phone-island"></span><span class="tw-phone-icons">${SIGNAL}${BATTERY}</span></div><img src="${escape(src)}" alt="${escape(alt)}" width="${width}" height="${height}"${lazy ? ' loading="lazy"' : ''} /><div class="tw-phone-home" aria-hidden="true"><span class="tw-phone-indicator"></span></div></div></div>`;
}
