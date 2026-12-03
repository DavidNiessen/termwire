// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, it } from 'vitest';

import { imageMarkdown, imageName } from './pasteImage';

describe('pasted images', () => {
  const now = new Date(2026, 11, 2, 9, 5, 7);

  it('names the file after the document and the time', () => {
    expect(imageName('notes.md', 'image/png', now)).toBe('notes-20261202-090507.png');
    expect(imageName('My Notes.md', 'image/jpeg', now, 2)).toBe('My-Notes-20261202-090507-2.jpg');
    expect(imageName('.md', 'image/x-unknown', now)).toBe('image-20261202-090507.png');
  });

  it('links the image relative to the document', () => {
    expect(imageMarkdown('notes-1.png')).toBe('![notes-1](images/notes-1.png)');
    expect(imageMarkdown('a (b).png')).toBe('![a (b)](images/a%20%28b%29.png)');
  });
});
