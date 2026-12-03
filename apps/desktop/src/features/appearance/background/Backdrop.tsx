// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * The background behind the whole window, from the active theme: a colour, a gradient, an
 * image, the glow (components/Ambient.tsx) or an effect drawn into a canvas (renderer.ts),
 * with an optional vignette and film grain on top.
 *
 * Animated effects draw at the frame rate chosen in Appearance (each frame frosts every glass
 * pane above again), hold still while the window is hidden, while a divider is dragged and,
 * if asked, while the window is not focused. With reduced motion or animation off they draw
 * one still frame.
 */
import { useEffect, useRef, useState } from 'react';

import { Ambient } from '@/components/Ambient';
import { cn } from '@/lib/cn';

import { useReducedMotion } from '../apply';
import { dataUrl, loadAsset } from '../assets';
import { assetId, type AnimatedBackground, type ThemeDef } from '../model';
import { FRAME_INTERVAL, useAppearance, type FrameRate } from '../store';
import { backgroundCss, overlayStyles } from './css';
import {
  createRenderer,
  effectParams,
  resolution,
  type EffectParams,
  type Renderer,
} from './renderer';
import { heldStill } from './still';

/** How often the glow moves (it has always moved in steps of 100 ms). */
const GLOW_INTERVAL: Record<FrameRate, number> = { smooth: 50, balanced: 100, saver: 200 };

/** A moment the effects are shown at when they hold still (an interesting frame). */
export const STILL_TIME = 37;

/** An animated effect drawn into a canvas that fills its parent. */
export function EffectCanvas({
  background,
  theme,
  moving,
  interval,
  pauseUnfocused = false,
  className,
}: {
  background: AnimatedBackground;
  theme: ThemeDef;
  moving: boolean;
  interval: number;
  pauseUnfocused?: boolean;
  className?: string;
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  const [failed, setFailed] = useState(false);
  const [ready, setReady] = useState(false);
  const params = JSON.stringify(
    effectParams(background, theme.colors.bg, theme.scheme === 'light'),
  );
  // The renderer and the time drawn, shared with the effect below that only passes on new
  // colours: moving a colour picker must not build the effect again at every step.
  const live = useRef<{ renderer: Renderer; t: number } | null>(null);
  const latest = useRef({ params, speed: background.speed });
  useEffect(() => {
    latest.current = { params, speed: background.speed };
    const current = live.current;
    if (!current) return;
    current.renderer.update(JSON.parse(params) as EffectParams);
    current.renderer.draw(current.t);
  }, [params, background.speed]);
  const effect = background.effect;
  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const renderer = createRenderer(canvas, JSON.parse(latest.current.params) as EffectParams);
    if (!renderer) {
      setFailed(true);
      return;
    }
    setFailed(false);
    const state = { renderer, t: STILL_TIME };
    live.current = state;
    let last = performance.now();
    let frame = 0;
    let timer = 0;
    const size = () => renderer.resize(canvas.clientWidth, canvas.clientHeight);
    size();
    renderer.draw(state.t);
    setReady(true);
    const ro = new ResizeObserver(() => {
      size();
      renderer.draw(state.t);
    });
    ro.observe(canvas);
    const tick = () => {
      const now = performance.now();
      const dt = Math.min(0.5, (now - last) / 1000);
      last = now;
      if (!heldStill(pauseUnfocused)) {
        state.t += dt * latest.current.speed;
        renderer.draw(state.t);
      }
    };
    if (moving) {
      timer = window.setInterval(() => {
        cancelAnimationFrame(frame);
        frame = requestAnimationFrame(tick);
      }, interval);
    }
    const lost = (e: Event) => {
      e.preventDefault();
      setFailed(true);
    };
    canvas.addEventListener('webglcontextlost', lost);
    return () => {
      clearInterval(timer);
      cancelAnimationFrame(frame);
      ro.disconnect();
      canvas.removeEventListener('webglcontextlost', lost);
      if (live.current === state) live.current = null;
      renderer.dispose();
      setReady(false);
    };
  }, [effect, moving, interval, pauseUnfocused]);
  if (failed) return null;
  return (
    <canvas
      // A canvas has one kind of context: a WebGL effect and a 2D one each get their own.
      key={background.effect}
      ref={ref}
      className={cn(
        'absolute inset-0 h-full w-full transition-opacity duration-700',
        ready ? 'opacity-100' : 'opacity-0',
        className,
      )}
      style={{
        imageRendering:
          resolution(background.effect, background.scale) < 0.3 ? 'pixelated' : 'auto',
      }}
    />
  );
}

/** The image of an image background, once loaded. */
export function useImage(ref: string | null): string | null {
  const [loaded, setLoaded] = useState<{ ref: string; url: string | null } | null>(null);
  useEffect(() => {
    const id = ref ? assetId(ref) : null;
    if (!ref || !id) return;
    let current = true;
    void loadAsset(id).then((record) => {
      if (current) setLoaded({ ref, url: record?.kind === 'image' ? dataUrl(record) : null });
    });
    return () => {
      current = false;
    };
  }, [ref]);
  return loaded?.ref === ref ? loaded.url : null;
}

/** The background layers of `theme` (also used, smaller, for previews). */
export function BackgroundLayers({
  theme,
  variant = 'app',
  moving,
  frameRate = 'balanced',
  pauseUnfocused = false,
}: {
  theme: ThemeDef;
  variant?: 'app' | 'full' | 'preview';
  moving: boolean;
  frameRate?: FrameRate;
  pauseUnfocused?: boolean;
}) {
  const bg = theme.background;
  const image = useImage(bg.kind === 'image' ? bg.asset : null);
  return (
    <>
      <div
        className="absolute inset-0"
        style={backgroundCss(theme, image, variant === 'preview')}
      />
      {bg.kind === 'animated' && bg.effect === 'glow' && variant !== 'preview' ? (
        <Ambient
          variant={variant}
          colors={bg.colors}
          speed={bg.speed}
          interval={GLOW_INTERVAL[frameRate]}
          pauseUnfocused={pauseUnfocused}
        />
      ) : null}
      {bg.kind === 'animated' && bg.effect !== 'glow' ? (
        <EffectCanvas
          background={bg}
          theme={theme}
          moving={moving}
          interval={FRAME_INTERVAL[frameRate]}
          pauseUnfocused={pauseUnfocused}
        />
      ) : null}
      {overlayStyles(theme).map((style, i) => (
        <div key={i} className="pointer-events-none absolute inset-0" style={style} />
      ))}
    </>
  );
}

/** The window's background (behind everything; see the module comment). */
export function Backdrop({ theme, variant }: { theme: ThemeDef; variant: 'app' | 'full' }) {
  const animate = useAppearance((s) => s.prefs.animate);
  const frameRate = useAppearance((s) => s.prefs.frameRate);
  const pauseUnfocused = useAppearance((s) => s.prefs.pauseUnfocused);
  const reduced = useReducedMotion();
  return (
    <div
      className="backdrop"
      data-background={theme.background.kind}
      data-effect={theme.background.kind === 'animated' ? theme.background.effect : undefined}
      aria-hidden
    >
      <BackgroundLayers
        theme={theme}
        variant={variant}
        moving={animate && !reduced}
        frameRate={frameRate}
        pauseUnfocused={pauseUnfocused}
      />
    </div>
  );
}
