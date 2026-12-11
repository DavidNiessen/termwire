// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * A panel that sits in the terminal right under the line being typed, so suggestions read as
 * part of the session instead of a dialog. When there is no room under the line (the prompt on
 * the last rows), the terminal moves up to make room, and back down when the panel goes. Focus
 * stays in the terminal: the owner handles the keys and the panel only shows them, as
 * clickable hints for the mouse.
 */
import type { Terminal } from '@xterm/xterm';
import {
  createContext,
  useContext,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';

import { Kbd } from '@/components/ui/controls';
import { cn } from '@/lib/cn';

/** Where the cursor's row is, relative to the terminal root element, in px. */
export interface PromptAnchor {
  /** Left edge and width of the text area (the terminal's cells). */
  left: number;
  width: number;
  rowTop: number;
  rowBottom: number;
  /**
   * Where the terminal's area ends (above the bars under it), from the root's top: whether the
   * panel fits below the row.
   */
  height: number;
  /**
   * The row is in view: not scrolled away with the blocks (block rendering), nor into the
   * scrollback (the terminal scrolled back).
   */
  shown: boolean;
}

/** The anchor for the cursor's row, or `null` before the terminal is laid out. */
export function promptAnchor(term: Terminal, root: HTMLElement | null): PromptAnchor | null {
  const screen = term.element?.querySelector<HTMLElement>('.xterm-screen');
  if (!screen || !root || term.rows === 0) return null;
  const sr = screen.getBoundingClientRect();
  const rr = root.getBoundingClientRect();
  const ch = sr.height / term.rows;
  const buf = term.buffer.active;
  // The cursor's row on screen: it may be scrolled out of view.
  const at = buf.baseY + buf.cursorY - buf.viewportY;
  const row = Math.max(0, Math.min(term.rows - 1, at));
  const rowTop = sr.top - rr.top + row * ch;
  // The panel stays within the terminal's area: not over the bars under it (context bar).
  const area = term.element?.closest<HTMLElement>('.vp-scroll')?.getBoundingClientRect();
  const top = area ? area.top - rr.top : 0;
  const height = area ? area.bottom - rr.top : rr.height;
  return {
    left: sr.left - rr.left,
    width: sr.width,
    rowTop,
    rowBottom: rowTop + ch,
    height,
    shown: at === row && rowTop >= top - 0.5 && rowTop + ch <= height + 0.5,
  };
}

/** Space kept between the panel and the edges of the terminal, in px. */
const MARGIN = 4;

/**
 * Makes room under the prompt: told how many px the panel is short of (negative when it has
 * more than it needs), the owner moves the terminal up by that much more (or less), never
 * below where it was. `null` with no panel open, to put it back.
 */
export const InlineRoom = createContext<((short: number | null) => void) | null>(null);

/** Drawn as terminal text instead of a card: in the terminal's font and colours, on its rows. */
export interface TerminalLook {
  fontFamily: string;
  fontSize: number;
  background: string;
}

export function InlinePanel({
  anchor,
  tone = 'accent',
  label,
  testId,
  look,
  children,
}: {
  anchor: PromptAnchor;
  tone?: 'accent' | 'warning' | 'danger';
  label: string;
  testId?: string;
  /** Terminal text right on the rows next to the prompt, instead of a card. */
  look?: TerminalLook;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [panelHeight, setPanelHeight] = useState(0);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => setPanelHeight(el.offsetHeight);
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  // Terminal text sits on the rows themselves; a card keeps a little distance.
  const gap = look ? 0 : MARGIN;
  const room = useContext(InlineRoom);
  // How much the panel is short of under the prompt: the terminal moves up by that much. Not
  // so far that the prompt leaves the top.
  const short = Math.min(
    anchor.rowBottom + gap + panelHeight - (anchor.height - MARGIN),
    anchor.rowTop - MARGIN,
  );
  useLayoutEffect(() => {
    if (!room) return;
    // The prompt scrolled out of view (back through the blocks, or into the scrollback): the
    // panel goes with it, and there is nothing to make room for. Moving the terminal up by
    // how far the prompt is away would only move the blocks out of view as well.
    if (!anchor.shown) room(null);
    else if (panelHeight && Math.abs(short) >= 1) room(short);
  }, [room, short, panelHeight, anchor.shown]);
  useLayoutEffect(() => () => room?.(null), [room]);
  const top = Math.min(
    anchor.rowBottom + gap,
    Math.max(MARGIN, anchor.height - panelHeight - MARGIN),
  );
  return (
    <div
      ref={ref}
      role="status"
      aria-live="polite"
      aria-label={label}
      data-testid={testId}
      data-placement="below"
      className={cn(
        // Only its buttons take clicks: a click anywhere else reaches the terminal below, so
        // the focus (and with it the keys) stays in the terminal.
        'pointer-events-none [&_button]:pointer-events-auto',
        'absolute z-20 overflow-hidden',
        look
          ? 'whitespace-pre-wrap'
          : 'glass-pop animate-fade-in rounded-[10px] border border-l-2 text-[13px]',
        !look && tone === 'accent' && 'border-l-accent',
        !look && tone === 'warning' && 'border-l-warning',
        !look && tone === 'danger' && 'border-l-danger',
      )}
      style={{
        left: anchor.left,
        top,
        width: look ? anchor.width : Math.min(anchor.width, 760),
        visibility: panelHeight && anchor.shown ? 'visible' : 'hidden',
        ...(look
          ? {
              fontFamily: look.fontFamily,
              fontSize: look.fontSize,
              lineHeight: `${anchor.rowBottom - anchor.rowTop}px`,
              // Opaque, like the rows it is drawn on, so nothing shows through.
              background: look.background,
            }
          : {}),
      }}
    >
      {children}
    </div>
  );
}

/** A key the owner handles, shown as a button so the mouse can press it too. */
export function KeyHint({
  keys,
  label,
  onClick,
  primary = false,
  danger = false,
  testId,
}: {
  keys: string;
  label: string;
  onClick: () => void;
  primary?: boolean;
  /** The key does something that cannot be undone (running a risky command). */
  danger?: boolean;
  testId?: string;
}) {
  return (
    <button
      type="button"
      data-testid={testId}
      // Keeps the terminal focused, so the keys keep working after a click.
      onMouseDown={(e) => e.preventDefault()}
      onClick={onClick}
      className={cn(
        'inline-flex h-7 items-center gap-1.5 rounded-md px-2 text-[12px] font-medium transition-colors',
        danger
          ? 'text-danger hover:bg-danger-soft'
          : primary
            ? 'text-accent-text hover:bg-accent-soft'
            : 'text-muted hover:bg-surface-3 hover:text-text',
      )}
    >
      {label}
      <Kbd>{keys}</Kbd>
    </button>
  );
}
