// SPDX-License-Identifier: GPL-3.0-or-later
import { fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { Segmented } from './controls';

function Theme() {
  const [value, setValue] = useState<'system' | 'dark' | 'light'>('dark');
  return (
    <Segmented
      ariaLabel="Theme"
      value={value}
      onChange={setValue}
      options={[
        { value: 'system', label: 'System' },
        { value: 'dark', label: 'Dark' },
        { value: 'light', label: 'Light' },
      ]}
    />
  );
}

// jsdom has none; the group follows its size to fade the ends it can scroll to.
beforeEach(() => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe = vi.fn();
      disconnect = vi.fn();
    },
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('Segmented', () => {
  it('is one tab stop, the chosen option', () => {
    render(<Theme />);
    expect(screen.getByRole('radio', { name: 'Dark' })).toHaveAttribute('tabindex', '0');
    expect(screen.getByRole('radio', { name: 'System' })).toHaveAttribute('tabindex', '-1');
    expect(screen.getByRole('radio', { name: 'Light' })).toHaveAttribute('tabindex', '-1');
  });

  it('moves to another option with the arrow keys, Home and End, and chooses it', () => {
    render(<Theme />);
    const radio = (name: string) => screen.getByRole('radio', { name });
    radio('Dark').focus();
    fireEvent.keyDown(radio('Dark'), { key: 'ArrowRight' });
    expect(radio('Light')).toBeChecked();
    expect(radio('Light')).toHaveFocus();
    // Round from the last to the first.
    fireEvent.keyDown(radio('Light'), { key: 'ArrowDown' });
    expect(radio('System')).toBeChecked();
    fireEvent.keyDown(radio('System'), { key: 'ArrowLeft' });
    expect(radio('Light')).toBeChecked();
    fireEvent.keyDown(radio('Light'), { key: 'Home' });
    expect(radio('System')).toBeChecked();
    expect(radio('System')).toHaveFocus();
    fireEvent.keyDown(radio('System'), { key: 'End' });
    expect(radio('Light')).toBeChecked();
    expect(radio('Light')).toHaveAttribute('tabindex', '0');
  });
});
