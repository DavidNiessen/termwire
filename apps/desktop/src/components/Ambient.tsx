// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * The living background: a few soft, elliptical lights in the glow colours of the active theme.
 * Each light has two layers: the outer one wanders along its own path, the inner one slowly
 * turns and stretches. Every light uses different durations, so the overlapping shapes keep
 * merging and changing instead of visibly looping. Only `transform` is animated, which keeps
 * the work on the compositor. Styles live in styles/index.css (`.ambient`).
 */
import { useEffect, useRef, type CSSProperties } from 'react';

import { cn } from '@/lib/cn';

interface Blob {
  /** Position and size of the light (any CSS lengths). */
  box: CSSProperties;
  /** Which glow colour of the theme, and how strong relative to --glow-strength. */
  tone: 1 | 2;
  strength: number;
  /** Durations in seconds of the wander path and of the turn/stretch cycle. */
  wander: number;
  morph: number;
  /** Which of the three wander paths to follow. */
  path: 1 | 2 | 3;
  /** Start part-way through the cycles so the lights don't move in step. */
  delay: number;
}

// Behind the app: lights in opposite corners and one drifting through the middle, so every
// glass pane has some colour to frost wherever it sits (calmer than the lock screen).
const APP: Blob[] = [
  {
    box: { top: '-30vh', left: '-14vw', width: '64vw', height: '72vh' },
    tone: 1,
    strength: 1.1,
    wander: 31,
    morph: 23,
    path: 1,
    delay: -4,
  },
  {
    box: { bottom: '-34vh', right: '-16vw', width: '60vw', height: '76vh' },
    tone: 2,
    strength: 0.95,
    wander: 37,
    morph: 29,
    path: 2,
    delay: -11,
  },
  {
    box: { top: '28vh', left: '30vw', width: '40vw', height: '46vh' },
    tone: 1,
    strength: 0.45,
    wander: 43,
    morph: 19,
    path: 3,
    delay: -20,
  },
  {
    box: { top: '-24vh', right: '2vw', width: '34vw', height: '48vh' },
    tone: 2,
    strength: 0.6,
    wander: 47,
    morph: 31,
    path: 1,
    delay: -26,
  },
];

// The whole screen, behind the lock screen.
const FULL: Blob[] = [
  {
    box: { top: '-22vh', left: '-16vw', width: '72vw', height: '78vh' },
    tone: 1,
    strength: 1.6,
    wander: 27,
    morph: 21,
    path: 1,
    delay: -3,
  },
  {
    box: { bottom: '-28vh', right: '-18vw', width: '68vw', height: '80vh' },
    tone: 2,
    strength: 1.4,
    wander: 33,
    morph: 26,
    path: 2,
    delay: -9,
  },
  {
    box: { top: '22vh', left: '28vw', width: '42vw', height: '50vh' },
    tone: 1,
    strength: 0.7,
    wander: 41,
    morph: 17,
    path: 3,
    delay: -15,
  },
  {
    box: { top: '-10vh', right: '4vw', width: '34vw', height: '42vh' },
    tone: 2,
    strength: 0.8,
    wander: 47,
    morph: 31,
    path: 1,
    delay: -24,
  },
];

/**
 * How often the lights move. Each move frosts every glass pane above them again, the whole
 * window drawn anew: at every frame that kept the GPU busy all the time (slow machines
 * stuttered, typing and output included). They move a few pixels a second, which looks the
 * same in steps of this.
 */
const STEP_MS = 100;

export function Ambient({ variant }: { variant: 'app' | 'full' }) {
  const blobs = variant === 'full' ? FULL : APP;
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof el.getAnimations !== 'function') return;
    let last = performance.now();
    // The CSS animations, paused and moved on in steps (also ones started again when motion is
    // turned back on). Not while the window is hidden.
    const step = () => {
      const now = performance.now();
      const dt = now - last;
      last = now;
      if (document.hidden) return;
      for (const a of el.getAnimations({ subtree: true })) {
        if (a.playState === 'running') a.pause();
        a.currentTime = (Number(a.currentTime) || 0) + dt;
      }
    };
    step();
    const timer = setInterval(step, STEP_MS);
    return () => {
      clearInterval(timer);
    };
  }, []);
  return (
    <div ref={ref} className={cn('ambient', variant === 'full' && 'ambient-full')} aria-hidden>
      {blobs.map((b, i) => (
        <div
          key={i}
          className={`ambient-wander ambient-path-${String(b.path)}`}
          style={{
            ...b.box,
            animationDuration: `${String(b.wander)}s`,
            animationDelay: `${String(b.delay)}s`,
          }}
        >
          <div
            className="ambient-blob"
            style={
              {
                '--blob-color': `rgb(var(--glow-${String(b.tone)}) / calc(var(--glow-strength) * ${String(b.strength)}))`,
                animationDuration: `${String(b.morph)}s`,
                animationDelay: `${String(b.delay / 2)}s`,
              } as CSSProperties
            }
          />
        </div>
      ))}
    </div>
  );
}
