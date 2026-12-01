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
 *    its own chips and caption: the terminal (command blocks, autocomplete, context bar), the
 *    vault's home view (hosts, groups, the omnibox) and the SFTP browser.
 *
 * Progress comes from the scroll engine as `--p` and every effect is CSS `calc()` on transform
 * and opacity. The pointer adds a small tilt (`--tx`/`--ty`) and moves a glare. Phones get a
 * phone instead of a desktop window. With reduced motion the scene is a static, upright
 * composition in normal flow.
 */
import {
  ArrowDown,
  ArrowLeftRight,
  ArrowRight,
  BookOpen,
  Download,
  FileInput,
  FilePenLine,
  FolderSync,
  FolderTree,
  GitBranch,
  History,
  ListTree,
  Lock,
  Rows3,
  Search,
  Server,
  ShieldCheck,
  Sparkles,
  SquareTerminal,
} from '@lucide/vue';
import { withBase } from 'vitepress';
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';

import { REPO_URL } from '../../../site';
import { prefersReducedMotion } from '../../composables/motion';
import { OS_LABEL, usePlatform } from '../../composables/platform';
import { useScene } from '../../composables/scroll';
import PhoneMockup from '../PhoneMockup.vue';
import KeyReveal from './KeyReveal.vue';
import ShaderBackdrop from './ShaderBackdrop.vue';

const platform = usePlatform();
const downloadLabel = computed(() => {
  const os = platform.value?.os;
  return os ? `Download for ${OS_LABEL[os]}` : 'Download Termwire';
});

const root = ref<HTMLElement | null>(null);
useScene(root, { mode: 'pin', rest: 0 });

/*
 * Parts of the app lifted off the screenshot onto their own depth layers: each is a slice of the
 * same image (in its 2000×1250 pixels) at a height above the window, so as the window tilts with
 * the scroll and the pointer, the interface itself has parallax: parts of the terminal, then of
 * the vault's home view, then of the SFTP panes.
 */
const SHOT_W = 2000;
const SHOT_H = 1250;
function slice(src: string, x: number, y: number, w: number, h: number) {
  return {
    left: `${(x / SHOT_W) * 100}%`,
    top: `${(y / SHOT_H) * 100}%`,
    width: `${(w / SHOT_W) * 100}%`,
    height: `${(h / SHOT_H) * 100}%`,
    backgroundImage: `url(${withBase(src)})`,
    backgroundSize: `${(SHOT_W / w) * 100}% ${(SHOT_H / h) * 100}%`,
    backgroundPosition: `${w < SHOT_W ? (x / (SHOT_W - w)) * 100 : 0}% ${h < SHOT_H ? (y / (SHOT_H - h)) * 100 : 0}%`,
  };
}
const TERM = '/screens/terminal-pro.webp';
const HOSTS = '/screens/hosts.webp';
const SFTP = '/screens/sftp.webp';
const lifts = [
  { key: 'tabs', act: 1, z: 18, style: slice(TERM, 0, 0, 2000, 58) },
  { key: 'banner', act: 1, z: 26, style: slice(TERM, 0, 88, 760, 140) },
  { key: 'failed', act: 1, z: 34, style: slice(TERM, 0, 480, 2000, 32) },
  { key: 'badges', act: 1, z: 42, style: slice(TERM, 1850, 300, 140, 345) },
  { key: 'popup', act: 1, z: 60, style: slice(TERM, 240, 692, 562, 122) },
  { key: 'context', act: 1, z: 20, style: slice(TERM, 0, 1214, 2000, 36) },
  { key: 'h-sidebar', act: 2, z: 22, style: slice(HOSTS, 0, 58, 270, 1180) },
  { key: 'h-actions', act: 2, z: 34, style: slice(HOSTS, 1470, 120, 490, 56) },
  { key: 'h-omni', act: 2, z: 48, style: slice(HOSTS, 330, 200, 1440, 52) },
  { key: 'h-groups', act: 2, z: 30, style: slice(HOSTS, 330, 316, 1240, 84) },
  { key: 'h-hosts', act: 2, z: 40, style: slice(HOSTS, 330, 466, 1630, 258) },
  { key: 's-tabs', act: 3, z: 18, style: slice(SFTP, 0, 0, 2000, 58) },
  { key: 's-head-l', act: 3, z: 30, style: slice(SFTP, 0, 70, 1000, 100) },
  { key: 's-head-r', act: 3, z: 30, style: slice(SFTP, 1000, 70, 1000, 100) },
  { key: 's-list-l', act: 3, z: 44, style: slice(SFTP, 0, 214, 1000, 345) },
  { key: 's-list-r', act: 3, z: 52, style: slice(SFTP, 1000, 214, 1000, 345) },
];

/**
 * Chips: where each one rests on the window (percent of its box), how far it flies out when its
 * act ends (percent of the viewport), its depth, which act it belongs to (1: the terminal,
 * 2: SFTP) and when in that act it appears. Each sits next to the feature it names.
 */
const chips = [
  // Act one: the terminal.
  {
    icon: Rows3,
    title: 'Command blocks',
    sub: 'exit status · duration',
    x: 86,
    y: 30,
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
    sub: '~300 tools · no AI needed',
    x: 46,
    y: 58,
    dx: 4,
    dy: 14,
    z: 170,
    d: 0.35,
    act: 1,
    tone: 'cyan',
  },
  {
    icon: History,
    title: 'Ctrl+R history',
    sub: 'fuzzy, newest first',
    x: 9,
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
    x: 78,
    y: 74,
    dx: 14,
    dy: 14,
    z: 130,
    d: 0.5,
    act: 1,
    tone: 'rose',
  },
  {
    icon: GitBranch,
    title: 'Context bar',
    sub: 'directory · git branch',
    x: 14,
    y: 90,
    dx: -12,
    dy: 10,
    z: 90,
    d: 0.55,
    act: 1,
    tone: 'iris',
  },
  // Act two: the vault's home view.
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
    act: 2,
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
    act: 2,
    tone: 'cyan',
  },
  {
    icon: FolderTree,
    title: 'Groups pass settings down',
    sub: 'per-setting inheritance',
    x: 88,
    y: 33,
    dx: 0,
    dy: 0,
    z: 130,
    d: 0.4,
    act: 2,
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
    act: 2,
    tone: 'rose',
  },
  // Act three: SFTP.
  {
    icon: ArrowLeftRight,
    title: 'Drag between panes',
    sub: 'parallel · resumable',
    x: 50,
    y: 34,
    dx: 0,
    dy: 0,
    z: 170,
    d: 0.35,
    act: 3,
    tone: 'cyan',
  },
  {
    icon: ShieldCheck,
    title: 'Host key verified',
    sub: 'mlkem768x25519-sha256',
    x: 80,
    y: 6,
    dx: 0,
    dy: 0,
    z: 140,
    d: 0.45,
    act: 3,
    tone: 'mint',
  },
  {
    icon: FilePenLine,
    title: 'Edit locally',
    sub: 'uploads on save, never clobbers',
    x: 22,
    y: 64,
    dx: 0,
    dy: 0,
    z: 120,
    d: 0.55,
    act: 3,
    tone: 'rose',
  },
  {
    icon: FolderSync,
    title: 'Any host in your vault',
    sub: 'or server to server',
    x: 76,
    y: 70,
    dx: 0,
    dy: 0,
    z: 100,
    d: 0.65,
    act: 3,
    tone: 'iris',
  },
];

/*
 * Pointer tilt: eased towards the pointer every frame while it moves, then the loop stops.
 * Written straight to CSS variables on the section; no reactive state per frame.
 */
const target = { x: 0, y: 0, on: 0 };
const cur = { x: 0, y: 0, on: 0 };
let frame = 0;
function step() {
  frame = 0;
  const el = root.value;
  if (!el) return;
  const k = 0.09;
  cur.x += (target.x - cur.x) * k;
  cur.y += (target.y - cur.y) * k;
  cur.on += (target.on - cur.on) * k;
  el.style.setProperty('--tx', (cur.x * 9).toFixed(3));
  el.style.setProperty('--ty', (-cur.y * 7).toFixed(3));
  el.style.setProperty('--gx', `${(50 + cur.x * 90).toFixed(1)}%`);
  el.style.setProperty('--gy', `${(40 + cur.y * 90).toFixed(1)}%`);
  el.style.setProperty('--glare', cur.on.toFixed(3));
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
onMounted(() => {
  if (prefersReducedMotion()) return;
  window.addEventListener('pointermove', onPointer, { passive: true });
  document.documentElement.addEventListener('pointerleave', onLeave);
  window.addEventListener('blur', onLeave);
});
onBeforeUnmount(() => {
  window.removeEventListener('pointermove', onPointer);
  document.documentElement.removeEventListener('pointerleave', onLeave);
  window.removeEventListener('blur', onLeave);
  cancelAnimationFrame(frame);
});

const words = ['Your', 'servers.', 'Your', 'keys.'];
</script>

<template>
  <section ref="root" class="hero">
    <div class="pin">
      <ShaderBackdrop />
      <div class="floor" aria-hidden="true" />

      <div class="haze" aria-hidden="true" />
      <div class="copy container">
        <h1 class="display headline">
          <span class="line plx" style="--k: 1">
            <span v-for="(w, i) in words" :key="i" class="word" :style="{ '--i': i }"
              >{{ w }}&nbsp;</span
            >
          </span>
          <span class="line serif accent-line plx" style="--k: 0.78">
            <KeyReveal text="Nobody else’s." :delay="700" :duration="1300" />
          </span>
        </h1>
        <div class="plx" style="--k: 0.56">
          <p class="lede sub" v-reveal="300">
            An SSH and SFTP client with a terminal that keeps up: command blocks, autocomplete for
            about 300 tools and on-device AI. End-to-end encrypted, no account, no telemetry.
          </p>
        </div>
        <div class="plx" style="--k: 0.4">
          <div class="ctas" v-reveal="420">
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
        <div class="plx" style="--k: 0.28">
          <p class="platforms" v-reveal="520">
            Windows, macOS, Linux, iOS and Android.
            <a :href="REPO_URL" target="_blank" rel="noreferrer">GPL-3.0 on GitHub.</a>
          </p>
        </div>
      </div>

      <div class="stage" aria-label="The Termwire app">
        <div class="device">
          <div class="halo" aria-hidden="true" />
          <div class="window">
            <div class="screens">
              <img
                class="screen s1"
                :src="withBase('/screens/terminal-pro.webp')"
                alt="A terminal session with command blocks, a failed command marked in red, and autocomplete suggesting git subcommands"
                width="2000"
                height="1250"
                fetchpriority="high"
              />
              <img
                class="screen s2"
                :src="withBase('/screens/hosts.webp')"
                alt="The vault's home view: groups, tagged host cards and the omnibox"
                width="2000"
                height="1250"
                loading="lazy"
              />
              <img
                class="screen s3"
                :src="withBase('/screens/sftp.webp')"
                alt="The SFTP browser with this device and a server side by side"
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
          <PhoneMockup class="phone phone-2" shot="phone-hosts" alt="" />
          <PhoneMockup class="phone phone-3" shot="phone-sftp" alt="" />
          <div
            v-for="(c, i) in chips"
            :key="c.title"
            class="chip"
            :class="[`tone-${c.tone}`, `c${i + 1}`, `chip-act-${c.act}`]"
            :style="{
              '--x': `${c.x}%`,
              '--y': `${c.y}%`,
              '--dx': c.dx,
              '--dy': c.dy,
              '--z': `${c.z}px`,
              '--d': c.d,
              '--depth': c.z / 100,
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
        <p class="caption cap-1" aria-hidden="true">
          <SquareTerminal :size="16" />
          A terminal that thinks ahead.
        </p>
        <p class="caption cap-2" aria-hidden="true">
          <Server :size="16" />
          Every host, in one encrypted vault.
        </p>
        <p class="caption cap-3" aria-hidden="true">
          <ArrowLeftRight :size="16" />
          <span class="cap-wide">And a full SSH and SFTP client. Same app.</span>
          <span class="cap-phone">And a full SSH and SFTP client.</span>
        </p>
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
 * Timeline (p = pin progress):
 *   --a  0 → 1 over p 0 … 0.4     the copy leaves, the window stands up and grows (terminal)
 *   --ae           the same, eased out
 *   --b  0 → 1 over p 0.44 … 0.6  the vault's home view wipes in
 *   --v  0 → 1 over p 0.68 … 0.84 the SFTP browser wipes in
 */
.hero {
  --p: 0;
  --tx: 0;
  --ty: 0;
  --a: clamp(0, var(--p) * 2.5, 1);
  --ae: calc(var(--a) * (2 - var(--a)));
  --b: clamp(0, (var(--p) - 0.44) * 6.25, 1);
  --v: clamp(0, (var(--p) - 0.68) * 6.25, 1);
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
  opacity: calc(1 - var(--b) * 0.55);
  /* The farthest layer: barely moves. */
  transform: translate3d(0, calc(var(--p) * -6vh), 0) scale(1.08);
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
  transform: perspective(900px) rotateX(64deg) translateY(calc(var(--p) * 30%));
  transform-origin: 50% 100%;
  mask-image: radial-gradient(60% 70% at 50% 0%, #000, transparent 80%);
  -webkit-mask-image: radial-gradient(60% 70% at 50% 0%, #000, transparent 80%);
  opacity: calc(0.7 - var(--a) * 0.5);
}

/* ---------------------------------------------------------------- copy */
.copy {
  position: relative;
  z-index: 2;
  display: flex;
  flex-direction: column;
  align-items: center;
  padding-top: calc(var(--nav-h) + clamp(28px, 6vh, 72px));
  text-align: center;
}
/*
 * The header in layers: each part (--k, its depth) rises faster the nearer it is and drifts
 * against the pointer by its depth, so the copy peels away in strata instead of leaving as one
 * block.
 */
.plx {
  --k: 0.5;
  transform: translate3d(
    calc(var(--tx) * var(--k) * -3px),
    calc(var(--ae) * var(--k) * -40vh + var(--ty) * var(--k) * 3px),
    0
  );
  /* Lower layers (smaller --k) are reached by the rising window first, so they fade first. */
  opacity: clamp(0, 1 - var(--a) * (4 + (1 - var(--k)) * 2.5), 1);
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
  transform: translate3d(calc(-50% + var(--tx) * -1.5px), calc(-50% + var(--p) * -14vh), 0)
    scale(calc(1 + var(--a) * 0.25));
  opacity: calc(1 - var(--b));
  pointer-events: none;
}
.headline {
  font-size: clamp(46px, 8.4vw, 124px);
  line-height: 0.95;
}
.line {
  display: block;
}
.word {
  display: inline-block;
  animation: word-in 1.1s var(--ease-out) both;
  animation-delay: calc(var(--i) * 80ms + 80ms);
}
@keyframes word-in {
  from {
    opacity: 0;
    transform: translateY(0.35em) rotateX(-40deg);
    filter: blur(8px);
  }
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
}
.device {
  --w: min(1160px, 90vw, calc((100svh - 200px) * 1.6));
  position: relative;
  width: var(--w);
  aspect-ratio: 16 / 10;
  transform-style: preserve-3d;
  /* Act one: from leaning back low in the viewport to upright and centred. */
  transform: translate3d(0, calc((1 - var(--ae)) * 68svh + 2svh), 0)
    rotateX(calc((1 - var(--ae)) * 38deg + var(--ty) * 1deg))
    rotateY(calc(var(--tx) * 1deg * (0.4 + var(--ae) * 0.6)))
    scale(calc(0.74 + var(--ae) * 0.26 + var(--b) * 0.04));
  transform-origin: 50% 70%;
  will-change: transform;
  animation: device-in 1.4s var(--ease-out) 0.25s both;
}
@keyframes device-in {
  from {
    opacity: 0;
    translate: 0 80px;
  }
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
  opacity: calc(0.38 + var(--a) * 0.2);
  /* Turned with a transform, so the blur is rasterised once and only composited after. */
  transform: translateZ(-200px) scale(1.15) rotate(calc(var(--p) * 300deg));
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
/* The vault view, then SFTP, wipe in from the right with a soft edge. */
.s2 {
  --w2: calc(var(--b) * 140% - 20%);
}
.s3 {
  --w2: calc(var(--v) * 140% - 20%);
}
.s2,
.s3 {
  mask-image: linear-gradient(
    90deg,
    transparent calc(100% - var(--w2) - 18%),
    #000 calc(100% - var(--w2))
  );
  -webkit-mask-image: linear-gradient(
    90deg,
    transparent calc(100% - var(--w2) - 18%),
    #000 calc(100% - var(--w2))
  );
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
 * as the window stands up, drifts a little with the scroll by its height around the middle of
 * its act, and gives way to the next act's slices as the wipe crosses.
 */
.lifts {
  position: absolute;
  left: 1px;
  right: 1px;
  top: 1px;
  aspect-ratio: 16 / 10;
  transform-style: preserve-3d;
  pointer-events: none;
}
.lift {
  position: absolute;
  background-repeat: no-repeat;
  border-radius: 6px;
  box-shadow:
    0 0 0 1px rgb(255 255 255 / 0.08),
    0 14px 30px -12px rgb(0 0 0 / 0.75);
  transform: translate3d(
    calc(var(--tx) * var(--z) * -0.04px),
    calc((var(--mid) - var(--p)) * var(--z) * 0.5px),
    calc(var(--z) * (0.35 + var(--a) * 0.65) * 1px)
  );
}
.lift-1 {
  --mid: 0.3;
  opacity: clamp(0, 1 - var(--b) * 4.5, 1);
}
.lift-2 {
  --mid: 0.62;
  opacity: calc(clamp(0, var(--b) * 2.4 - 1.2, 1) * clamp(0, 1 - var(--v) * 4.5, 1));
}
.lift-3 {
  --mid: 0.9;
  opacity: clamp(0, var(--v) * 2.4 - 1.2, 1);
}

/*
 * Act-one chips appear one by one as the window rises, then drift outwards and fade when the
 * SFTP browser wipes in; act-two chips arrive one by one over it and stay.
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
  /*
   * Parallax: each chip drifts with the scroll by its depth around the middle of its act, and
   * leans with the pointer by its depth.
   */
  transform: translate(-50%, -50%)
    translate3d(
      calc(var(--tx) * var(--depth) * 3px),
      calc((var(--mid) - var(--p)) * var(--depth) * 16vh + var(--ty) * var(--depth) * -3px),
      0
    )
    translate3d(
      calc(var(--dx) * var(--out) * 1vw),
      calc(var(--dy) * var(--out) * 1vh + (1 - var(--in)) * 24px),
      calc(var(--z) * var(--in))
    )
    scale(calc(0.7 + var(--in) * 0.3));
  opacity: calc(var(--in) * (1 - var(--out) * 1.6));
  will-change: transform, opacity;
}
/* Each act's chips arrive with its wipe (or, for the first, as the window rises) and leave with the next. */
.chip-act-1 {
  --in: clamp(0, (var(--a) - var(--d)) * 5, 1);
  --out: var(--b);
  --mid: 0.3;
}
.chip-act-2 {
  --in: clamp(0, (var(--b) - var(--d)) * 4, 1);
  --out: var(--v);
  --mid: 0.62;
}
.chip-act-3 {
  --in: clamp(0, (var(--v) - var(--d)) * 4, 1);
  --out: 0;
  --mid: 0.9;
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
.caption {
  position: absolute;
  left: 50%;
  bottom: clamp(18px, 4svh, 40px);
  display: inline-flex;
  align-items: center;
  gap: 8px;
  padding: 8px 16px;
  border-radius: 999px;
  border: 1px solid var(--border);
  background: color-mix(in oklab, var(--bg) 55%, transparent);
  font-size: 14px;
  font-weight: 560;
  color: var(--text-2);
  white-space: nowrap;
}
/* One caption per act: each shows once its screen has landed and leaves with the next wipe. */
.cap-1 {
  --c: calc(clamp(0, (var(--a) - 0.8) * 5, 1) * clamp(0, 1 - var(--b) * 3, 1));
  transform: translate(-50%, calc((1 - var(--c)) * 24px));
  opacity: var(--c);
}
.cap-2 {
  --c: calc(clamp(0, var(--b) * 2.2 - 0.9, 1) * clamp(0, 1 - var(--v) * 3, 1));
  transform: translate(-50%, calc((1 - var(--c)) * 24px));
  opacity: var(--c);
}
.cap-3 {
  --c: clamp(0, var(--v) * 2.2 - 0.9, 1);
  transform: translate(-50%, calc((1 - var(--c)) * 24px));
  opacity: var(--c);
}

.cap-phone {
  display: none;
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
  opacity: clamp(0, 1 - var(--p) * 14, 1);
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
    --w: min(290px, 66vw, calc((100svh - 150px) * 0.48));
    aspect-ratio: 1 / 2.08;
    transform: translate3d(0, calc((1 - var(--ae)) * 52svh), 0)
      rotateX(calc((1 - var(--ae)) * 30deg)) scale(calc(0.8 + var(--ae) * 0.2));
  }
  .window,
  .lifts {
    display: none;
  }
  .phone {
    display: block;
    position: absolute;
    inset: 0;
  }
  /* On a phone: the same frame, its screen cross-fading to the vault, then to SFTP. */
  .phone-2 {
    opacity: clamp(0, var(--b) * 2.5 - 0.5, 1);
  }
  .phone-3 {
    opacity: clamp(0, var(--v) * 2.5 - 0.5, 1);
  }
  .chip {
    --x: 50% !important;
  }
  .c1 {
    --y: 12% !important;
  }
  .c2 {
    --y: 32% !important;
  }
  .c3 {
    --y: 52% !important;
  }
  .c4 {
    --y: 72% !important;
  }
  .c5 {
    --y: 90% !important;
  }
  .c6 {
    --y: 14% !important;
  }
  .c7 {
    --y: 38% !important;
  }
  .c8 {
    --y: 62% !important;
  }
  .c9 {
    --y: 86% !important;
  }
  .c10 {
    --y: 16% !important;
  }
  .c11 {
    --y: 40% !important;
  }
  .c12 {
    --y: 64% !important;
  }
  .c13 {
    --y: 86% !important;
  }
  .caption {
    font-size: 12px;
  }
  .cap-wide,
  .cue {
    display: none;
  }
  .cap-phone {
    display: inline;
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
  }
  .device {
    transform: none;
    animation: none;
  }
  .chip,
  .caption,
  .cue,
  .s2,
  .s3,
  .lifts {
    display: none;
  }
}
</style>
