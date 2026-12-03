// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Whether animated backgrounds should hold still right now: while the window is hidden, while
 * a divider is dragged (each frame would frost every glass pane again) and, if asked, while
 * the window is not focused.
 */
export function heldStill(pauseUnfocused: boolean): boolean {
  return (
    document.hidden ||
    document.documentElement.hasAttribute('data-layout-drag') ||
    (pauseUnfocused && !document.hasFocus())
  );
}
