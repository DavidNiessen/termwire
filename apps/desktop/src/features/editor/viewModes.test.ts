// SPDX-License-Identifier: GPL-3.0-or-later
import { beforeEach, describe, expect, it, vi } from 'vitest';

let stored: unknown = null;
const saves: unknown[] = [];

vi.mock('@/lib/ipc', () => ({
  commands: {
    getSettings: () => Promise.resolve(stored),
    saveSettings: (_name: string, value: unknown, _deviceOnly: boolean) => {
      stored = value;
      saves.push(value);
      return Promise.resolve(null);
    },
  },
}));

const { queryClient } = await import('@/lib/queries');
const { fileTypeKey, forgetViewModes, normalizeViewModes, rememberViewMode } =
  await import('./viewModes');

describe('view modes per file type', () => {
  beforeEach(() => {
    queryClient.clear();
    stored = null;
    saves.length = 0;
  });

  it('keys a file by viewer and extension, or by its name without one', () => {
    expect(fileTypeKey('markdown', '/notes/README.MD')).toBe('markdown:md');
    expect(fileTypeKey('markdown', 'C:\\docs\\a.markdown')).toBe('markdown:markdown');
    expect(fileTypeKey('data', '/p/.babelrc')).toBe('data:.babelrc');
    expect(fileTypeKey('markdown', '/p/README')).toBe('markdown:readme');
  });

  it('drops malformed entries', () => {
    expect(normalizeViewModes({ 'markdown:md': 'editor', 'data:json': 3 })).toEqual({
      'markdown:md': 'editor',
    });
    expect(normalizeViewModes(['x'])).toEqual({});
    expect(normalizeViewModes(null)).toEqual({});
  });

  it('remembers a mode on top of what is stored, and saves only changes', async () => {
    stored = { 'data:json': 'tree' };
    await rememberViewMode('markdown', '/a/notes.md', 'editor');
    expect(stored).toEqual({ 'data:json': 'tree', 'markdown:md': 'editor' });
    await rememberViewMode('markdown', '/b/other.md', 'editor');
    expect(saves).toHaveLength(1);
  });

  it('applies quick changes in order', async () => {
    void rememberViewMode('markdown', 'a.md', 'preview');
    void rememberViewMode('data', 'a.yaml', 'split');
    await rememberViewMode('markdown', 'b.md', 'editor');
    expect(stored).toEqual({ 'markdown:md': 'editor', 'data:yaml': 'split' });
  });

  it("forgets one viewer's modes", async () => {
    stored = { 'markdown:md': 'editor', 'markdown:mdx': 'preview', 'data:json': 'tree' };
    await forgetViewModes('markdown');
    expect(stored).toEqual({ 'data:json': 'tree' });
  });
});
