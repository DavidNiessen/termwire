// SPDX-License-Identifier: GPL-3.0-or-later
import { fireEvent, render, screen } from '@testing-library/react';
import { useEffect, useState } from 'react';
import { describe, expect, it, vi } from 'vitest';

import { SearchInput } from './input';

/** A search in something Escape closes, as a dialog's layer does (it listens on the document). */
function Search({ onClose }: { onClose: () => void }) {
  const [query, setQuery] = useState('');
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);
  return <SearchInput aria-label="Search" value={query} onValueChange={setQuery} />;
}

describe('SearchInput', () => {
  it('is a search field with a clear button once something is typed', () => {
    render(<Search onClose={() => undefined} />);
    const field = screen.getByRole('searchbox', { name: 'Search' });
    expect(screen.queryByRole('button', { name: 'common.clearSearch' })).toBeNull();
    fireEvent.change(field, { target: { value: 'deploy' } });
    const clear = screen.getByRole('button', { name: 'common.clearSearch' });
    fireEvent.click(clear);
    expect(field).toHaveValue('');
    expect(field).toHaveFocus();
    expect(screen.queryByRole('button', { name: 'common.clearSearch' })).toBeNull();
  });

  it('clears the text at Escape first, and only then lets Escape close what it is in', () => {
    const onClose = vi.fn();
    render(<Search onClose={onClose} />);
    const field = screen.getByRole('searchbox', { name: 'Search' });
    fireEvent.change(field, { target: { value: 'deploy' } });
    fireEvent.keyDown(field, { key: 'Escape' });
    expect(field).toHaveValue('');
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.keyDown(field, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
