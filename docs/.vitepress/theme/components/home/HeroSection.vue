<!-- SPDX-License-Identifier: GPL-3.0-or-later -->
<script setup lang="ts">
/**
 * The opening shot. A pinned, scroll-scrubbed scene in two acts:
 *
 * 1. The headline (whose last line a key decrypts) sits over the WebGL aurora, with the real
 *    app leaning back below it like a screen on a desk. Scrolling lifts the copy away while the
 *    window rises, stands upright and grows to fill the stage; glass status chips fly out of it
 *    to the parts of the app they describe.
 * 2. Held full-size, the app shows three things in turn, each wiping in from the right with
 *    its own chips and caption: the terminal (command blocks, autocomplete, Termwire's prompt),
 *    the editor beside it (a file opened from the terminal, the project explorer, git) and the
 *    vault's home view (hosts, groups, the omnibox).
 *
 * Progress comes from the scroll engine, and `render()` turns it into a `transform` and an
 * `opacity` written straight onto each moving part. Not a custom property on the section: in
 * Chrome a changed custom property restyles the children of the element it is set on, and
 * restyling the whole scene (the headline's hundreds of letters among it) every frame is what made
 * the opening scroll stutter on phones. Nothing that moves with the scroll is scaled: the window,
 * the chips and the glow grow by coming closer under a perspective instead (see depthZoom.ts),
 * because WebKit repaints a layer whose scale changes on every frame it changes, and the window
 * with everything in it is most of the screen. The pointer adds a small tilt and moves a glare. Phones
 * get a phone instead of a desktop window. The stylesheet holds the opening pose, so the scene
 * looks right before scripts run; with reduced motion nothing is written and it is a static,
 * upright composition in normal flow.
 */
import {
  ArrowDown,
  ArrowRight,
  BookOpen,
  Braces,
  Columns2,
  Download,
  FileInput,
  FolderTree,
  GitBranch,
  History,
  ListTree,
  Lock,
  Rows3,
  Search,
  Sparkles,
} from '@lucide/vue';
import { withBase } from 'vitepress';
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';

import { REPO_URL } from '../../../site';
import { prefersReducedMotion, provideIntroCut, useSettled } from '../../composables/motion';
import { OS_LABEL, usePlatform } from '../../composables/platform';
import { useScene } from '../../composables/scroll';
import Live from '../Live.vue';
import PhoneMockup from '../PhoneMockup.vue';
import AcceptLine from './AcceptLine.vue';
import DecryptLine from './DecryptLine.vue';
import LIFTS from './heroLifts.json';
import ShaderBackdrop from './ShaderBackdrop.vue';
import StreamText from './StreamText.vue';
import { depthFor, unrotate, zoomByDepth, type Vec3 } from './depthZoom';
import { useTypist } from './useTypist';

const platform = usePlatform();
const downloadLabel = computed(() => {
  const os = platform.value?.os;
  return os ? `Download for ${OS_LABEL[os]}` : 'Download Termwire';
});

const root = ref<HTMLElement | null>(null);
/** The window's entrance has played (see .stage in the stylesheet). */
const entered = useSettled(1700);
/*
 * The headline and the lede arrive letter by letter and word by word. Once the page scrolls they
 * are on their way out, so they finish at once: a few hundred animated letters moving with the
 * scroll cost every frame, and in Safari each is a layer of its own.
 */
const introCut = provideIntroCut();
/*
 * Which act the scene is in (the thresholds are the middles of the --b and --v cross-fades
 * below). The words beneath the window follow it: the board flips, the detail is rewritten.
 */
const act = ref(1);
const prevAct = ref(0);
const current = computed(() => ACTS[act.value - 1] ?? ACTS[0]!);
/** Pin progress, 0…1. */
let progress = 0;
useScene(root, {
  mode: 'pin',
  prop: false,
  rest: 0,
  onProgress: (p, el) => {
    progress = p;
    if (p > 0) introCut.value = true;
    // The copy has faded out by p 0.1. Taking it out of rendering after that keeps its few
    // hundred letters out of layout and paint for the rest of the scene.
    el.classList.toggle('copy-gone', p > 0.13);
    render();
    const n = p > 0.76 ? 3 : p > 0.52 ? 2 : 1;
    if (n === act.value) return;
    prevAct.value = act.value;
    act.value = n;
  },
});

/*
 * The interface floats off the window. Each act's screen is shown as a clean plate (the app with
 * those parts hidden, so its own background shows where they were), and the parts themselves
 * hover above it at their own heights: slices of the full screenshot at the exact boxes and
 * corner radii the capture script measured (heroLifts.json). As the window tilts with the scroll
 * and the pointer, they move against the background beneath them.
 */
const SHOT_W = 2000;
const SHOT_H = 1250;
const SCREENS = [
  { name: 'terminal-pro', act: 1 },
  { name: 'editor-pro', act: 2 },
  { name: 'hosts', act: 3 },
] as const;
const lifts = SCREENS.flatMap(({ name, act }) =>
  LIFTS[name].map((l, i) => ({
    key: `${name}-${i}`,
    act,
    z: l.z,
    style: {
      left: `${(l.x / SHOT_W) * 100}%`,
      top: `${(l.y / SHOT_H) * 100}%`,
      width: `${(l.w / SHOT_W) * 100}%`,
      height: `${(l.h / SHOT_H) * 100}%`,
      // 1cqw of the lifts box is 20 pixels of the screenshot.
      borderRadius: `${l.r / 20}cqw`,
      backgroundImage: `url(${withBase(`/screens/${name}.webp`)})`,
      backgroundSize: `${(SHOT_W / l.w) * 100}% ${(SHOT_H / l.h) * 100}%`,
      backgroundPosition: `${l.w < SHOT_W ? (l.x / (SHOT_W - l.w)) * 100 : 0}% ${l.h < SHOT_H ? (l.y / (SHOT_H - l.h)) * 100 : 0}%`,
    },
  })),
);

/** What each act says, beside the window. */
const ACTS = [
  {
    kicker: 'The terminal',
    cmd: 'open terminal',
    lines: ['A terminal that', 'thinks ahead.'],
    text: 'Command blocks, autocomplete for about 600 tools, your history at the prompt and on-device AI, on every server you open.',
  },
  {
    kicker: 'The editor',
    cmd: 'tw open app.ts',
    lines: ['And the code', 'right beside it.'],
    text: 'Files open in a pane next to the terminal, on this device or the server, with the project explorer, git and language servers.',
  },
  {
    kicker: 'The vault',
    cmd: 'open vault',
    lines: ['Every host,', 'one sealed vault.'],
    text: 'Groups pass their settings down, the omnibox connects to anything you type, and your old setup comes along.',
  },
];

/** The words beneath the window, edited like a terminal line when the act changes. */
const { shown, cursor, busy } = useTypist(
  computed(() => [current.value.cmd, ...current.value.lines, current.value.text]),
  ['type', 'type', 'type', 'output'],
);

/**
 * Chips: where each one rests on the window (percent of its box), how far it flies out when its
 * act ends (percent of the viewport), its depth, which act it belongs to (1: the terminal,
 * 2: the editor, 3: the vault) and when in that act it appears. Each sits next to the feature
 * it names.
 */
const chips = [
  // Act one: the terminal.
  {
    icon: Rows3,
    title: 'Command blocks',
    sub: 'per command · failures in red',
    x: 82,
    y: 65,
    dx: 16,
    dy: -8,
    z: 150,
    d: 0.25,
    act: 1,
    tone: 'iris',
  },
  {
    icon: ListTree,
    title: 'Autocomplete',
    sub: '~600 tools · no AI needed',
    x: 45,
    y: 93,
    dx: 4,
    dy: 14,
    z: 170,
    d: 0.35,
    act: 1,
    tone: 'cyan',
  },
  {
    icon: History,
    title: 'History at the prompt',
    sub: '↑ or Ctrl+R · fuzzy',
    x: 30,
    y: 16,
    dx: -16,
    dy: -12,
    z: 110,
    d: 0.45,
    act: 1,
    tone: 'mint',
  },
  {
    icon: Sparkles,
    title: '# ask in plain words',
    sub: 'on-device AI · off by default',
    x: 76,
    y: 36,
    dx: 14,
    dy: 14,
    z: 130,
    d: 0.5,
    act: 1,
    tone: 'rose',
  },
  {
    icon: GitBranch,
    title: 'Prompt chips',
    sub: 'directory · branch · changes',
    x: 16,
    y: 80,
    dx: -12,
    dy: 10,
    z: 90,
    d: 0.55,
    act: 1,
    tone: 'iris',
  },
  // Act two: the editor beside the terminal.
  {
    icon: Columns2,
    title: 'Opens beside the terminal',
    sub: 'tw open · ⌘/Ctrl+click a path',
    x: 51,
    y: 30,
    dx: 0,
    dy: 0,
    z: 170,
    d: 0.25,
    act: 2,
    tone: 'iris',
  },
  {
    icon: FolderTree,
    title: 'Project explorer',
    sub: 'follows your cd · search, replace',
    x: 10,
    y: 44,
    dx: 0,
    dy: 0,
    z: 130,
    d: 0.35,
    act: 2,
    tone: 'mint',
  },
  {
    icon: GitBranch,
    title: 'Git, built in',
    sub: 'gutter · blame · stage · commit',
    x: 79,
    y: 46,
    dx: 0,
    dy: 0,
    z: 150,
    d: 0.45,
    act: 2,
    tone: 'cyan',
  },
  {
    icon: Braces,
    title: 'Language servers',
    sub: 'one click · pinned · hash-checked',
    x: 62,
    y: 91,
    dx: 0,
    dy: 0,
    z: 120,
    d: 0.55,
    act: 2,
    tone: 'rose',
  },
  // Act three: the vault's home view.
  {
    icon: Lock,
    title: 'Encrypted vault',
    sub: 'XChaCha20-Poly1305 · Argon2id',
    x: 19,
    y: 8,
    dx: 0,
    dy: 0,
    z: 150,
    d: 0.2,
    act: 3,
    tone: 'iris',
  },
  {
    icon: Search,
    title: 'Omnibox',
    sub: 'type ssh user@host, press Enter',
    x: 70,
    y: 24,
    dx: 0,
    dy: 0,
    z: 170,
    d: 0.3,
    act: 3,
    tone: 'cyan',
  },
  {
    icon: FolderTree,
    title: 'Groups pass settings down',
    sub: 'per-setting inheritance',
    x: 72,
    y: 33,
    dx: 0,
    dy: 0,
    z: 130,
    d: 0.4,
    act: 3,
    tone: 'mint',
  },
  {
    icon: FileInput,
    title: 'Bring your setup',
    sub: '~/.ssh/config · PuTTY · AWS',
    x: 32,
    y: 72,
    dx: 0,
    dy: 0,
    z: 120,
    d: 0.5,
    act: 3,
    tone: 'rose',
  },
];

/* ------------------------------------------------------------------ render */

/*
 * Timeline (p = pin progress):
 *   a  0 → 1 over p 0 … 0.4     the copy leaves, the window stands up and grows (terminal)
 *   ae          the same, eased out
 *   b  0 → 1 over p 0.44 … 0.6  the editor takes over
 *   v  0 → 1 over p 0.68 … 0.84 the vault's home view takes over
 */
const c01 = (n: number) => (n < 0 ? 0 : n > 1 ? 1 : n);
const f = (n: number, digits = 3) => n.toFixed(digits);

/** Phones get a phone and no lifted interface; tablets no detail text beneath the window. */
const phoneMq = typeof window === 'undefined' ? null : window.matchMedia('(max-width: 640px)');
const tabletMq = typeof window === 'undefined' ? null : window.matchMedia('(max-width: 1000px)');
let reduced = true;
/** How far the glow sits behind the window. */
const HALO_Z = 200;

interface Parts {
  backdrop: HTMLElement | null;
  floor: HTMLElement | null;
  haze: HTMLElement | null;
  device: HTMLElement | null;
  halo: HTMLElement | null;
  glare: HTMLElement | null;
  cue: HTMLElement | null;
  act: HTMLElement | null;
  actText: HTMLElement | null;
  bars: HTMLElement[];
  screens: HTMLElement[];
  phones: HTMLElement[];
  plx: { el: HTMLElement; k: number }[];
  lifts: { el: HTMLElement; z: number; act: number }[];
  chips: { el: HTMLElement; c: (typeof chips)[number] }[];
}
let parts: Parts | null = null;

/**
 * Where the scene stands, for zooming by depth (see depthZoom.ts): measured from layout when the
 * stage or the window changes size, never during a frame.
 */
interface Geometry {
  /** The eye: the stage's perspective origin, at its perspective distance (stage pixels). */
  eye: Vec3;
  /** The window's transform origin, in the stage's pixels and in the window's own box. */
  origin: Vec3;
  pivot: Vec3;
  /** 1svh in pixels: the pinned frame is 100svh high. */
  svh: number;
  /** Each chip's top left corner in the window's box. */
  chips: Vec3[];
}
let geometry: Geometry | null = null;

const px = (list: string) => list.split(' ').map(parseFloat);
function measure() {
  if (reduced || !root.value) return;
  const P = (parts ??= collect(root.value));
  const stage = P.device?.parentElement;
  const pin = root.value.querySelector<HTMLElement>('.pin');
  if (!P.device || !stage || !pin) return;
  const s = getComputedStyle(stage);
  const [ex = 0, ey = 0] = px(s.perspectiveOrigin);
  const [ox = 0, oy = 0] = px(getComputedStyle(P.device).transformOrigin);
  geometry = {
    eye: { x: ex, y: ey, z: parseFloat(s.perspective) },
    origin: { x: P.device.offsetLeft + ox, y: P.device.offsetTop + oy, z: 0 },
    pivot: { x: ox, y: oy, z: 0 },
    svh: pin.offsetHeight / 100,
    chips: P.chips.map(({ el }) => ({ x: el.offsetLeft, y: el.offsetTop, z: 0 })),
  };
}

function collect(el: HTMLElement): Parts {
  const one = (sel: string) => el.querySelector<HTMLElement>(sel);
  const all = (sel: string) => [...el.querySelectorAll<HTMLElement>(sel)];
  return {
    backdrop: one('.backdrop'),
    floor: one('.floor'),
    haze: one('.haze'),
    device: one('.device'),
    halo: one('.halo'),
    glare: one('.glare'),
    cue: one('.cue'),
    act: one('.act'),
    actText: one('.act-text'),
    bars: all('.act-bars i'),
    screens: all('.s2, .s3'),
    phones: all('.phone-2, .phone-3'),
    plx: all('.plx').map((p) => ({ el: p, k: Number(p.dataset.k) })),
    lifts: all('.lift').map((l, i) => ({ el: l, z: lifts[i]?.z ?? 0, act: lifts[i]?.act ?? 1 })),
    chips: all('.chip').map((c, i) => ({ el: c, c: chips[i]! })),
  };
}

/** Each part's last written values: an unchanged value is not written again. */
const written = new WeakMap<HTMLElement, Record<string, string>>();
function put(el: HTMLElement | null | undefined, prop: string, value: string) {
  if (!el) return;
  let w = written.get(el);
  if (!w) written.set(el, (w = {}));
  if (w[prop] === value) return;
  w[prop] = value;
  el.style.setProperty(prop, value);
}
/** Opacity, and out of painting altogether while fully transparent. */
function fade(el: HTMLElement | null | undefined, o: number): boolean {
  put(el, 'opacity', f(c01(o)));
  put(el, 'visibility', o > 0 ? 'visible' : 'hidden');
  return o > 0;
}

function render() {
  if (reduced || !root.value) return;
  const P = (parts ??= collect(root.value));
  if (!geometry) measure();
  const G = geometry;
  if (!G) return;
  const p = progress;
  const tx = cur.x * 9;
  const ty = -cur.y * 7;
  const a = c01(p * 2.5);
  const ae = a * (2 - a);
  const b = c01((p - 0.44) * 6.25);
  const v = c01((p - 0.68) * 6.25);
  // Once the window has landed it rises a little to make room for the act's words beneath it.
  const settle = c01((a - 0.6) * 2.5);
  const phone = Boolean(phoneMq?.matches);

  // The farthest layer barely moves; the grid recedes as the window stands up.
  put(P.backdrop, 'opacity', f(1 - b * 0.55));
  put(P.backdrop, 'transform', `translate3d(0, ${f(p * -6)}vh, 0) scale(1.08)`);
  put(P.floor, 'transform', `perspective(900px) rotateX(64deg) translateY(${f(p * 30, 2)}%)`);
  put(P.floor, 'opacity', f(0.7 - a * 0.5));
  put(
    P.haze,
    'transform',
    `translate3d(calc(-50% + ${f(tx * -1.5, 2)}px), calc(-50% + ${f(p * -14)}vh), 0) ${zoomByDepth(1 + a * 0.25)}`,
  );
  fade(P.haze, 1 - b);

  /*
   * The header in layers: each part (k, its depth) rises faster the nearer it is and drifts
   * against the pointer by its depth, so the copy peels away in strata. Lower layers (smaller k)
   * are reached by the rising window first, so they fade first. Gone after p 0.13 (copy-gone).
   */
  if (p < 0.14) {
    for (const { el, k } of P.plx) {
      put(
        el,
        'transform',
        `translate3d(${f(tx * k * -3, 2)}px, calc(${f(ae * k * -40)}vh + ${f(ty * k * 3, 2)}px), 0)`,
      );
      put(el, 'opacity', f(c01(1 - a * (4 + (1 - k) * 2.5))));
    }
  }

  /*
   * Act one: from leaning back low in the viewport to upright and centred, growing from `zoom`
   * to full size. The growth is a move towards the eye rather than a scale (see depthZoom.ts), so
   * the rise is divided by it, and so is the depth of everything inside the window.
   */
  const zoom = phone ? 0.8 + ae * 0.2 : 0.74 + ae * 0.26;
  const rx = phone ? (1 - ae) * 30 : (1 - ae) * 38 + ty;
  const ry = phone ? 0 : tx * (0.4 + ae * 0.6);
  const rise = (phone ? (1 - ae) * 52 : (1 - ae) * 68 + 2 - settle * 9) / zoom;
  const d = depthFor(G.eye, G.origin, zoom);
  put(
    P.device,
    'transform',
    `translate3d(${f(d.x, 2)}px, calc(${f(d.y, 2)}px + ${f(rise)}svh), ${f(d.z, 2)}px) rotateX(${f(rx)}deg) rotateY(${f(ry)}deg)`,
  );
  // The eye in the window's own box, for the chips to come closer to it in turn.
  const at = { x: G.origin.x + d.x, y: G.origin.y + d.y + rise * G.svh, z: d.z };
  const off = unrotate({ x: G.eye.x - at.x, y: G.eye.y - at.y, z: G.eye.z - at.z }, rx, ry);
  const eye = { x: G.pivot.x + off.x, y: G.pivot.y + off.y, z: G.pivot.z + off.z };
  put(P.halo, 'opacity', f(0.38 + a * 0.2));
  put(
    P.halo,
    'transform',
    `translateZ(${f(-HALO_Z / zoom, 2)}px) scale(1.15) rotate(${f(p * 300, 1)}deg)`,
  );

  if (phone) {
    // On a phone: the same frame, its screen cross-fading to the editor, then to the vault.
    fade(P.phones[0], b * 2.5 - 0.5);
    fade(P.phones[1], v * 2.5 - 0.5);
  } else {
    // The editor, then the vault view, cross-fade in beneath the parts that change over.
    fade(P.screens[0], (b - 0.3) * 3);
    fade(P.screens[1], (v - 0.3) * 3);
    // Each act's lifted parts lift off towards the viewer and fade as the next act's drop in.
    const in2 = c01((b - 0.35) * 2.2);
    const in3 = c01((v - 0.35) * 2.2);
    const out2 = c01(v * 2);
    const liftActs = [
      { mid: 0.3, rise: c01(b * 2) * 180, o: 1 - b * 2.4 },
      { mid: 0.62, rise: (1 - in2) * 180 + out2 * 180, o: in2 * c01(1 - v * 2.4) },
      { mid: 0.9, rise: (1 - in3) * 180, o: in3 },
    ];
    for (const { el, z, act: n } of P.lifts) {
      const L = liftActs[n - 1]!;
      if (!fade(el, L.o)) continue;
      put(
        el,
        'transform',
        `translate3d(${f(tx * z * -0.04, 2)}px, ${f((L.mid - p) * z * 0.5, 2)}px, ${f((z * (0.35 + a * 0.65) + L.rise) / zoom, 2)}px)`,
      );
    }
  }

  /*
   * Chips: each act's arrive one by one (the first act's as the window rises), pinned to the
   * parts they name, drift with the scroll and the pointer by their depth, and fly outwards and
   * fade when the next act takes over; the last act's stay. They grow from 70% as they arrive,
   * by coming closer to the eye like the window: their whole offset is divided by that growth
   * and the move towards the eye added.
   */
  P.chips.forEach(({ el, c }, i) => {
    const [cin, out, mid] =
      c.act === 1
        ? [c01((a - c.d) * 5), b, 0.3]
        : c.act === 2
          ? [c01((b - c.d) * 4), v, 0.62]
          : [c01((v - c.d) * 4), 0, 0.9];
    if (!fade(el, cin * (1 - out * 1.6))) return;
    const depth = c.z / 100;
    const k = 0.7 + cin * 0.3;
    const e = depthFor(eye, G.chips[i] ?? eye, k);
    const x = `calc(${f((tx * depth * 3) / k + e.x, 2)}px + ${f((c.dx * out) / k)}vw)`;
    const y = `calc(${f((ty * depth * -3 + (1 - cin) * 24) / k + e.y, 2)}px + ${f(((mid - p) * depth * 16 + c.dy * out) / k)}vh)`;
    const z = `${f((c.z * cin) / zoom / k + e.z, 2)}px`;
    put(el, 'transform', `translate(-50%, -50%) translate3d(${x}, ${y}, ${z})`);
  });

  // The words beneath the window arrive as it lands; three bars fill with the acts.
  const s = c01((a - 0.72) * 5);
  if (fade(P.act, s * 1.5)) {
    put(P.act, 'transform', `translate3d(-50%, ${f((1 - s) * 20, 2)}px, 0)`);
    if (!tabletMq?.matches)
      put(P.actText, 'transform', `translate3d(0, ${f((1 - s) * 16, 2)}px, 0)`);
  }
  [s, b, v].forEach((fill, i) => put(P.bars[i], '--f', f(fill)));
  fade(P.cue, 1 - p * 14);
}

/*
 * Pointer tilt: eased towards the pointer every frame while it moves, then the loop stops. It
 * re-renders the scene with the new tilt; no reactive state per frame.
 */
const target = { x: 0, y: 0, on: 0 };
const cur = { x: 0, y: 0, on: 0 };
let frame = 0;
function step() {
  frame = 0;
  const k = 0.09;
  cur.x += (target.x - cur.x) * k;
  cur.y += (target.y - cur.y) * k;
  cur.on += (target.on - cur.on) * k;
  render();
  const g = parts?.glare;
  if (g) {
    put(g, '--gx', `${(50 + cur.x * 90).toFixed(1)}%`);
    put(g, '--gy', `${(40 + cur.y * 90).toFixed(1)}%`);
    put(g, '--glare', cur.on.toFixed(3));
  }
  const moving =
    Math.abs(target.x - cur.x) > 0.0005 ||
    Math.abs(target.y - cur.y) > 0.0005 ||
    Math.abs(target.on - cur.on) > 0.002;
  if (moving) frame = requestAnimationFrame(step);
}
const kick = () => {
  if (!frame) frame = requestAnimationFrame(step);
};
function onPointer(e: PointerEvent) {
  if (e.pointerType !== 'mouse') return;
  target.x = e.clientX / window.innerWidth - 0.5;
  target.y = e.clientY / window.innerHeight - 0.5;
  target.on = 1;
  kick();
}
function onLeave() {
  target.x = 0;
  target.y = 0;
  target.on = 0;
  kick();
}
/** The layout the depth zoom is computed from changed: measure it again and redraw. */
function relayout() {
  measure();
  render();
}
let resizeObserver: ResizeObserver | null = null;
onMounted(() => {
  if (prefersReducedMotion()) return;
  reduced = false;
  for (const mq of [phoneMq, tabletMq]) mq?.addEventListener('change', relayout);
  relayout();
  // The stage follows the viewport and the window its own media queries; the chips sit at a
  // share of the window.
  resizeObserver = new ResizeObserver(relayout);
  for (const el of [parts?.device, parts?.device?.parentElement])
    if (el) resizeObserver.observe(el);
  window.addEventListener('pointermove', onPointer, { passive: true });
  document.documentElement.addEventListener('pointerleave', onLeave);
  window.addEventListener('blur', onLeave);
});
onBeforeUnmount(() => {
  for (const mq of [phoneMq, tabletMq]) mq?.removeEventListener('change', relayout);
  resizeObserver?.disconnect();
  window.removeEventListener('pointermove', onPointer);
  document.documentElement.removeEventListener('pointerleave', onLeave);
  window.removeEventListener('blur', onLeave);
  cancelAnimationFrame(frame);
});

/** The headline, accepted like an autocomplete suggestion, then the second line decrypts. */
const HEADLINE = 'SSH, terminal and editor';
const decryptAt = 820 + 24 * (HEADLINE.length - 1) + 200;
/** The lede streams in like an answer from the local AI; key phrases then light up. */
const LEDE =
  'Connect to your servers over [SSH|cyan], work in a [terminal|iris] with command blocks, autocomplete and on-device AI, and edit files beside it in a [code editor|mint] with git and language servers. Hosts and keys live in an [end-to-end encrypted vault|rose]. No account, no telemetry.';
</script>

<template>
  <section ref="root" class="hero">
    <div class="pin">
      <ShaderBackdrop />
      <div class="floor" aria-hidden="true" />

      <div class="haze" aria-hidden="true" />
      <div class="copy container">
        <h1 class="display headline">
          <span class="line plx" data-k="1">
            <AcceptLine :text="HEADLINE" :start="820" :step="24" />
          </span>
          <span class="line serif accent-line plx" data-k="0.78">
            <DecryptLine text="in one encrypted app." :delay="decryptAt" :duration="1200" />
          </span>
        </h1>
        <div class="plx" data-k="0.56">
          <p class="lede sub">
            <StreamText :source="LEDE" :start="1180" :step="26" />
          </p>
        </div>
        <div class="plx" data-k="0.4">
          <div class="ctas" v-reveal="1250">
            <a v-magnetic="0.25" :href="withBase('/download')" class="btn btn-primary btn-lg">
              <Download aria-hidden="true" />
              <span>{{ downloadLabel }}</span>
            </a>
            <a v-magnetic="0.25" :href="withBase('/guide/')" class="btn btn-lg btn-glass">
              <BookOpen aria-hidden="true" />
              Read the docs
              <ArrowRight class="btn-arrow" aria-hidden="true" />
            </a>
          </div>
        </div>
        <div class="plx" data-k="0.28">
          <p class="platforms" v-reveal="1350">
            Windows, macOS, Linux, iOS and Android.
            <a :href="REPO_URL" target="_blank" rel="noreferrer">GPL-3.0 on GitHub.</a>
          </p>
        </div>
      </div>

      <div class="stage" :class="{ entered }" role="group" aria-label="The Termwire app">
        <div class="device">
          <div class="halo" aria-hidden="true" />
          <div class="window">
            <div class="screens">
              <img
                class="screen s1"
                :src="withBase('/screens/terminal-pro-base.webp')"
                alt="A terminal session with command blocks, a failed command marked in red, and autocomplete suggesting git subcommands"
                width="2000"
                height="1250"
                fetchpriority="high"
              />
              <img
                class="screen s2"
                :src="withBase('/screens/editor-pro-base.webp')"
                alt="A file opened from the terminal in an editor pane beside it, with its git changes marked, and the project explorer on the left"
                width="2000"
                height="1250"
                loading="lazy"
              />
              <img
                class="screen s3"
                :src="withBase('/screens/hosts-base.webp')"
                alt="The vault's home view: groups, tagged host cards and the omnibox"
                width="2000"
                height="1250"
                loading="lazy"
              />
            </div>
            <div class="glare" aria-hidden="true" />
          </div>
          <div class="lifts" aria-hidden="true">
            <div
              v-for="l in lifts"
              :key="l.key"
              class="lift"
              :class="`lift-${l.act}`"
              :style="{ ...l.style, '--z': l.z }"
            />
          </div>
          <PhoneMockup class="phone" shot="phone-terminal" :lazy="false" alt="" />
          <PhoneMockup class="phone phone-2" shot="phone-editor" alt="" />
          <PhoneMockup class="phone phone-3" shot="phone-hosts" alt="" />
          <div
            v-for="(c, i) in chips"
            :key="c.title"
            class="chip"
            :class="[`tone-${c.tone}`, `c${i + 1}`, `chip-act-${c.act}`]"
            :style="{
              '--x': `${c.x}%`,
              '--y': `${c.y}%`,
            }"
            aria-hidden="true"
          >
            <span class="chip-icon"><component :is="c.icon" :size="16" /></span>
            <span class="chip-text">
              <strong>{{ c.title }}</strong>
              <span class="mono">{{ c.sub }}</span>
            </span>
          </div>
        </div>
        <div class="acts">
          <!-- Its own render: the typing below must not re-render the whole hero. -->
          <Live>
            <div class="act" :class="{ typing: busy }">
              <div class="act-head">
                <p class="act-kicker">
                  <span class="mono act-count">0{{ act }} / 03</span>
                  <span class="act-bars" aria-hidden="true">
                    <i v-for="n in 3" :key="n" />
                  </span>
                  <span class="mono act-cmd" aria-hidden="true"
                    ><span class="prompt">~ ❯</span> {{ shown[0]
                    }}<i v-if="cursor === 0" class="cur"
                  /></span>
                </p>
                <h2 class="act-title mono">
                  <span class="sr-only">{{ current.lines.join(' ') }}</span>
                  <span
                    v-for="k in [1, 2]"
                    :key="k"
                    class="tl"
                    :class="`tl-${k}`"
                    aria-hidden="true"
                    >{{ shown[k] }}<i v-if="cursor === k" class="cur"
                  /></span>
                </h2>
              </div>
              <p class="act-text">
                <span class="sr-only">{{ current.text }}</span>
                <span aria-hidden="true">{{ shown[3] }}<i v-if="cursor === 3" class="cur" /></span>
              </p>
            </div>
          </Live>
        </div>
      </div>

      <div class="cue" aria-hidden="true">
        <span>Scroll to connect</span>
        <ArrowDown :size="16" />
      </div>
    </div>
  </section>
</template>

<style scoped>
/*
 * The moving parts are posed here as the scene opens (p = 0); from there render() writes their
 * transform and opacity inline as the page scrolls (see the timeline there).
 */
.hero {
  position: relative;
  height: 420vh;
  isolation: isolate;
}
.pin {
  position: sticky;
  top: 0;
  height: 100vh;
  height: 100svh;
  overflow: hidden;
}
.pin :deep(.backdrop) {
  z-index: -2;
  height: 100%;
  /* The farthest layer: barely moves. */
  transform: scale(1.08);
}
/* A perspective grid that recedes as the window stands up. */
.floor {
  position: absolute;
  left: -20%;
  right: -20%;
  bottom: -30%;
  height: 90%;
  z-index: -1;
  background-image:
    linear-gradient(var(--border) 1px, transparent 1px),
    linear-gradient(90deg, var(--border) 1px, transparent 1px);
  background-size: 72px 72px;
  transform: perspective(900px) rotateX(64deg);
  transform-origin: 50% 100%;
  mask-image: radial-gradient(60% 70% at 50% 0%, #000, transparent 80%);
  -webkit-mask-image: radial-gradient(60% 70% at 50% 0%, #000, transparent 80%);
  opacity: 0.7;
}

/* ---------------------------------------------------------------- copy */
/* Gone once faded out (see the scene's onProgress): nothing beside it is laid out against it. */
.copy-gone .copy {
  display: none;
}
.copy {
  position: relative;
  z-index: 2;
  display: flex;
  flex-direction: column;
  align-items: center;
  padding-top: calc(var(--nav-h) + clamp(28px, 6vh, 72px));
  text-align: center;
}
/* The header in layers (data-k, its depth), which peel away in strata as the window rises. */
.plx {
  will-change: transform, opacity;
}
h1 .plx {
  display: block;
}
/* A soft light behind the headline, the slowest layer of the header. */
.haze {
  position: absolute;
  left: 50%;
  top: 30%;
  z-index: 0;
  width: min(1100px, 90vw);
  height: 60vh;
  border-radius: 50%;
  background: radial-gradient(closest-side, rgb(var(--glow-1) / 0.22), transparent);
  transform: translate3d(-50%, -50%, 0);
  pointer-events: none;
}
.headline {
  font-size: clamp(46px, 8.4vw, 124px);
  line-height: 0.95;
}
.line {
  display: block;
}
.accent-line {
  font-size: 1.08em;
  line-height: 1.05;
  padding: 0 0.08em 0.1em;
}
.sub {
  max-width: 620px;
  margin-top: 22px;
}
.ctas {
  display: flex;
  flex-wrap: wrap;
  justify-content: center;
  gap: 12px;
  margin-top: 30px;
}
.btn-glass {
  background: color-mix(in oklab, var(--bg) 70%, transparent);
}
.platforms {
  margin-top: 16px;
  font-size: 14px;
  color: var(--text-3);
}
.platforms a {
  color: var(--text-2);
  text-decoration: underline;
  text-decoration-color: var(--border-strong);
  text-underline-offset: 3px;
}
.platforms a:hover {
  color: var(--text);
}

/* --------------------------------------------------------------- stage */
.stage {
  position: absolute;
  inset: 0;
  z-index: 1;
  display: grid;
  place-items: center;
  perspective: 1800px;
  perspective-origin: 50% 30%;
  pointer-events: none;
  /*
   * The window rises and fades in as the page opens. On the stage rather than on the window: the
   * window's transform is written on every scroll frame, and an animation of its opacity, even a
   * finished one held at its end, makes it a group that flattens the 3D scene inside it (the
   * chips and the lifted interface lie flat on the window). Taken off once it has played.
   */
  animation: stage-in 1.4s var(--ease-out) 0.25s both;
}
.stage.entered {
  animation: none;
}
@keyframes stage-in {
  from {
    opacity: 0;
    translate: 0 80px;
  }
}
.device {
  --w: min(1100px, 86vw, calc((100svh - 330px) * 1.6));
  position: relative;
  width: var(--w);
  aspect-ratio: 16 / 10;
  transform-style: preserve-3d;
  /* Act one starts with it leaning back low in the viewport. */
  transform: translate3d(0, 70svh, 0) rotateX(38deg) scale(0.74);
  transform-origin: 50% 70%;
  will-change: transform;
}
.halo {
  position: absolute;
  inset: 4% 6% -6%;
  border-radius: 48px;
  background: conic-gradient(
    from 0deg at 50% 50%,
    rgb(var(--glow-1)),
    rgb(var(--glow-2)),
    rgb(var(--glow-3)),
    rgb(var(--glow-1))
  );
  filter: blur(80px);
  opacity: 0.38;
  /* Turned with a transform, so the blur is rasterised once and only composited after. */
  transform: translateZ(-200px) scale(1.15);
  will-change: transform, opacity;
}
.window {
  position: absolute;
  inset: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  border-radius: 18px;
  border: 1px solid rgb(255 255 255 / 0.14);
  background: rgb(10 9 16 / 0.8);
  box-shadow:
    inset 0 1px 0 rgb(255 255 255 / 0.12),
    0 50px 140px -30px rgb(0 0 0 / 0.85),
    0 0 0 1px rgb(0 0 0 / 0.4);
  transform: translateZ(0);
}
.screens {
  position: relative;
  flex: 1;
}
.screen {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  object-fit: cover;
  object-position: top;
}
/* The editor, then the vault view, cross-fade in beneath the parts that change over. */
.s2,
.s3 {
  opacity: 0;
}
.glare {
  position: absolute;
  inset: 0;
  pointer-events: none;
  background: radial-gradient(
    40% 55% at var(--gx, 50%) var(--gy, 40%),
    rgb(255 255 255 / 0.1),
    transparent 70%
  );
  opacity: var(--glare, 0);
  mix-blend-mode: screen;
}
.phone {
  display: none;
}

/*
 * The lifted interface: aligned with the screenshot inside the window's border, in the device's
 * 3D space (the window itself clips, which would flatten them). Each slice rises to its height
 * as the window stands up and drifts a little with the scroll by its height. When the act
 * changes, its parts lift off towards the viewer and fade while the next act's parts drop down
 * into place, so the window itself never has to move.
 */
.lifts {
  position: absolute;
  left: 1px;
  right: 1px;
  top: 1px;
  aspect-ratio: 16 / 10;
  transform-style: preserve-3d;
  container-type: inline-size;
  pointer-events: none;
}
.lift {
  position: absolute;
  background-repeat: no-repeat;
  box-shadow:
    0 0 0 1px rgb(255 255 255 / 0.06),
    0 calc(var(--z) * 0.35px) calc(var(--z) * 0.9px) calc(var(--z) * -0.25px) rgb(0 0 0 / 0.75);
  transform: translate3d(0, calc(var(--z) * 0.15px), calc(var(--z) * 0.35px));
}
/* The later acts' parts drop in when their act comes. */
.lift-2,
.lift-3 {
  opacity: 0;
  visibility: hidden;
}

/*
 * Chips: each act's arrive one by one, pinned to the parts they name, and drift outwards and
 * fade when the next act takes over; the last act's stay.
 */
.chip {
  position: absolute;
  left: var(--x);
  top: var(--y);
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 9px 14px 9px 9px;
  border-radius: 16px;
  border: 1px solid rgb(255 255 255 / 0.14);
  /* Solid glass: a backdrop blur on something that moves every frame is too costly. */
  background: linear-gradient(180deg, rgb(34 30 52 / 0.92), rgb(18 16 28 / 0.9));
  box-shadow:
    inset 0 1px 0 rgb(255 255 255 / 0.1),
    0 20px 50px -18px rgb(0 0 0 / 0.8);
  color: #f3f2f8;
  font-size: 13px;
  white-space: nowrap;
  /* They arrive with their act (see render()). */
  transform: translate(-50%, -50%) scale(0.7);
  opacity: 0;
  visibility: hidden;
  will-change: transform, opacity;
}
.chip-icon {
  display: grid;
  place-items: center;
  width: 32px;
  height: 32px;
  border-radius: 10px;
  color: var(--tone);
  background: color-mix(in oklab, var(--tone) 18%, transparent);
}
.tone-iris {
  --tone: var(--iris-300);
}
.tone-mint {
  --tone: var(--mint-400);
}
.tone-rose {
  --tone: var(--rose-400);
}
.tone-cyan {
  --tone: var(--cyan-300);
}
.chip-text {
  display: grid;
  line-height: 1.3;
}
.chip-text strong {
  font-weight: 600;
}
.chip-text .mono {
  font-size: 11.5px;
  color: rgb(255 255 255 / 0.55);
}
/* ------------------------------------------------------------ act text */
/*
 * The words beneath the window: one band that stays for the whole scene and is edited like a
 * terminal when the act changes. A prompt runs the next act's command, the headline is
 * backspaced to what the two share and the rest typed behind a block cursor, and the detail
 * prints like command output. Three bars fill with the scroll. --s: the band's arrival as the
 * window lands.
 */
.acts {
  position: absolute;
  inset: 0;
  z-index: 2;
  pointer-events: none;
}
.act {
  position: absolute;
  left: 50%;
  bottom: clamp(14px, 3.5svh, 40px);
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 0.85fr);
  align-items: end;
  column-gap: 48px;
  width: min(1100px, 86vw);
  transform: translate3d(-50%, 20px, 0);
  opacity: 0;
  visibility: hidden;
}
.act-head {
  min-width: 0;
}
.act-kicker {
  display: flex;
  align-items: center;
  gap: 12px;
  font-size: 13px;
  font-weight: 600;
}
.act-count {
  color: var(--text-3);
}
.act-bars {
  display: inline-flex;
  gap: 4px;
}
.act-bars i {
  position: relative;
  width: 22px;
  height: 3px;
  border-radius: 3px;
  background: var(--surface-3);
  overflow: hidden;
}
.act-bars i::after {
  content: '';
  position: absolute;
  inset: 0;
  background: linear-gradient(90deg, var(--accent), var(--accent-2));
  transform-origin: left;
  transform: scaleX(var(--f, 0));
}
.act-cmd {
  color: var(--text);
  white-space: pre;
}
.prompt {
  color: var(--ok);
}
.act-title {
  margin-top: 12px;
  font-size: clamp(22px, 2.7vw, 40px);
  line-height: 1.12;
  letter-spacing: -0.02em;
  font-weight: 600;
}
.tl {
  display: block;
  min-height: 1.12em;
  white-space: pre;
}
.tl-2 {
  color: color-mix(in oklab, var(--accent) 80%, var(--text));
}
/* The block cursor: solid while typing, blinking when idle. */
.cur {
  display: inline-block;
  width: 0.58em;
  height: 1em;
  margin-left: 0.06em;
  vertical-align: -0.14em;
  border-radius: 0.08em;
  background: var(--accent);
  box-shadow: 0 0 0.5em rgb(var(--glow-1) / 0.7);
  animation: cur-blink 1.05s steps(1) infinite;
}
.typing .cur {
  animation: none;
}
@keyframes cur-blink {
  50% {
    opacity: 0;
  }
}
.act-text {
  max-width: 420px;
  min-height: calc(1.55em * 3);
  padding-bottom: 0.3em;
  font-size: 16px;
  line-height: 1.55;
  color: var(--text-2);
  transform: translate3d(0, 16px, 0);
}
.act-text .cur {
  width: 0.5em;
  height: 0.95em;
  background: var(--text-3);
  box-shadow: none;
}

.cue {
  position: absolute;
  left: 50%;
  bottom: 22px;
  z-index: 3;
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 12px;
  font-weight: 560;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: var(--text-3);
  transform: translateX(-50%);
  animation: cue-in 1s var(--ease-out) 1.6s both;
}
.cue svg {
  animation: cue-bob 1.8s var(--ease-in-out) infinite;
}
@keyframes cue-in {
  from {
    opacity: 0;
  }
}
@keyframes cue-bob {
  50% {
    transform: translateY(4px);
  }
}

/* ------------------------------------------------------- smaller screens */
/* Tablets: no room beside the window, so each act's words sit beneath it. */
@media (max-width: 1000px) {
  .device {
    --w: min(1160px, 92vw, calc((100svh - 330px) * 1.6));
  }
  /* Left-aligned like a terminal, in a box as wide as the longest line so it never shifts. */
  .act {
    display: block;
    width: max-content;
    max-width: 92vw;
  }
  .tl {
    min-width: 17ch;
  }
  .act-text {
    display: none;
  }
  .act-title {
    font-size: clamp(20px, 5.4vw, 30px);
  }
}

/* Short viewports: the window already peeks in, the cue would only crowd it. */
@media (max-height: 980px) {
  .cue {
    display: none;
  }
}
@media (max-width: 900px) {
  .chip {
    font-size: 12px;
    padding: 7px 11px 7px 7px;
  }
  .chip-icon {
    width: 26px;
    height: 26px;
  }
  .chip-text .mono {
    display: none;
  }
}
/* Phones: a phone instead of a desktop window, and a shorter scene. */
@media (max-width: 640px) {
  .hero {
    height: 340vh;
  }
  .device {
    --w: min(270px, 60vw, calc((100svh - 300px) * 0.48));
    aspect-ratio: 1 / 2.08;
    transform: translate3d(0, 52svh, 0) rotateX(30deg) scale(0.8);
  }
  .window,
  .lifts {
    display: none;
  }
  /*
   * The glow behind the phone: soft by its own gradient rather than a live 80px blur, which a
   * phone's GPU would have to redo for every frame of the scroll.
   */
  .halo {
    inset: -6% -24%;
    filter: none;
    background: radial-gradient(
      closest-side,
      rgb(var(--glow-1) / 0.85),
      rgb(var(--glow-2) / 0.45) 45%,
      rgb(var(--glow-3) / 0.12) 70%,
      transparent
    );
  }
  .phone {
    display: block;
    position: absolute;
    inset: 0;
  }
  /* On a phone: the same frame, its screen cross-fading to the editor, then to the vault. */
  .phone-2,
  .phone-3 {
    opacity: 0;
    visibility: hidden;
  }
  /*
   * Chips hang off the phone's sides, left and right in turn, so they never cover its screen:
   * each is centred on an edge, half over the frame and half beside it.
   */
  .chip {
    padding: 6px 10px 6px 6px;
    gap: 7px;
    width: max-content;
    max-width: 38vw;
    font-size: 11.5px;
    line-height: 1.25;
    white-space: normal;
    border-radius: 13px;
  }
  .chip-icon {
    width: 22px;
    height: 22px;
  }
  .c1 {
    --x: 3% !important;
    --y: 13% !important;
  }
  .c2 {
    --x: 97% !important;
    --y: 30% !important;
  }
  .c3 {
    --x: 3% !important;
    --y: 48% !important;
  }
  .c4 {
    --x: 97% !important;
    --y: 66% !important;
  }
  .c5 {
    --x: 3% !important;
    --y: 84% !important;
  }
  .c6 {
    --x: 3% !important;
    --y: 16% !important;
  }
  .c7 {
    --x: 97% !important;
    --y: 38% !important;
  }
  .c8 {
    --x: 3% !important;
    --y: 60% !important;
  }
  .c9 {
    --x: 97% !important;
    --y: 82% !important;
  }
  .c10 {
    --x: 3% !important;
    --y: 16% !important;
  }
  .c11 {
    --x: 97% !important;
    --y: 38% !important;
  }
  .c12 {
    --x: 3% !important;
    --y: 60% !important;
  }
  .c13 {
    --x: 97% !important;
    --y: 82% !important;
  }
  .cue {
    display: none;
  }
  .copy {
    padding-top: calc(var(--nav-h) + 20px);
  }
}

/* ---------------------------------------------------------- light theme */
:global(html:not(.dark)) .window {
  border-color: rgb(30 20 80 / 0.14);
  box-shadow:
    inset 0 1px 0 rgb(255 255 255 / 0.4),
    0 50px 120px -30px rgb(40 20 120 / 0.45);
}

/* ------------------------------------------------------- reduced motion */
@media (prefers-reduced-motion: reduce) {
  .hero {
    height: auto;
  }
  .pin {
    position: relative;
    height: auto;
    overflow: visible;
    padding-bottom: 64px;
  }
  .plx,
  .haze {
    transform: none;
    opacity: 1;
  }
  .stage {
    position: relative;
    inset: auto;
    margin-top: 56px;
    animation: none;
  }
  .device {
    transform: none;
  }
  .chip,
  .caption,
  .cue,
  .s2,
  .s3,
  .acts,
  .lift-2,
  .lift-3 {
    display: none;
  }
}
</style>
