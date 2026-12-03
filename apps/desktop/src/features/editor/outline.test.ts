// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, it } from 'vitest';

import { markdownOutline } from './outline';

describe('markdown outline', () => {
  it('nests headings and skips code blocks', () => {
    const md =
      '# Title\n\nText\n\n## One\n\n```sh\n# not a heading\n```\n\n### Deep\n\n## Two ##\n';
    const out = markdownOutline(md);
    expect(out.map((h) => h.name)).toEqual(['Title']);
    const title = out[0];
    expect(title?.children.map((h) => [h.name, h.line, h.endLine])).toEqual([
      ['One', 5, 12],
      ['Two', 13, 14],
    ]);
    expect(title?.children[0]?.children.map((h) => h.name)).toEqual(['Deep']);
  });
});
