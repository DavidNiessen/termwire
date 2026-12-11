// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * A side column whose width the user sets by dragging its inner edge, or from the keyboard: the
 * edge is a focusable separator (the WAI-ARIA "window splitter" pattern) that the arrow keys
 * move (16 px, with Shift 64), Home and End take to the narrowest and widest, and Enter or a
 * double-click take back to the width it started at.
 *
 * The column gives way where its row has no room for it (it shrinks, down to its least width,
 * before the content beside it, which keeps a least width of its own): what is stored is always
 * the width it is shown at. While it is dragged only its own width changes, on the DOM; the
 * width is handed to `onWidth` once, on release, and the work a size change sets off waits for
 * then too (see lib/layoutDrag).
 *
 * A column drawn as one of the window's rounded panes (`pane`) clips its content to its corners,
 * so the edge cannot sit inside it: the pane is an inner box, and the edge spans the gap of the
 * window's colour between it and its neighbour.
 */
import {
  forwardRef,
  useCallback,
  useId,
  useRef,
  type CSSProperties,
  type HTMLAttributes,
  type KeyboardEvent,
  type PointerEvent,
} from 'react';
import { useTranslation } from 'react-i18next';

import { cn } from '@/lib/cn';
import { beginLayoutDrag } from '@/lib/layoutDrag';
import { clampWidth, type PanelLimits } from '@/stores/panelWidths';

/** How far one arrow key press moves the edge, and with Shift. */
export const RESIZE_STEP = 16;
export const RESIZE_STEP_LARGE = 64;

/**
 * The width a key press on the edge asks for (`null`: the key does nothing). `side` is the
 * edge's side of the column: on its left edge (a column on the right of its row), the left arrow
 * makes it wider.
 */
export function widthForKey(
  key: string,
  shift: boolean,
  width: number,
  limits: PanelLimits,
  side: 'left' | 'right',
): number | null {
  const step = shift ? RESIZE_STEP_LARGE : RESIZE_STEP;
  const wider = side === 'left' ? 'ArrowLeft' : 'ArrowRight';
  const narrower = side === 'left' ? 'ArrowRight' : 'ArrowLeft';
  switch (key) {
    case wider:
      return clampWidth(width + step, limits);
    case narrower:
      return clampWidth(width - step, limits);
    case 'Home':
      return limits.min;
    case 'End':
      return limits.max;
    case 'Enter':
      return limits.initial;
    default:
      return null;
  }
}

export interface ResizablePanelProps extends HTMLAttributes<HTMLElement> {
  as?: 'div' | 'aside';
  /** The edge the user drags: `left` for a column on the right of its row. */
  side: 'left' | 'right';
  width: number;
  limits: PanelLimits;
  onWidth: (width: number) => void;
  /** The edge's accessible name ("Resize the host details"). */
  label: string;
  /**
   * The classes of the pane the content is drawn in (`PANE` from components/ui/frame): the
   * column is then a rounded pane beside a gap, and its edge lies in that gap.
   */
  pane?: string;
}

export const ResizablePanel = forwardRef<HTMLElement, ResizablePanelProps>(function ResizablePanel(
  {
    as: Tag = 'div',
    side,
    width,
    limits,
    onWidth,
    label,
    pane,
    className,
    style,
    children,
    id,
    ...rest
  },
  ref,
) {
  const { t } = useTranslation();
  const ownId = useId();
  const panelId = id ?? ownId;
  const panelRef = useRef<HTMLElement | null>(null);
  const edgeRef = useRef<HTMLDivElement>(null);
  const setRef = useCallback(
    (node: HTMLElement | null) => {
      panelRef.current = node;
      if (typeof ref === 'function') ref(node);
      else if (ref) ref.current = node;
    },
    [ref],
  );
  const shown = clampWidth(width, limits);

  /** Asks for `w` on the DOM; the width the column is then shown at. */
  const show = (w: number): number => {
    const panel = panelRef.current;
    if (!panel) return w;
    panel.style.width = `${String(w)}px`;
    const actual = clampWidth(panel.getBoundingClientRect().width, limits);
    edgeRef.current?.setAttribute('aria-valuenow', String(actual));
    return actual;
  };
  /** Keeps `w`, or what of it there is room for. */
  const commit = (w: number) => {
    const actual = show(w);
    if (actual !== shown) onWidth(actual);
    else show(shown);
  };

  const onPointerDown = (ev: PointerEvent<HTMLDivElement>) => {
    const panel = panelRef.current;
    if (ev.button !== 0 || !panel) return;
    ev.preventDefault();
    const edge = ev.currentTarget;
    edge.setPointerCapture(ev.pointerId);
    edge.dataset.active = 'true';
    const startX = ev.clientX;
    const startWidth = panel.getBoundingClientRect().width;
    const sign = side === 'left' ? -1 : 1;
    let next = shown;
    const move = (m: globalThis.PointerEvent) => {
      next = show(clampWidth(startWidth + sign * (m.clientX - startX), limits));
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
      delete edge.dataset.active;
      // (Nothing to keep if the column closed under the pointer.)
      if (panel.isConnected) commit(next);
      endDrag();
    };
    // What sits beside the column fits its new size (terminals, editors) once, on release.
    const endDrag = beginLayoutDrag('x');
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
  };

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const next = widthForKey(e.key, e.shiftKey, shown, limits, side);
    if (next === null) return;
    e.preventDefault();
    e.stopPropagation();
    commit(next);
  };

  const panelStyle: CSSProperties = { ...style, width: shown, minWidth: limits.min };
  // A focusable separator with a value is the WAI-ARIA "window splitter" pattern, which the
  // jsx-a11y rules do not know as interactive.
  /* eslint-disable jsx-a11y/no-noninteractive-element-interactions, jsx-a11y/no-noninteractive-tabindex */
  return (
    <Tag
      ref={setRef}
      id={panelId}
      className={cn('relative shrink', className)}
      style={panelStyle}
      {...rest}
    >
      {pane === undefined ? children : <div className={cn('size-full', pane)}>{children}</div>}
      <div
        ref={edgeRef}
        role="separator"
        tabIndex={0}
        aria-orientation="vertical"
        aria-label={label}
        aria-controls={panelId}
        aria-valuemin={limits.min}
        aria-valuemax={limits.max}
        aria-valuenow={shown}
        title={t('panels.resizeHint')}
        data-resize-edge={side}
        onPointerDown={onPointerDown}
        onDoubleClick={() => commit(limits.initial)}
        onKeyDown={onKeyDown}
        className={cn(
          'group absolute inset-y-0 z-10 w-2 cursor-col-resize touch-none outline-none',
          pane === undefined
            ? side === 'left'
              ? '-left-1'
              : '-right-1'
            : // Centred in the gap beside the pane.
              side === 'left'
              ? '-left-[calc(var(--frame-gap)/2+4px)]'
              : '-right-[calc(var(--frame-gap)/2+4px)]',
        )}
      >
        {/* The line turns accent while hovered (after a moment), focused or dragged. */}
        <div className="bg-accent pointer-events-none absolute inset-y-0 left-1/2 w-0.5 -translate-x-1/2 opacity-0 transition-opacity duration-100 group-hover:opacity-100 group-hover:delay-150 group-focus-visible:opacity-100 group-data-[active]:opacity-100 group-data-[active]:delay-0" />
      </div>
    </Tag>
  );
  /* eslint-enable jsx-a11y/no-noninteractive-element-interactions, jsx-a11y/no-noninteractive-tabindex */
});
