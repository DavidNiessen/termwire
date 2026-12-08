// SPDX-License-Identifier: GPL-3.0-or-later
import { act, fireEvent, render } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import { EntryIcon } from './fileIcons';

const icon = (container: HTMLElement) => container.querySelector('[data-file-icon]');

describe('EntryIcon', () => {
  afterEach(() => {
    delete document.documentElement.dataset.theme;
  });

  it('shows the file type icon as a decorative image', () => {
    const { container } = render(<EntryIcon name="main.ts" kind="file" className="size-3.5" />);
    const img = icon(container);
    expect(img?.tagName).toBe('IMG');
    expect(img).toHaveAttribute('data-file-icon', 'typescript');
    expect(img).toHaveAttribute('alt', '');
    expect(img?.getAttribute('src')).toMatch(/typescript\.svg/);
    expect(img).toHaveClass('size-3.5');
  });

  it('draws unknown files and plain folders in the theme colour', () => {
    const file = render(<EntryIcon name="notes" kind="file" />);
    expect(icon(file.container)?.tagName.toLowerCase()).toBe('svg');
    expect(icon(file.container)).toHaveAttribute('data-file-icon', 'file');
    const dir = render(<EntryIcon name="Projects" kind="dir" open />);
    expect(icon(dir.container)).toHaveAttribute('data-file-icon', 'folder-open');
  });

  it('falls back to the generic icon when the icon fails to load', () => {
    const { container } = render(<EntryIcon name="Main.kt" kind="file" />);
    const img = icon(container);
    expect(img).toHaveAttribute('data-file-icon', 'kotlin');
    fireEvent.error(img!);
    expect(icon(container)?.tagName.toLowerCase()).toBe('svg');
    expect(icon(container)).toHaveAttribute('data-file-icon', 'file');
  });

  it('shows well-known folders open and closed', () => {
    const closed = render(<EntryIcon name="src" kind="dir" />);
    expect(icon(closed.container)).toHaveAttribute('data-file-icon', 'folder-src');
    const open = render(<EntryIcon name="src" kind="dir" open />);
    expect(icon(open.container)).toHaveAttribute('data-file-icon', 'folder-src-open');
  });

  it('uses the path for files in special folders', () => {
    const { container } = render(
      <EntryIcon name="ci.yml" kind="file" path="/repo/.github/workflows/ci.yml" />,
    );
    expect(icon(container)).toHaveAttribute('data-file-icon', 'github-actions-workflow');
  });

  it('switches to the light variant with the theme', async () => {
    document.documentElement.dataset.theme = 'dark';
    const { container } = render(<EntryIcon name="Cargo.toml" kind="file" />);
    expect(icon(container)?.getAttribute('src')).toMatch(/\/rust\.svg/);
    const toml = render(<EntryIcon name="config.toml" kind="file" />);
    expect(icon(toml.container)?.getAttribute('src')).toMatch(/\/toml\.svg/);
    await act(async () => {
      document.documentElement.dataset.theme = 'light';
      // MutationObserver callbacks run as microtasks.
      await Promise.resolve();
    });
    expect(icon(toml.container)?.getAttribute('src')).toMatch(/\/toml_light\.svg/);
  });
});
