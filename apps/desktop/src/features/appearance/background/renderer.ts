// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Draws an animated background into a canvas: the WebGL effects (shaders.ts) or the canvas 2D
 * ones below (stars, falling glyphs, linked points). Every frame is a pure function of the time,
 * so a still frame (reduced motion, previews) is the same picture as the moving one.
 */
import { limitLuminance, luminanceLimits, parseHex } from '../color';
import { readableTexts, type AnimatedBackground, type EffectId, type ThemeDef } from '../model';
import { SHADERS, VERTEX } from './shaders';

export interface EffectParams {
  effect: EffectId;
  colors: string[];
  intensity: number;
  scale: number;
  density: number;
  /** The theme's background colour. */
  bg: string;
  light: boolean;
  /** How bright the picture may get, as WCAG luminance (see `luminanceLimits`). */
  limits: [number, number];
}

/** The parameters of `bg`, an effect of `theme`. */
export function effectParams(bg: AnimatedBackground, theme: ThemeDef): EffectParams {
  return {
    effect: bg.effect,
    colors: bg.colors,
    intensity: bg.intensity,
    scale: bg.scale,
    density: bg.density,
    bg: theme.colors.bg,
    light: theme.scheme === 'light',
    limits: theme.overlay.readable
      ? luminanceLimits(readableTexts(theme), theme.colors.bg)
      : [0, 1],
  };
}

export interface Renderer {
  /** The canvas is `w`×`h` CSS pixels. */
  resize: (w: number, h: number) => void;
  /** Draws the picture at `t` seconds (already scaled by the speed). */
  draw: (t: number) => void;
  /** Takes new colours, intensity, scale… of the same effect (cheap: nothing is rebuilt). */
  update: (p: EffectParams) => void;
  dispose: () => void;
}

/**
 * Canvas pixels per CSS pixel. The soft effects need few (the browser scales them up smoothly);
 * the pixel effect's blocks are its canvas pixels, scaled up without smoothing.
 */
export function resolution(effect: EffectId, scale = 1): number {
  switch (effect) {
    case 'pixel':
      return 1 / Math.max(2, Math.round(4 * scale));
    case 'halftone':
    case 'topo':
    case 'synthgrid':
      return 0.6;
    case 'starfield':
    case 'rain':
    case 'constellation':
      return 1;
    default:
      return 0.34;
  }
}

/** A colour as 0–1 RGB for a uniform. */
function rgb(hex: string | undefined): number[] | null {
  const c = hex ? parseHex(hex) : null;
  return c ? [c.r / 255, c.g / 255, c.b / 255] : null;
}

function webgl(canvas: HTMLCanvasElement, p: EffectParams): Renderer | null {
  const source = SHADERS[p.effect];
  if (!source) return null;
  const gl = canvas.getContext('webgl', {
    antialias: false,
    alpha: false,
    depth: false,
    powerPreference: 'low-power',
    preserveDrawingBuffer: true,
  });
  if (!gl) return null;
  const compile = (type: number, src: string) => {
    const s = gl.createShader(type);
    if (!s) return null;
    gl.shaderSource(s, src);
    gl.compileShader(s);
    return gl.getShaderParameter(s, gl.COMPILE_STATUS) ? s : null;
  };
  const vs = compile(gl.VERTEX_SHADER, VERTEX);
  const fs = compile(gl.FRAGMENT_SHADER, source);
  const prog = gl.createProgram();
  if (!vs || !fs) return null;
  gl.attachShader(prog, vs);
  gl.attachShader(prog, fs);
  gl.linkProgram(prog);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) return null;
  gl.useProgram(prog);
  const buf = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, buf);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  const loc = gl.getAttribLocation(prog, 'p');
  gl.enableVertexAttribArray(loc);
  gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
  const u = (n: string) => gl.getUniformLocation(prog, n);
  const uniforms = (q: EffectParams) => {
    const [c0, c1, c2, c3] = q.colors;
    const first = rgb(c0) ?? [0.51, 0.43, 1];
    const second = rgb(c1) ?? [0.35, 0.55, 0.9];
    gl.uniform3fv(u('uC0'), first);
    gl.uniform3fv(u('uC1'), second);
    gl.uniform3fv(u('uC2'), rgb(c2) ?? first);
    gl.uniform3fv(u('uC3'), rgb(c3) ?? second);
    gl.uniform3fv(u('uBg'), rgb(q.bg) ?? [0.05, 0.05, 0.07]);
    gl.uniform1f(u('uIntensity'), q.intensity);
    gl.uniform1f(u('uScale'), q.scale);
    gl.uniform1f(u('uDensity'), q.density);
    gl.uniform1f(u('uLight'), q.light ? 1 : 0);
    gl.uniform2f(u('uLimits'), q.limits[0], q.limits[1]);
  };
  uniforms(p);
  const res = u('uRes');
  const time = u('uTime');
  const px = u('uPx');
  let params = p;
  let size: [number, number] = [1, 1];
  const resize = (w: number, h: number) => {
    size = [w, h];
    const r = resolution(params.effect, params.scale);
    canvas.width = Math.max(1, Math.round(w * r));
    canvas.height = Math.max(1, Math.round(h * r));
    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.uniform2f(res, canvas.width, canvas.height);
    gl.uniform1f(px, r);
  };
  return {
    resize,
    draw: (t) => {
      gl.uniform1f(time, t);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    },
    update: (q) => {
      const rescale = resolution(q.effect, q.scale) !== resolution(params.effect, params.scale);
      params = q;
      uniforms(q);
      if (rescale) resize(...size);
    },
    // The context stays (React may set the same canvas up again); its objects go.
    dispose: () => {
      gl.deleteBuffer(buf);
      gl.deleteProgram(prog);
      gl.deleteShader(vs);
      gl.deleteShader(fs);
    },
  };
}

/** A small, repeatable random number generator (mulberry32). */
function random(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const wrap = (v: number, max: number) => ((v % max) + max) % max;

function alphaColor(hex: string | undefined, a: number): string {
  const c = (hex ? parseHex(hex) : null) ?? { r: 255, g: 255, b: 255 };
  return `rgb(${String(c.r)} ${String(c.g)} ${String(c.b)} / ${String(Math.max(0, Math.min(1, a)))})`;
}

type Draw2d = (ctx: CanvasRenderingContext2D, w: number, h: number, t: number) => void;

/** Stars flying past from a vanishing point in the middle. */
function starfield(p: EffectParams): Draw2d {
  const rnd = random(7);
  const count = Math.round(150 + 650 * p.density);
  const stars = Array.from({ length: count }, () => ({
    x: rnd() * 2 - 1,
    y: rnd() * 2 - 1,
    z: rnd(),
    c: p.colors[Math.floor(rnd() * p.colors.length)],
    tw: rnd() * Math.PI * 2,
  }));
  return (ctx, w, h, t) => {
    const cx = w / 2;
    const cy = h / 2;
    const reach = Math.max(w, h) * 0.6 * p.scale;
    for (const s of stars) {
      const z = wrap(s.z - t * 0.04, 1) + 0.02;
      const x = cx + (s.x / z) * reach * 0.12;
      const y = cy + (s.y / z) * reach * 0.12;
      if (x < 0 || y < 0 || x > w || y > h) continue;
      const near = 1 - z;
      const size = 0.4 + near * near * 2.2;
      const twinkle = 0.75 + 0.25 * Math.sin(t * 2 + s.tw);
      ctx.fillStyle = alphaColor(s.c, (0.15 + near * 0.85) * twinkle * p.intensity);
      ctx.beginPath();
      ctx.arc(x, y, size, 0, Math.PI * 2);
      ctx.fill();
    }
  };
}

const GLYPHS = '0123456789ABCDEF<>/\\=+*:;|{}[]~#%&$@';

/** Columns of glyphs falling, each head bright and its trail fading. */
function rain(p: EffectParams): Draw2d {
  const rnd = random(11);
  const columns = Array.from({ length: 400 }, () => ({
    offset: rnd(),
    speed: 0.6 + rnd() * 0.9,
    length: 8 + Math.floor(rnd() * 22),
    on: rnd() < 0.35 + 0.6 * p.density,
  }));
  const glyph = (col: number, row: number, tick: number) => {
    const h = Math.sin(col * 12.9898 + row * 78.233 + tick * 37.719) * 43758.5453;
    return GLYPHS[Math.floor((h - Math.floor(h)) * GLYPHS.length)] ?? '0';
  };
  return (ctx, w, h, t) => {
    const size = 15 * p.scale;
    ctx.font = `${String(size)}px 'JetBrains Mono', monospace`;
    ctx.textBaseline = 'top';
    const rows = Math.ceil(h / size);
    const cols = Math.min(columns.length, Math.ceil(w / (size * 0.9)));
    for (let c = 0; c < cols; c++) {
      const column = columns[c];
      if (!column?.on) continue;
      const span = rows + column.length;
      const head = wrap(column.offset * span + t * 6 * column.speed, span);
      for (let i = 0; i < column.length; i++) {
        const row = Math.floor(head) - i;
        if (row < 0 || row >= rows) continue;
        const fade = 1 - i / column.length;
        ctx.fillStyle =
          i === 0
            ? alphaColor(limitLuminance('#ffffff', p.limits), 0.75 * p.intensity)
            : alphaColor(
                i < 3 ? p.colors[0] : (p.colors[1] ?? p.colors[0]),
                fade * 0.8 * p.intensity,
              );
        ctx.fillText(glyph(c, row, Math.floor(t * 2 + c)), c * size * 0.9, row * size);
      }
    }
  };
}

/** Points drifting slowly, linked by lines while they are close. */
function constellation(p: EffectParams): Draw2d {
  const rnd = random(23);
  const count = Math.round(40 + 120 * p.density);
  const points = Array.from({ length: count }, () => ({
    x: rnd(),
    y: rnd(),
    vx: (rnd() - 0.5) * 0.012,
    vy: (rnd() - 0.5) * 0.012,
    r: 0.8 + rnd() * 1.6,
  }));
  return (ctx, w, h, t) => {
    const at = points.map((pt) => ({
      x: wrap(pt.x + pt.vx * t, 1) * w,
      y: wrap(pt.y + pt.vy * t, 1) * h,
      r: pt.r,
    }));
    const reach = 150 * p.scale;
    ctx.lineWidth = 1;
    for (const [i, a] of at.entries()) {
      for (const b of at.slice(i + 1)) {
        const d = Math.hypot(a.x - b.x, a.y - b.y);
        if (d > reach) continue;
        ctx.strokeStyle = alphaColor(
          p.colors[1] ?? p.colors[0],
          (1 - d / reach) * 0.45 * p.intensity,
        );
        ctx.beginPath();
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(b.x, b.y);
        ctx.stroke();
      }
    }
    ctx.fillStyle = alphaColor(p.colors[0], 0.85 * p.intensity);
    for (const a of at) {
      ctx.beginPath();
      ctx.arc(a.x, a.y, a.r * Math.sqrt(p.scale), 0, Math.PI * 2);
      ctx.fill();
    }
  };
}

const CANVAS_2D: Partial<Record<EffectId, (p: EffectParams) => Draw2d>> = {
  starfield,
  rain,
  constellation,
};

function canvas2d(canvas: HTMLCanvasElement, p: EffectParams): Renderer | null {
  const make = CANVAS_2D[p.effect];
  const ctx = canvas.getContext('2d', { alpha: false });
  if (!make || !ctx) return null;
  // Points, glyphs and lines in colours kept within the luminance limits.
  const within = (q: EffectParams): EffectParams => ({
    ...q,
    colors: q.colors.map((c) => limitLuminance(c, q.limits)),
  });
  let params = p;
  let draw = make(within(p));
  let w = 1;
  let h = 1;
  return {
    resize: (cw, ch) => {
      w = Math.max(1, cw);
      h = Math.max(1, ch);
      canvas.width = Math.round(w);
      canvas.height = Math.round(h);
    },
    draw: (t) => {
      ctx.fillStyle = params.bg.slice(0, 7);
      ctx.fillRect(0, 0, w, h);
      if (params.light) ctx.globalAlpha = 0.65;
      draw(ctx, w, h, t);
      ctx.globalAlpha = 1;
    },
    update: (q) => {
      params = q;
      draw = make(within(q));
    },
    dispose: () => undefined,
  };
}

/** Whether `effect` draws into a canvas (all but the CSS glow). */
export function usesCanvas(effect: EffectId): boolean {
  return effect !== 'glow';
}

/** A renderer for `p.effect` in `canvas`, or null if it cannot draw there (no WebGL…). */
export function createRenderer(canvas: HTMLCanvasElement, p: EffectParams): Renderer | null {
  try {
    return CANVAS_2D[p.effect] ? canvas2d(canvas, p) : webgl(canvas, p);
  } catch {
    return null;
  }
}
