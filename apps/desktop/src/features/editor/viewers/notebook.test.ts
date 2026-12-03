// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, it } from 'vitest';

import { SAMPLE_NOTEBOOK } from '@/lib/ipc/mockFiles';

import {
  imageSrc,
  joinText,
  parseNotebook,
  pickMime,
  sanitizeHtml,
  withAttachments,
} from './notebook';

describe('parseNotebook', () => {
  it('reads cells, execution counts and outputs', () => {
    const nb = parseNotebook(SAMPLE_NOTEBOOK);
    expect(nb.language).toBe('python');
    expect(nb.kernel).toBe('Python 3');
    expect(nb.cells.map((c) => c.kind)).toEqual(['markdown', 'code', 'code', 'code']);
    const [, stream, image, error] = nb.cells;
    expect(stream?.executionCount).toBe(1);
    expect(stream?.outputs[0]).toEqual({
      type: 'stream',
      name: 'stdout',
      text: 'api-prod-eu-1 99.98\ndb-primary 99.99\n',
    });
    expect(image?.outputs[0]).toMatchObject({
      type: 'data',
      mime: 'image/png',
      executionCount: null,
    });
    expect(error?.outputs[0]).toMatchObject({ type: 'error', ename: 'ZeroDivisionError' });
  });

  it('rejects JSON that is not a notebook', () => {
    expect(() => parseNotebook('{"a": 1}')).toThrow(/notebook/);
    expect(() => parseNotebook('{')).toThrow();
  });

  it('joins multi-line strings', () => {
    expect(joinText(['a\n', 'b'])).toBe('a\nb');
    expect(joinText('x')).toBe('x');
    expect(joinText(3)).toBe('');
  });
});

describe('outputs', () => {
  it('prefers images and rich text over plain text', () => {
    expect(pickMime({ 'text/plain': 'x', 'image/png': 'iVBO' })).toBe('image/png');
    expect(pickMime({ 'text/plain': 'x', 'text/html': '<b>x</b>' })).toBe('text/html');
    expect(pickMime({ 'application/vnd.custom': {} })).toBeNull();
  });

  it('makes image sources', () => {
    expect(imageSrc('image/png', 'iVBO\nRw==')).toBe('data:image/png;base64,iVBORw==');
    expect(imageSrc('image/svg+xml', '<svg/>')).toBe(
      'data:image/svg+xml;charset=utf-8,%3Csvg%2F%3E',
    );
  });

  it('sanitises HTML outputs', () => {
    const html = sanitizeHtml(
      '<style>.x{}</style><table class="dataframe"><tr><td onclick="alert(1)">1</td></tr></table>' +
        '<script>alert(1)</script><iframe src="https://x"></iframe><form><input></form>' +
        '<img src="https://tracker/x.png"><img src="data:image/png;base64,AA==">' +
        '<a href="javascript:alert(1)">x</a>',
    );
    expect(html).toContain('<table class="dataframe">');
    expect(html).not.toMatch(/script|iframe|form|input|style|onclick|javascript|tracker/);
    expect(html).toContain('src="data:image/png;base64,AA=="');
    expect(html.match(/<img/g)).toHaveLength(1);
  });

  it('puts attachments into markdown', () => {
    expect(withAttachments('![x](attachment:a.png)', { 'a.png': 'data:image/png;base64,AA' })).toBe(
      '![x](data:image/png;base64,AA)',
    );
  });
});
