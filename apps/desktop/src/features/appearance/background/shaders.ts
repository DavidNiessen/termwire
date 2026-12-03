// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Fragment shaders of the WebGL backgrounds. Each draws the whole window from the same
 * uniforms (see renderer.ts): the time, up to four colours, the background colour, intensity,
 * scale and density, whether the theme is light, and how many canvas pixels make a CSS pixel.
 * They are slow, soft and drawn at a fraction of the screen's resolution.
 */
import type { EffectId } from '../model';

const PRELUDE = `
precision highp float;
uniform vec2 uRes;
uniform float uTime;
uniform vec3 uC0;
uniform vec3 uC1;
uniform vec3 uC2;
uniform vec3 uC3;
uniform vec3 uBg;
uniform float uIntensity;
uniform float uScale;
uniform float uDensity;
uniform float uLight;
uniform float uPx;
uniform vec2 uLimits;

float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float noise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), u.x),
             mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), u.x), u.y);
}
float fbm(vec2 p) {
  float v = 0.0, a = 0.5;
  mat2 m = mat2(1.6, 1.2, -1.2, 1.6);
  for (int i = 0; i < 5; i++) { v += a * noise(p); p = m * p; a *= 0.5; }
  return v;
}
/** Centred coordinates: the short side spans 1, divided by the scale. */
vec2 centred() { return (gl_FragCoord.xy - 0.5 * uRes) / min(uRes.x, uRes.y) / uScale; }
/** 1 on the whole numbers of v (lines of half-width w), 0 between them. */
float grid(float v, float w) { return smoothstep(w, 0.0, abs(fract(v + 0.5) - 0.5)); }
/**
 * The colour, darkened or lightened (same hue) to a luminance within uLimits: the theme's text
 * stays readable on every part of the picture. In linear light, with a gamma of 2.2.
 */
vec3 readable(vec3 c) {
  vec3 lin = pow(clamp(c, 0.0, 1.0), vec3(2.2));
  float l = dot(lin, vec3(0.2126, 0.7152, 0.0722));
  if (l > uLimits.y) lin *= uLimits.y / max(l, 1e-4);
  else if (l < uLimits.x) lin = mix(lin, vec3(1.0), (uLimits.x - l) / max(1.0 - l, 1e-4));
  return pow(lin, vec3(1.0 / 2.2));
}
/** How strongly colour lies over the background (light themes take less). */
float strength() { return uIntensity * mix(1.0, 0.55, uLight); }
`;

/** Domain-warped noise drifting like smoke (as on the project's home page). */
const SMOKE = `
void main() {
  vec2 p = centred();
  float t = uTime * 0.045;
  vec2 q = vec2(fbm(p * 1.3 + t), fbm(p * 1.3 - t + 3.1));
  vec2 r = vec2(fbm(p * 1.5 + 2.0 * q + vec2(1.7, 9.2) + t * 1.3),
                fbm(p * 1.5 + 2.0 * q + vec2(8.3, 2.8) - t));
  float f = fbm(p * 1.1 + 2.3 * r);
  vec3 col = mix(uC0, uC1, clamp(r.x * 1.5 - 0.35, 0.0, 1.0));
  col = mix(col, uC2, clamp(q.y * q.y * 1.4 - 0.3, 0.0, 1.0) * 0.6);
  float a = smoothstep(0.28, 0.95, f);
  gl_FragColor = vec4(readable(mix(uBg, col, clamp(a * 0.85 * strength(), 0.0, 1.0))), 1.0);
}`;

/** The smoke, quantised into a few colour levels with ordered (Bayer) dithering. */
const PIXEL = `
float bayer2(vec2 a) { a = floor(a); return fract(dot(a, vec2(0.5, a.y * 0.75))); }
float bayer4(vec2 a) { return bayer2(0.5 * a) * 0.25 + bayer2(a); }
float bayer8(vec2 a) { return bayer4(0.5 * a) * 0.25 + bayer2(a); }
void main() {
  vec2 p = centred();
  float t = uTime * 0.05;
  vec2 q = vec2(fbm(p * 1.6 + t), fbm(p * 1.6 - t + 4.7));
  float f = fbm(p * 1.4 + 2.2 * q + vec2(t * 0.6, -t * 0.3));
  float v = clamp(smoothstep(0.25, 0.9, f) * (0.65 + 0.5 * uIntensity), 0.0, 1.0);
  float d = bayer8(gl_FragCoord.xy) - 0.5;
  float level = floor(clamp(v * 3.0 + d * 0.9, 0.0, 3.0));
  vec3 col = uBg;
  if (level >= 1.0) col = uC0;
  if (level >= 2.0) col = uC1;
  if (level >= 3.0) col = uC2;
  gl_FragColor = vec4(readable(mix(uBg, col, mix(1.0, 0.6, uLight))), 1.0);
}`;

/** A grid of dots whose size follows slow noise, like newsprint. */
const HALFTONE = `
void main() {
  float cell = 9.0 * uScale * uPx;
  vec2 g = gl_FragCoord.xy / cell;
  vec2 id = floor(g);
  vec2 f = fract(g) - 0.5;
  vec2 p = id * cell / min(uRes.x, uRes.y);
  float t = uTime * 0.06;
  float v = fbm(p * 2.2 + vec2(t, -t * 0.7) + fbm(p * 1.3 - t) * 1.5);
  v = smoothstep(0.3, 0.85, v);
  float r = v * 0.62;
  float ink = smoothstep(r, r - 0.12, length(f));
  vec3 col = mix(uC0, uC1, v);
  gl_FragColor = vec4(readable(mix(uBg, col, ink * clamp(0.9 * strength(), 0.0, 1.0))), 1.0);
}`;

/** Contour lines of a slowly changing height field, like a tide or a topographic map. */
const TOPO = `
void main() {
  vec2 p = centred();
  float t = uTime * 0.03;
  float h = fbm(p * 1.2 + vec2(t, t * 0.4)) + 0.35 * fbm(p * 2.5 - t);
  float x = h * (9.0 + 8.0 * uDensity);
  float line = grid(x, 0.07 + 0.03 * uPx);
  float major = mod(floor(x + 0.5), 5.0) < 0.5 ? 1.0 : 0.55;
  vec3 col = mix(uC0, uC1, smoothstep(0.3, 0.9, h));
  float fill = smoothstep(0.2, 1.0, h) * 0.2;
  vec3 base = mix(uBg, uC2, fill * strength());
  gl_FragColor = vec4(readable(mix(base, col, clamp(line * major * strength(), 0.0, 1.0))), 1.0);
}`;

/** A liquid mesh of colour from overlapping waves. */
const PLASMA = `
void main() {
  vec2 p = centred() * 1.4;
  float t = uTime * 0.12;
  float a = sin(p.x * 1.7 + t) + sin(p.y * 1.3 - t * 0.8);
  float b = sin((p.x + p.y) * 1.1 + t * 0.6) + sin(length(p + vec2(sin(t * 0.3), cos(t * 0.4))) * 2.2 - t);
  float c = fbm(p * 0.9 + vec2(t * 0.2, -t * 0.15));
  float u = 0.5 + 0.25 * a;
  float v = 0.5 + 0.25 * b;
  vec3 col = mix(uC0, uC1, smoothstep(0.15, 0.85, u));
  col = mix(col, uC2, smoothstep(0.35, 0.9, v) * 0.75);
  float m = smoothstep(0.25, 0.85, c) * 0.55 + 0.25;
  gl_FragColor = vec4(readable(mix(uBg, col, clamp(m * strength(), 0.0, 1.0))), 1.0);
}`;

/** A neon grid racing toward a striped sun on the horizon. */
const SYNTHGRID = `
void main() {
  vec2 uv = gl_FragCoord.xy / uRes;
  float aspect = uRes.x / uRes.y;
  float horizon = 0.42;
  vec3 col = uBg;
  float s = strength();
  if (uv.y > horizon) {
    // Sky: a glow over the horizon and a sun with stripes cut out of its lower half.
    col = mix(col, uC2, smoothstep(horizon + 0.45, horizon, uv.y) * 0.35 * s);
    vec2 sp = vec2((uv.x - 0.5) * aspect, uv.y - horizon - 0.16) / uScale;
    float r = length(sp);
    float sun = smoothstep(0.2, 0.195, r);
    float band = fract((uv.y - horizon) * 22.0 / uScale + uTime * 0.05);
    float cut = sp.y < 0.0 ? step(mix(0.55, 0.05, clamp(sp.y / -0.2, 0.0, 1.0)), band) : 1.0;
    vec3 sunCol = mix(uC1, uC0, clamp(sp.y / 0.4 + 0.5, 0.0, 1.0));
    col = mix(col, sunCol, sun * cut * 0.9 * s);
    col += uC0 * smoothstep(0.45, 0.0, r) * 0.18 * s;
  } else {
    // Ground: lines in perspective, moving toward the viewer.
    float y = horizon - uv.y;
    float z = 0.35 / max(y, 0.002);
    float x = (uv.x - 0.5) * aspect * z;
    float lines = max(grid(x * 1.6 / uScale, 0.04), grid(z / uScale - uTime * 0.6, 0.05));
    float fade = smoothstep(0.0, 0.25, y);
    col = mix(col, uC0, lines * fade * 0.85 * s);
    col += uC2 * smoothstep(0.12, 0.0, y) * 0.35 * s;
  }
  gl_FragColor = vec4(readable(col), 1.0);
}`;

export const SHADERS: Partial<Record<EffectId, string>> = {
  smoke: PRELUDE + SMOKE,
  pixel: PRELUDE + PIXEL,
  halftone: PRELUDE + HALFTONE,
  topo: PRELUDE + TOPO,
  plasma: PRELUDE + PLASMA,
  synthgrid: PRELUDE + SYNTHGRID,
};

export const VERTEX = 'attribute vec2 p; void main() { gl_Position = vec4(p, 0.0, 1.0); }';
