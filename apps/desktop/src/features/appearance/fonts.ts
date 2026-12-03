// SPDX-License-Identifier: GPL-3.0-or-later
/** The fonts the terminal and editor are drawn in: their own setting, else the theme's. */
import { useEffect, useState } from 'react';

import { useSettings } from '@/lib/queries';

import { DEFAULT_TERMINAL_SETTINGS, type TerminalSettings } from '../terminal/settings';
import { registerFont } from './assets';
import { fontFamily } from './derive';
import { assetId, type FontRef, type ThemeDef } from './model';
import { useActiveTheme } from './resolve';

/** The CSS font stack of a monospace font setting (`null`: the theme's monospace font). */
export function monoStack(family: FontRef | null | undefined, theme: ThemeDef): string {
  return fontFamily(family ?? theme.fonts.mono, 'mono');
}

/** Loads an imported font if `ref` is one. */
export function useFontRef(ref: FontRef | null | undefined): void {
  useEffect(() => {
    const id = ref ? assetId(ref) : null;
    if (id) void registerFont(id).catch(() => undefined);
  }, [ref]);
}

/** The terminal's font stack (CSS), with imported fonts loaded. */
export function useTerminalFont(): string {
  const theme = useActiveTheme();
  const { settings } = useSettings<TerminalSettings>('terminal', DEFAULT_TERMINAL_SETTINGS);
  useFontRef(settings.fontFamily ?? theme.fonts.mono);
  return monoStack(settings.fontFamily, theme);
}

/** Counts up whenever the document finishes loading fonts (to measure text again). */
export function useFontsLoaded(): number {
  const [n, setN] = useState(0);
  useEffect(() => {
    if (typeof document === 'undefined' || !('fonts' in document)) return;
    const bump = () => setN((x) => x + 1);
    document.fonts.addEventListener('loadingdone', bump);
    return () => document.fonts.removeEventListener('loadingdone', bump);
  }, []);
  return n;
}
