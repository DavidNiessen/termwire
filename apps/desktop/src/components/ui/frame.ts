// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * The window's frame: the title bar and the gaps between the panes are the window's own colour
 * (`--bg`), and every pane (the sidebar, a page, a terminal, the side panels) is a rounded card
 * of the panel colour on it.
 */

/** The gap between the panes of the frame. */
export const FRAME_GAP = 'gap-[var(--frame-gap)]';

/** A pane of the frame: a rounded card of the panel colour (frosted on glass themes). */
export const PANE = 'bg-surface-1 glass rounded-pane overflow-hidden';
