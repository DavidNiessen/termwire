// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * The colour scheme a terminal tab is drawn in, and what the pane around it takes from it.
 *
 * A host's scheme is its own or its closest group's that sets one, a local shell's that of its
 * profile, else the one chosen in the terminal settings (`TerminalView` draws the terminal in
 * it). A scheme with a background of its own (a production group's red, say) paints the whole
 * pane, header included, so the pane reads as one card rather than a box of another colour
 * under the header; the header's text then takes the scheme's colours, kept readable on it.
 */
import { useMemo } from 'react';

import type { ThemeDef } from '@/features/appearance/model';
import { useActiveTheme } from '@/features/appearance/resolve';
import { useGroups, useHosts, useSettings } from '@/lib/queries';
import type { TerminalTab } from '@/stores/app';

import { inheritedTerminal } from '../hosts/model';
import { DEFAULT_MINIMUM_CONTRAST, ensureTextContrast, mutedText } from './contrast';
import { tabProfile, useProfiles } from './profiles';
import { DEFAULT_TERMINAL_SETTINGS, type TerminalSettings } from './settings';
import { terminalBackdrop, themeColors } from './themes';

const HEX = /^#[0-9a-f]{6}$/i;

/** The id of the colour scheme tab `tab` is drawn in (`null`: the app theme's own). */
export function useTerminalThemeId(
  tab: Pick<TerminalTab, 'hostId' | 'protocol' | 'profileId'>,
): string | null {
  const hosts = useHosts().data;
  const groups = useGroups().data;
  const profiles = useProfiles();
  const { settings } = useSettings<TerminalSettings>('terminal', DEFAULT_TERMINAL_SETTINGS);
  const host = tab.hostId ? hosts?.find((h) => h.id === tab.hostId) : undefined;
  const inherited = useMemo(
    () => (host ? inheritedTerminal(host, groups ?? []) : null),
    [host, groups],
  );
  return inherited?.theme ?? tabProfile(profiles, tab)?.theme ?? settings.theme;
}

/** CSS for a pane around a terminal drawn in scheme `id`: its background and header colours. */
export interface PaneLook {
  background: string;
  /** The app's text tokens, for the header on that background. */
  vars: Record<'--text' | '--text-muted' | '--text-subtle', string>;
}

/**
 * What a pane around a terminal in scheme `id` takes from it: `null` where the terminal has no
 * opaque background of its own, or one the same as the pane's (it then sits on the pane).
 */
export function paneLook(id: string | null, app: ThemeDef): PaneLook | null {
  const backdrop = terminalBackdrop(id, app).toLowerCase();
  if (!HEX.test(backdrop) || backdrop === app.colors.panel.slice(0, 7).toLowerCase()) return null;
  const fg = themeColors(id, app).foreground?.slice(0, 7) ?? '';
  if (!HEX.test(fg)) return null;
  const text = ensureTextContrast(fg, backdrop, DEFAULT_MINIMUM_CONTRAST);
  return {
    background: backdrop,
    vars: {
      '--text': text,
      '--text-muted': mutedText(text, backdrop, DEFAULT_MINIMUM_CONTRAST, 0.78),
      '--text-subtle': mutedText(text, backdrop, DEFAULT_MINIMUM_CONTRAST, 0.62),
    },
  };
}

/** `paneLook` of terminal tab `tab` in the app's theme. */
export function usePaneLook(
  tab: Pick<TerminalTab, 'hostId' | 'protocol' | 'profileId'> | null,
): PaneLook | null {
  const id = useTerminalThemeId(tab ?? NO_TAB);
  const app = useActiveTheme();
  return useMemo(() => (tab ? paneLook(id, app) : null), [tab, id, app]);
}

/** Stands in for a pane that is not a terminal (hooks run either way). */
const NO_TAB = { hostId: null, protocol: 'ssh', profileId: undefined } as const;
