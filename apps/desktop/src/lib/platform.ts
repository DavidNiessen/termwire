// SPDX-License-Identifier: GPL-3.0-or-later
import { useQuery } from '@tanstack/react-query';
import { useEffect, useState, useSyncExternalStore } from 'react';

import { commands, type PlatformInfo } from './ipc';

/** The kind of system the web view runs on, as its user agent says. */
export function guessKind(ua: string): PlatformInfo['kind'] {
  if (/iPhone|iPad/.test(ua)) return 'ios';
  if (ua.includes('Android')) return 'android';
  if (ua.includes('Mac')) return 'macos';
  if (ua.includes('Windows')) return 'windows';
  return 'linux';
}

/**
 * What the platform is taken to be until the app reports it (the first frames): the system the
 * web view says it runs on, so the window controls drawn meanwhile are already its own. See
 * [`isPlatformGuess`].
 */
const GUESS: PlatformInfo = (() => {
  const kind = guessKind(typeof navigator === 'undefined' ? '' : navigator.userAgent);
  return {
    kind,
    mobile: kind === 'ios' || kind === 'android',
    arch: 'unknown',
    version: '0.0.0',
    decorationLayout: null,
    nativeDecorations: false,
    localTerminal: false,
    windowsBuild: null,
  };
})();

/** `p` is the guess made before the app reported the platform (see [`usePlatform`]). */
export function isPlatformGuess(p: PlatformInfo): boolean {
  return p === GUESS;
}

export function usePlatform(): PlatformInfo {
  const { data } = useQuery({
    queryKey: ['platform'],
    queryFn: () => commands.platformInfo(),
    staleTime: Infinity,
  });
  return data ?? GUESS;
}

/** `true` on macOS/iOS where the primary modifier is ⌘. */
export function isApple(p: PlatformInfo): boolean {
  return p.kind === 'macos' || p.kind === 'ios';
}

/** Formats a shortcut like `Mod+K` for display on the current platform. */
export function formatShortcut(p: PlatformInfo, shortcut: string): string {
  const apple = isApple(p);
  // A key sequence (`Mod+K Mod+S`): its chords one after the other.
  if (shortcut.includes(' ')) {
    return shortcut
      .split(' ')
      .filter(Boolean)
      .map((chord) => formatShortcut(p, chord))
      .join(' ');
  }
  return shortcut
    .split('+')
    .map((k) => {
      switch (k) {
        case 'Mod':
          return apple ? '⌘' : 'Ctrl';
        case 'Alt':
          return apple ? '⌥' : 'Alt';
        case 'Shift':
          return apple ? '⇧' : 'Shift';
        case 'Ctrl':
          return apple ? '⌃' : 'Ctrl';
        default:
          return k;
      }
    })
    .join(apple ? '' : '+');
}

export type Breakpoint = 'phone' | 'tablet' | 'desktop';

const queries = {
  phone: '(max-width: 639.98px)',
  tablet: '(min-width: 640px) and (max-width: 1023.98px)',
};

function currentBreakpoint(): Breakpoint {
  if (typeof window === 'undefined') return 'desktop';
  if (window.matchMedia(queries.phone).matches) return 'phone';
  if (window.matchMedia(queries.tablet).matches) return 'tablet';
  return 'desktop';
}

function subscribe(cb: () => void): () => void {
  const mqs = Object.values(queries).map((q) => window.matchMedia(q));
  mqs.forEach((m) => {
    m.addEventListener('change', cb);
  });
  return () => {
    mqs.forEach((m) => {
      m.removeEventListener('change', cb);
    });
  };
}

const COARSE_POINTER = '(pointer: coarse)';

function subscribeCoarse(cb: () => void): () => void {
  const mq = window.matchMedia(COARSE_POINTER);
  mq.addEventListener('change', cb);
  return () => mq.removeEventListener('change', cb);
}

/** Whether the main pointer is a finger (a touch screen), not a mouse or trackpad. */
export function useCoarsePointer(): boolean {
  return useSyncExternalStore(
    subscribeCoarse,
    () => typeof window !== 'undefined' && window.matchMedia(COARSE_POINTER).matches,
    () => false,
  );
}

/** Responsive breakpoint: phone (< 640px), tablet (640–1023px), desktop (≥ 1024px). */
export function useBreakpoint(): Breakpoint {
  return useSyncExternalStore(subscribe, currentBreakpoint, () => 'desktop');
}

/** Resolves the effective color scheme for a theme preference. */
export function useColorScheme(pref: 'system' | 'dark' | 'light'): 'dark' | 'light' {
  const [system, setSystem] = useState<'dark' | 'light'>(() =>
    typeof window !== 'undefined' && window.matchMedia('(prefers-color-scheme: light)').matches
      ? 'light'
      : 'dark',
  );
  useEffect(() => {
    const mq = window.matchMedia('(prefers-color-scheme: light)');
    const on = () => {
      setSystem(mq.matches ? 'light' : 'dark');
    };
    mq.addEventListener('change', on);
    return () => {
      mq.removeEventListener('change', on);
    };
  }, []);
  return pref === 'system' ? system : pref;
}
