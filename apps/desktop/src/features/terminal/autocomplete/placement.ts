// SPDX-License-Identifier: GPL-3.0-or-later
/** Where the suggestion list opens: under the cursor line, or above it when there is no room. */

/** Popup row height in px (`h-[30px]` in the popup). */
export const ROW_PX = 30;
/** The list's padding (`py-1`). */
const PADDING_PX = 8;
/** The hint line at the bottom. */
const HINT_PX = 24;
/** The details of the selected item (its text and up to two lines of description). */
const DETAILS_PX = 52;
/** Widest the popup gets (`28rem`). */
export const POPUP_WIDTH_PX = 448;
/** Space kept between the popup and the pane's edges. */
const EDGE_PX = 4;
/** Below this, the popup is not made any smaller (it then scrolls with the pane). */
const MIN_HEIGHT_PX = ROW_PX + PADDING_PX + HINT_PX;

/** The popup's height for `rows` rows, with or without the details of the selected one. */
export function popupHeight(rows: number, details: boolean): number {
  return rows * ROW_PX + PADDING_PX + HINT_PX + (details ? DETAILS_PX : 0);
}

export interface PlacementInput {
  /** The cursor cell, relative to the pane (the element the popup is positioned in), in px. */
  cursor: { left: number; top: number; bottom: number };
  /** The pane's size: the popup stays inside it. */
  pane: { width: number; height: number };
  /** The popup's height with everything shown. */
  height: number;
  /** Its widest (the suggestion list's by default). */
  width?: number;
}

export interface Placement {
  left: number;
  /** Below: the popup's top edge. Above: its bottom edge (the cursor line's top). */
  top: number;
  above: boolean;
  /** The room on the chosen side: the list scrolls when the popup needs more. */
  maxHeight: number;
}

/**
 * Below the cursor line when the popup fits there or there is at least as much room as
 * above, above only when it does not fit below and there is more room above (as VS Code and
 * Warp do). So a prompt near the top of an empty pane opens it below, and a prompt at the
 * bottom of the pane (a full screen, or the block view's input pinned there) above.
 */
export function placePopup({
  cursor,
  pane,
  height,
  width: widest = POPUP_WIDTH_PX,
}: PlacementInput): Placement {
  const below = Math.max(0, pane.height - cursor.bottom - EDGE_PX);
  const aboveRoom = Math.max(0, cursor.top - EDGE_PX);
  const above = below < height && aboveRoom > below;
  const room = above ? aboveRoom : below;
  const width = Math.min(widest, Math.max(0, pane.width - 16));
  const left = Math.max(0, Math.min(cursor.left, pane.width - width - EDGE_PX));
  return {
    left,
    top: above ? cursor.top : cursor.bottom,
    above,
    maxHeight: Math.max(MIN_HEIGHT_PX, room),
  };
}
