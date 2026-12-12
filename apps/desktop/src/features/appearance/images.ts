// SPDX-License-Identifier: GPL-3.0-or-later
/** Background images imported into the vault: adding one, and deleting it again. */
import { imageFromFile, loadAsset, removeAsset, storeAsset } from './assets';
import { ASSET_PREFIX, usesImage } from './model';
import { useAppearance, type AssetMeta } from './store';

/** Imports an image file into the vault (scaled down); returns its listing. */
export async function importImage(file: File): Promise<AssetMeta> {
  const meta = await storeAsset(await imageFromFile(file));
  useAppearance.getState().addAsset(meta);
  return meta;
}

/**
 * Deletes an imported image from the vault and this device. Themes whose background it was
 * show their background colour instead. Returns what undoes it: the image is stored again and
 * those themes get it back.
 */
export async function deleteImage(id: string): Promise<() => Promise<void>> {
  const state = useAppearance.getState();
  const meta = state.library.assets.find((a) => a.id === id && a.kind === 'image');
  // Read before it goes, for the undo.
  const record = meta ? await loadAsset(id) : null;
  const users = state.library.themes.filter((t) => usesImage(t, id)).map((t) => t.id);
  state.removeAsset(id);
  await removeAsset(id);
  return async () => {
    if (!meta || !record) return;
    await storeAsset(record);
    const now = useAppearance.getState();
    now.addAsset(meta);
    for (const theme of now.library.themes) {
      // Only where nothing else was chosen in the meantime.
      if (!users.includes(theme.id) || theme.background.kind !== 'image') continue;
      if (theme.background.asset) continue;
      now.saveTheme({
        ...theme,
        background: { ...theme.background, asset: `${ASSET_PREFIX}${id}` },
      });
    }
  };
}
