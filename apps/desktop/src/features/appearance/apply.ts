// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Puts the active theme on the page: its design tokens as custom properties on <html> (they
 * win over the stylesheet's defaults), `data-theme` (dark/light, for Tailwind's `dark:` and
 * code that asks), `data-surfaces` (glass/solid) and `data-motion`, and loads its imported fonts.
 */
import { useLayoutEffect, useSyncExternalStore } from 'react';

import { registerFont } from './assets';
import { themeTokens, type Tokens } from './derive';
import { assetId, isBusy, type ThemeDef } from './model';
import { useActiveTheme } from './resolve';
import { useAppearance } from './store';

function media(query: string) {
  return {
    subscribe: (fn: () => void) => {
      const mq = window.matchMedia(query);
      mq.addEventListener('change', fn);
      return () => mq.removeEventListener('change', fn);
    },
    get: () => window.matchMedia(query).matches,
  };
}

const reducedMotion = media('(prefers-reduced-motion: reduce)');
const reducedTransparency = media('(prefers-reduced-transparency: reduce)');

/** Whether the user asked the system for less motion. */
export function useReducedMotion(): boolean {
  return useSyncExternalStore(reducedMotion.subscribe, reducedMotion.get, () => false);
}

function useReducedTransparency(): boolean {
  return useSyncExternalStore(reducedTransparency.subscribe, reducedTransparency.get, () => false);
}

/** Webviews without backdrop-filter get solid panels: glass would show the background raw. */
const canBlur =
  typeof CSS !== 'undefined' &&
  (CSS.supports('backdrop-filter', 'blur(1px)') ||
    CSS.supports('-webkit-backdrop-filter', 'blur(1px)'));

/** The tokens of `theme` as the page uses them (solid surfaces where glass can't be shown). */
export function pageTokens(theme: ThemeDef, opaque: boolean): Tokens {
  if (!opaque || theme.surfaces.style === 'solid') return themeTokens(theme);
  return themeTokens({ ...theme, surfaces: { ...theme.surfaces, style: 'solid' } });
}

let applied: string[] = [];

/** Applies the active theme to the document; returns it. */
export function useApplyTheme(): ThemeDef {
  const theme = useActiveTheme();
  const animate = useAppearance((s) => s.prefs.animate);
  const reduced = useReducedMotion();
  const opaque = useReducedTransparency() || !canBlur;
  useLayoutEffect(() => {
    const root = document.documentElement;
    const tokens = pageTokens(theme, opaque);
    for (const name of applied) if (!(name in tokens)) root.style.removeProperty(name);
    for (const [name, value] of Object.entries(tokens)) root.style.setProperty(name, value);
    applied = Object.keys(tokens);
    root.dataset.theme = theme.scheme;
    root.dataset.surfaces = opaque ? 'solid' : theme.surfaces.style;
    root.dataset.themeId = theme.id;
    if (isBusy(theme)) root.dataset.busy = '';
    else delete root.dataset.busy;
    for (const ref of [theme.fonts.ui, theme.fonts.display, theme.fonts.mono]) {
      const id = assetId(ref);
      if (id) void registerFont(id).catch(() => undefined);
    }
  }, [theme, opaque]);
  useLayoutEffect(() => {
    document.documentElement.dataset.motion = animate && !reduced ? 'on' : 'off';
  }, [animate, reduced]);
  return theme;
}
