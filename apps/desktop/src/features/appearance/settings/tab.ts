// SPDX-License-Identifier: GPL-3.0-or-later
/** Which tab of Appearance is open, so other places can link to one. */
import { create } from 'zustand';

import { openSettings } from '@/features/settings/open';

export type AppearanceTab = 'themes' | 'colors' | 'background' | 'terminal' | 'editor' | 'fonts';

export const useAppearanceTab = create<{ tab: AppearanceTab }>()(() => ({ tab: 'themes' }));

/** Opens Settings → Appearance at `tab`. */
export function openAppearance(tab: AppearanceTab): void {
  useAppearanceTab.setState({ tab });
  openSettings('appearance');
}
