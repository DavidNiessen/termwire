// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, it } from 'vitest';

import { markdownPage } from './markdownExport';

describe('markdown export', () => {
  it('makes a standalone page with the first heading as title', () => {
    const page = markdownPage('# Release <notes>\n\nSee ![logo](img/logo.png).\n', 'notes.md');
    expect(page.startsWith('<!doctype html>')).toBe(true);
    expect(page).toContain('<title>Release &lt;notes&gt;</title>');
    expect(page).toContain('src="img/logo.png"');
    expect(page).not.toContain('data-line');
    expect(page).not.toContain('data-src');
  });

  it('keeps the sanitising of the preview', () => {
    const page = markdownPage('hi <script>alert(1)</script><img src=x onerror="alert(2)">', 'a.md');
    expect(page).not.toContain('alert(1)');
    expect(page).not.toContain('onerror');
    expect(page).toContain('<title>a</title>');
  });
});
