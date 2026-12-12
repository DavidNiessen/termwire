// SPDX-License-Identifier: GPL-3.0-or-later
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { AssetRecord } from './assets';
import { defaultTheme } from './builtins';
import { deleteImage } from './images';
import type { ThemeDef } from './model';
import { EMPTY_LIBRARY, useAppearance } from './store';

const stored = new Map<string, AssetRecord>();

vi.mock('./assets', () => ({
  loadAsset: (id: string) => Promise.resolve(stored.get(id) ?? null),
  removeAsset: (id: string) => {
    stored.delete(id);
    return Promise.resolve();
  },
  storeAsset: (r: AssetRecord) => {
    stored.set(r.id, r);
    return Promise.resolve({ id: r.id, name: r.name, kind: r.kind, mime: r.mime, size: 3 });
  },
  imageFromFile: vi.fn(),
}));

const record: AssetRecord = {
  id: 'pic',
  name: 'Beach',
  kind: 'image',
  mime: 'image/webp',
  data: 'AAAA',
};

function themeWith(id: string, asset: string): ThemeDef {
  return {
    ...defaultTheme('dark'),
    id,
    name: id,
    background: { kind: 'image', asset, fit: 'cover', blur: 0, dim: 0.3 },
  };
}

beforeEach(() => {
  stored.clear();
  stored.set(record.id, record);
  useAppearance.setState({
    library: {
      ...EMPTY_LIBRARY,
      assets: [{ id: 'pic', name: 'Beach', kind: 'image', mime: 'image/webp', size: 3 }],
      themes: [themeWith('a', 'asset:pic'), themeWith('b', 'asset:other'), themeWith('c', '')],
    },
  });
});

const background = (id: string) =>
  useAppearance.getState().library.themes.find((t) => t.id === id)?.background;

describe('deleteImage', () => {
  it('removes the image from the vault, the list and the themes showing it', async () => {
    await deleteImage('pic');
    expect(stored.has('pic')).toBe(false);
    expect(useAppearance.getState().library.assets).toEqual([]);
    expect(background('a')).toMatchObject({ kind: 'image', asset: '' });
    // Other themes keep their pictures.
    expect(background('b')).toMatchObject({ asset: 'asset:other' });
  });

  it('undoes it: the image is back, and so are the themes that showed it', async () => {
    const undo = await deleteImage('pic');
    await undo();
    expect(stored.get('pic')).toEqual(record);
    expect(useAppearance.getState().library.assets.map((a) => a.id)).toEqual(['pic']);
    expect(background('a')).toMatchObject({ asset: 'asset:pic' });
    // A theme that had no image does not get one.
    expect(background('c')).toMatchObject({ asset: '' });
  });

  it('leaves a theme alone on undo when another picture was chosen in the meantime', async () => {
    const undo = await deleteImage('pic');
    useAppearance.getState().saveTheme(themeWith('a', 'asset:other'));
    await undo();
    expect(background('a')).toMatchObject({ asset: 'asset:other' });
  });
});
