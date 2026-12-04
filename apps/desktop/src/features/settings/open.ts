// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Opens Settings at a section, and optionally scrolls to one of its cards (a `Card` with that
 * `id`), e.g. Settings → Editor → Language servers from the editor's status line.
 */
import { create } from 'zustand';

import { useApp } from '@/stores/app';

export type SettingsSection =
  | 'appearance'
  | 'terminal'
  | 'editor'
  | 'security'
  | 'sync'
  | 'ai'
  | 'agents'
  | 'general'
  | 'shortcuts'
  | 'guide'
  | 'about';

interface SettingsTarget {
  section: SettingsSection;
  card?: string;
}

/** A request to show a place in Settings, until the settings view has shown it. */
export const useSettingsTarget = create<{ target: SettingsTarget | null }>()(() => ({
  target: null,
}));

/** Shows Settings at `section`, scrolled to card `card` if given. */
export function openSettings(section: SettingsSection, card?: string): void {
  useSettingsTarget.setState({ target: { section, ...(card ? { card } : {}) } });
  useApp.getState().setSection('settings');
}
