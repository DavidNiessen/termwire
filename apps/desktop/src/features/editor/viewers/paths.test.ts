// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, it } from 'vitest';

import { renderMarkdown, taskLines, toggleTask } from './markdown';
import { resolvePath } from './paths';

describe('markdown preview helpers', () => {
  it('resolves relative paths', () => {
    expect(resolvePath('/home/a/docs', '../img/x.png')).toBe('/home/a/img/x.png');
    expect(resolvePath('/home/a', './b/c.md')).toBe('/home/a/b/c.md');
    expect(resolvePath('/home/a', '/etc/hosts')).toBe('/etc/hosts');
    expect(resolvePath('/', '../x')).toBe('/x');
    expect(resolvePath('C:\\Users\\me\\docs', '..\\pic.png')).toBe('C:\\Users\\me\\pic.png');
  });

  it('finds task lines outside code fences', () => {
    const src = '- [ ] one\n```\n- [ ] not a task\n```\n* [x] two\n1. [ ] three';
    expect(taskLines(src)).toEqual([1, 5, 6]);
    expect(toggleTask('- [ ] a')).toBe('- [x] a');
    expect(toggleTask('- [X] a')).toBe('- [ ] a');
  });

  it('renders safely with line anchors', () => {
    const html = renderMarkdown(
      '# Title\n\ntext <script>alert(1)</script>\n\n<img src="x.png" onerror="alert(1)">\n',
    );
    expect(html).toContain('data-line="1"');
    expect(html).toContain('data-line="3"');
    expect(html).not.toContain('<script');
    expect(html).not.toContain('onerror');
    expect(html).toContain('data-src="x.png"');
    expect(html).toContain('id="title"');
  });
});
