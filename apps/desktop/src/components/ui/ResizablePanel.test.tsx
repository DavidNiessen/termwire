// SPDX-License-Identifier: GPL-3.0-or-later
import { fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { clampWidth, PANEL_LIMITS, usePanelWidths } from '@/stores/panelWidths';

import { ResizablePanel, widthForKey } from './ResizablePanel';

const limits = { min: 200, max: 500, initial: 300 };

describe('widthForKey', () => {
  it('makes a column on the right wider with the left arrow', () => {
    expect(widthForKey('ArrowLeft', false, 300, limits, 'left')).toBe(316);
    expect(widthForKey('ArrowRight', false, 300, limits, 'left')).toBe(284);
  });

  it('makes a column on the left wider with the right arrow, more with Shift', () => {
    expect(widthForKey('ArrowRight', false, 300, limits, 'right')).toBe(316);
    expect(widthForKey('ArrowRight', true, 300, limits, 'right')).toBe(364);
    expect(widthForKey('ArrowLeft', true, 300, limits, 'right')).toBe(236);
  });

  it('stays within the limits', () => {
    expect(widthForKey('ArrowRight', true, 480, limits, 'right')).toBe(500);
    expect(widthForKey('ArrowLeft', true, 210, limits, 'right')).toBe(200);
  });

  it('takes Home and End to the ends and Enter back to the start', () => {
    expect(widthForKey('Home', false, 300, limits, 'left')).toBe(200);
    expect(widthForKey('End', false, 300, limits, 'left')).toBe(500);
    expect(widthForKey('Enter', false, 420, limits, 'left')).toBe(300);
  });

  it('ignores other keys', () => {
    expect(widthForKey('ArrowUp', false, 300, limits, 'left')).toBeNull();
    expect(widthForKey('a', false, 300, limits, 'left')).toBeNull();
  });
});

describe('clampWidth', () => {
  it('rounds to whole pixels within the limits', () => {
    expect(clampWidth(250.6, limits)).toBe(251);
    expect(clampWidth(10, limits)).toBe(200);
    expect(clampWidth(9000, limits)).toBe(500);
    expect(clampWidth(Number.NaN, limits)).toBe(200);
  });
});

describe('the stored panel widths', () => {
  it('keep a width within its limits', () => {
    usePanelWidths.getState().setWidth('inspector', 10_000);
    expect(usePanelWidths.getState().widths.inspector).toBe(PANEL_LIMITS.inspector.max);
  });

  it('bring widths read back within the limits and drop what is not a width', async () => {
    localStorage.setItem(
      'termwire-panels',
      JSON.stringify({
        state: { widths: { inspector: 9999, sidePanel: 'wide', settingsNav: 250, other: 3 } },
        version: 1,
      }),
    );
    await usePanelWidths.persist.rehydrate();
    expect(usePanelWidths.getState().widths).toEqual({
      inspector: PANEL_LIMITS.inspector.max,
      settingsNav: 250,
    });
  });
});

describe('ResizablePanel', () => {
  // jsdom lays nothing out: a box is as wide as its style says.
  beforeEach(() => {
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
      this: HTMLElement,
    ) {
      const width = parseFloat(this.style.width) || 0;
      return { x: 0, y: 0, top: 0, left: 0, bottom: 0, right: width, width, height: 0 } as DOMRect;
    });
  });
  afterEach(() => vi.restoreAllMocks());

  function Column({ onWidth }: { onWidth?: (w: number) => void }) {
    const [width, setWidth] = useState(300);
    return (
      <ResizablePanel
        as="aside"
        side="left"
        width={width}
        limits={limits}
        onWidth={(w) => {
          onWidth?.(w);
          setWidth(w);
        }}
        label="Resize the details"
        aria-label="Details"
      >
        content
      </ResizablePanel>
    );
  }

  it('is a separator with its width as its value, for the column it resizes', () => {
    render(<Column />);
    const edge = screen.getByRole('separator', { name: 'Resize the details' });
    const panel = screen.getByRole('complementary', { name: 'Details' });
    expect(edge).toHaveAttribute('aria-orientation', 'vertical');
    expect(edge).toHaveAttribute('aria-valuemin', '200');
    expect(edge).toHaveAttribute('aria-valuemax', '500');
    expect(edge).toHaveAttribute('aria-valuenow', '300');
    expect(edge).toHaveAttribute('aria-controls', panel.id);
    expect(panel.style.width).toBe('300px');
    expect(panel.style.minWidth).toBe('200px');
  });

  it('is resized from the keyboard and reset by a double-click', () => {
    const onWidth = vi.fn();
    render(<Column onWidth={onWidth} />);
    const edge = screen.getByRole('separator');
    fireEvent.keyDown(edge, { key: 'ArrowLeft' });
    expect(onWidth).toHaveBeenLastCalledWith(316);
    expect(edge).toHaveAttribute('aria-valuenow', '316');
    fireEvent.keyDown(edge, { key: 'End' });
    expect(onWidth).toHaveBeenLastCalledWith(500);
    fireEvent.doubleClick(edge);
    expect(onWidth).toHaveBeenLastCalledWith(300);
    expect(screen.getByRole('complementary').style.width).toBe('300px');
  });

  it('keeps nothing for a key that does not change the width', () => {
    const onWidth = vi.fn();
    render(<Column onWidth={onWidth} />);
    const edge = screen.getByRole('separator');
    fireEvent.keyDown(edge, { key: 'Enter' });
    fireEvent.keyDown(edge, { key: 'Tab' });
    expect(onWidth).not.toHaveBeenCalled();
  });

  it('follows a drag on the DOM and keeps the width once, on release', () => {
    const onWidth = vi.fn();
    render(<Column onWidth={onWidth} />);
    const edge = screen.getByRole('separator');
    const panel = screen.getByRole('complementary');
    edge.setPointerCapture = () => undefined;
    fireEvent.pointerDown(edge, { button: 0, clientX: 600, pointerId: 1 });
    expect(document.documentElement.dataset.layoutDrag).toBe('x');
    // On the left edge: dragging left makes it wider.
    fireEvent.pointerMove(window, { clientX: 560 });
    expect(panel.style.width).toBe('340px');
    fireEvent.pointerMove(window, { clientX: 500 });
    expect(panel.style.width).toBe('400px');
    expect(onWidth).not.toHaveBeenCalled();
    fireEvent.pointerUp(window);
    expect(onWidth).toHaveBeenCalledTimes(1);
    expect(onWidth).toHaveBeenCalledWith(400);
    expect(document.documentElement.dataset.layoutDrag).toBeUndefined();
  });
});
