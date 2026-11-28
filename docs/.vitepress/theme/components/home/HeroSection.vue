<!-- SPDX-License-Identifier: GPL-3.0-or-later -->
<script setup lang="ts">
/**
 * Hero: WebGL aurora, a headline whose last line a key decrypts once, a download button for the
 * visitor's platform, and the real app as a layered scene. Parts of the screenshot (the tab bar,
 * the snippet search and each snippet card) are lifted into their own depth layers, with status
 * chips pinned to the parts they talk about. The scene leans back while it scrolls into view and
 * tilts towards the pointer, so every layer moves by its own depth while staying anchored to the
 * same spot of the app; a soft glare follows the pointer across the glass.
 */
import {
  ArrowRight,
  BookOpen,
  Download,
  Lock,
  ShieldCheck,
  Sparkles,
  Waypoints,
} from '@lucide/vue';
import { withBase } from 'vitepress';
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';

import { REPO_URL } from '../../../site';
import { prefersReducedMotion } from '../../composables/motion';
import { OS_LABEL, usePlatform } from '../../composables/platform';
import KeyReveal from './KeyReveal.vue';
import ShaderBackdrop from './ShaderBackdrop.vue';

const platform = usePlatform();
const downloadLabel = computed(() => {
  const os = platform.value?.os;
  return os ? `Download for ${OS_LABEL[os]}` : 'Download Termwire';
});

const SHOT = '/screens/terminal.webp';
const W = 2000;
const H = 1250;

/** A region of the screenshot in pixels, as percentages of the image. */
function rect(x: number, y: number, w: number, h: number) {
  return {
    left: `${(x / W) * 100}%`,
    top: `${(y / H) * 100}%`,
    width: `${(w / W) * 100}%`,
    height: `${(h / H) * 100}%`,
  };
}

/**
 * The same region as a slice of the screenshot: the background is sized and positioned so the
 * slice shows exactly the pixels underneath it.
 */
function slice(x: number, y: number, w: number, h: number) {
  return {
    ...rect(x, y, w, h),
    backgroundImage: `url(${withBase(SHOT)})`,
    backgroundSize: `${(W / w) * 100}% ${(H / h) * 100}%`,
    backgroundPosition: `${w < W ? (x / (W - w)) * 100 : 0}% ${h < H ? (y / (H - h)) * 100 : 0}%`,
  };
}

/**
 * Lifted parts of the app, nearest last. Each one leaves a hole in the window painted in the
 * side panel's own colour, so tilting reveals a soft recess rather than a black gap or a
 * second copy of the slice.
 */
const lifted = [
  { key: 'search', x: 1573, y: 133, w: 411, h: 56, z: 22 },
  { key: 'card-1', x: 1573, y: 200, w: 411, h: 154, z: 64 },
  { key: 'card-2', x: 1573, y: 364, w: 411, h: 131, z: 48 },
  { key: 'card-3', x: 1573, y: 506, w: 411, h: 131, z: 34 },
];
const holes = lifted
  .filter((l) => l.key !== 'search')
  .map((l) => ({ key: l.key, style: rect(l.x, l.y, l.w, l.h) }));
const layers = [
  { key: 'tabs', cls: 'tabs', style: { ...slice(0, 0, W, 66), transform: 'translateZ(40px)' } },
  ...lifted.map((l) => ({
    key: l.key,
    cls: l.key === 'search' ? 'field' : 'card',
    style: {
      ...slice(l.x, l.y, l.w, l.h),
      transform: `translateZ(${l.z}px)`,
    },
  })),
];

/** Chips pinned to the part of the app they describe, at increasing depth. */
const chips = [
  { icon: Lock, title: 'Vault unlocked', sub: 'XChaCha20-Poly1305', cls: 'c1' },
  { icon: ShieldCheck, title: 'Host key verified', sub: 'mlkem768x25519-sha256', cls: 'c2' },
  { icon: Sparkles, title: 'Agent request approved', sub: 'Claude Code · run_command', cls: 'c3' },
  { icon: Waypoints, title: 'Synced via Syncthing', sub: 'ciphertext only', cls: 'c4' },
];

/*
 * Motion. Two inputs feed one transform: how far the stage is from its resting place in the
 * viewport (it leans back and sits a little smaller until it scrolls up), and the pointer (the
 * scene turns towards it). Both are eased towards their targets every frame, so the scene glides
 * instead of snapping, and the loop stops as soon as it settles.
 */
const wrap = ref<HTMLElement | null>(null);
const motion = ref({ rx: 0, ry: 0, lean: 0, gx: 50, gy: 30, glare: 0 });
const target = { x: 0, y: 0, lean: 0, active: false };
const current = { x: 0, y: 0, lean: 0, glare: 0 };
let frame = 0;

function measureLean() {
  const el = wrap.value;
  if (!el) return;
  const vh = window.innerHeight;
  const top = el.getBoundingClientRect().top;
  // Fully leaned while the stage's top is low in the viewport, flat once it nears the top.
  target.lean = Math.min(1, Math.max(0, (top - vh * 0.1) / (vh * 0.6)));
}

function tick() {
  frame = 0;
  const k = 0.12;
  current.x += (target.x - current.x) * k;
  current.y += (target.y - current.y) * k;
  current.lean += (target.lean - current.lean) * k;
  current.glare += ((target.active ? 1 : 0) - current.glare) * k;
  motion.value = {
    rx: -current.y * 8 + current.lean * 14,
    ry: current.x * 10,
    lean: current.lean,
    gx: 50 + current.x * 90,
    gy: 30 + current.y * 90,
    glare: current.glare,
  };
  const settled =
    Math.abs(target.x - current.x) < 0.001 &&
    Math.abs(target.y - current.y) < 0.001 &&
    Math.abs(target.lean - current.lean) < 0.001 &&
    Math.abs((target.active ? 1 : 0) - current.glare) < 0.005;
  if (!settled) frame = requestAnimationFrame(tick);
}
const kick = () => {
  if (!frame) frame = requestAnimationFrame(tick);
};

function onPointer(e: PointerEvent) {
  if (e.pointerType !== 'mouse') return;
  target.x = e.clientX / window.innerWidth - 0.5;
  target.y = e.clientY / window.innerHeight - 0.5;
  target.active = true;
  kick();
}
function onLeave() {
  target.x = 0;
  target.y = 0;
  target.active = false;
  kick();
}
function onScroll() {
  measureLean();
  kick();
}

const sceneStyle = computed(() => {
  const m = motion.value;
  return {
    transform:
      `translateY(${(m.lean * 28).toFixed(1)}px) rotateX(${m.rx.toFixed(2)}deg) ` +
      `rotateY(${m.ry.toFixed(2)}deg) scale(${(1 - m.lean * 0.06).toFixed(3)})`,
    '--gx': `${m.gx.toFixed(1)}%`,
    '--gy': `${m.gy.toFixed(1)}%`,
    '--glare': m.glare.toFixed(3),
  };
});

onMounted(() => {
  if (prefersReducedMotion()) return;
  measureLean();
  current.lean = target.lean;
  tick();
  window.addEventListener('pointermove', onPointer, { passive: true });
  document.documentElement.addEventListener('pointerleave', onLeave);
  window.addEventListener('blur', onLeave);
  window.addEventListener('scroll', onScroll, { passive: true });
  window.addEventListener('resize', onScroll, { passive: true });
});
onBeforeUnmount(() => {
  window.removeEventListener('pointermove', onPointer);
  document.documentElement.removeEventListener('pointerleave', onLeave);
  window.removeEventListener('blur', onLeave);
  window.removeEventListener('scroll', onScroll);
  window.removeEventListener('resize', onScroll);
  cancelAnimationFrame(frame);
});

const words = ['Your', 'servers.', 'Your', 'keys.'];
</script>

<template>
  <section class="hero">
    <ShaderBackdrop />
    <div class="grid-floor" aria-hidden="true" />

    <div class="hero-copy container">
      <h1 class="display headline">
        <span class="line">
          <span v-for="(w, i) in words" :key="i" class="word" :style="{ '--i': i }"
            >{{ w }}&nbsp;</span
          >
        </span>
        <span class="line serif accent-line">
          <KeyReveal text="Nobody else’s." :delay="700" :duration="1300" />
        </span>
      </h1>

      <p class="lede sub" v-reveal="300">
        A serverless SSH, SFTP, Mosh, Telnet and serial client for every device. An end-to-end
        encrypted vault, no account, no telemetry — and sync only through storage you own.
      </p>

      <div class="ctas" v-reveal="420">
        <a v-magnetic="0.25" :href="withBase('/download')" class="btn btn-primary btn-lg">
          <Download aria-hidden="true" />
          <span>{{ downloadLabel }}</span>
        </a>
        <a v-magnetic="0.25" :href="withBase('/guide/')" class="btn btn-lg">
          <BookOpen aria-hidden="true" />
          Read the docs
          <ArrowRight class="btn-arrow" aria-hidden="true" />
        </a>
      </div>
      <p class="platforms" v-reveal="520">
        Windows, macOS, Linux, iOS and Android.
        <a :href="REPO_URL" target="_blank" rel="noreferrer">Open source under GPL-3.0.</a>
      </p>
    </div>

    <div ref="wrap" class="stage-wrap">
      <div class="scene">
        <div class="stage" :style="sceneStyle">
          <div class="halo" aria-hidden="true" />
          <div class="shot">
            <img
              :src="withBase(SHOT)"
              alt="Termwire with a terminal session in the see-through Pulse theme and the snippets side panel open"
              width="2000"
              height="1250"
              fetchpriority="high"
            />
            <div v-for="h in holes" :key="h.key" class="hole" :style="h.style" aria-hidden="true" />
            <div
              v-for="l in layers"
              :key="l.key"
              class="layer"
              :class="l.cls"
              :style="l.style"
              aria-hidden="true"
            />
            <div class="glare" aria-hidden="true" />
          </div>
          <div v-for="c in chips" :key="c.title" class="chip" :class="c.cls" aria-hidden="true">
            <span class="chip-icon"><component :is="c.icon" :size="16" /></span>
            <span class="chip-text">
              <strong>{{ c.title }}</strong>
              <span class="mono">{{ c.sub }}</span>
            </span>
          </div>
        </div>
      </div>
    </div>
  </section>
</template>

<style scoped>
.hero {
  position: relative;
  padding-top: calc(var(--nav-h) + 72px);
  isolation: isolate;
}
.hero :deep(.backdrop) {
  z-index: -2;
  height: 115vh;
}
.grid-floor {
  position: absolute;
  inset: 0 0 auto;
  height: 110vh;
  z-index: -1;
  background-image:
    linear-gradient(var(--border) 1px, transparent 1px),
    linear-gradient(90deg, var(--border) 1px, transparent 1px);
  background-size: 64px 64px;
  mask-image: radial-gradient(60% 50% at 50% 30%, #000, transparent 75%);
  -webkit-mask-image: radial-gradient(60% 50% at 50% 30%, #000, transparent 75%);
  opacity: 0.5;
}
.hero-copy {
  display: flex;
  flex-direction: column;
  align-items: center;
  text-align: center;
}
.headline {
  margin-top: 0;
  font-size: clamp(48px, 8.6vw, 128px);
  line-height: 0.95;
}
.line {
  display: block;
}
.word {
  display: inline-block;
  animation: word-in 0.9s var(--ease-out) both;
  animation-delay: calc(var(--i) * 70ms + 80ms);
}
@keyframes word-in {
  from {
    opacity: 0;
    transform: translateY(0.25em);
  }
}
.accent-line {
  font-size: 1.08em;
  line-height: 1.05;
  padding: 0 0.08em 0.1em;
}
.sub {
  max-width: 640px;
  margin-top: 26px;
}
.ctas {
  display: flex;
  flex-wrap: wrap;
  justify-content: center;
  gap: 12px;
  margin-top: 36px;
}
.platforms {
  margin-top: 20px;
  font-size: 14px;
  color: var(--text-3);
}
.platforms a {
  color: var(--text-2);
  text-decoration: underline;
  text-decoration-color: var(--border-strong);
  text-underline-offset: 3px;
  transition: color 0.2s;
}
.platforms a:hover {
  color: var(--text);
}

.stage-wrap {
  position: relative;
  max-width: 1180px;
  margin: 72px auto 0;
  padding: 0 var(--gutter);
  animation: stage-in 1.2s var(--ease-out) 0.35s both;
}
@keyframes stage-in {
  from {
    opacity: 0;
    transform: translateY(40px);
  }
}
.scene {
  perspective: 2200px;
  perspective-origin: 50% 20%;
}
.stage {
  position: relative;
  transform-style: preserve-3d;
  transform-origin: 50% 100%;
  will-change: transform;
}
.halo {
  position: absolute;
  inset: 6% 4% -4%;
  border-radius: 40px;
  background: conic-gradient(
    from 180deg at 50% 50%,
    rgb(var(--glow-1)),
    rgb(var(--glow-2)),
    rgb(var(--glow-3)),
    rgb(var(--glow-1))
  );
  filter: blur(70px);
  opacity: 0.45;
  transform: translateZ(-160px) scale(1.12);
}
.shot {
  position: relative;
  transform-style: preserve-3d;
  border-radius: 14px;
  box-shadow:
    0 0 0 1px rgb(255 255 255 / 0.1),
    var(--shadow-lg);
}
.shot img {
  display: block;
  width: 100%;
  height: auto;
  border-radius: 14px;
  background: #0d0c12;
}
/*
 * Where a part was lifted, the window keeps a recess in the side panel's colour (sampled from
 * the screenshot), lightly inset so the depth reads without a hard black edge.
 */
.hole,
.card,
.field {
  /* The app's card radius at the screenshot's displayed scale. */
  border-radius: clamp(3px, 0.6vw, 7px);
}
.hole {
  position: absolute;
  background: rgb(9 10 16);
  box-shadow: inset 0 2px 10px rgb(0 0 0 / 0.45);
  transform: translateZ(1px);
  pointer-events: none;
}
.layer {
  position: absolute;
  background-repeat: no-repeat;
  pointer-events: none;
}
.tabs {
  border-radius: 14px 14px 0 0;
  box-shadow: 0 14px 30px -14px rgb(0 0 0 / 0.6);
}
.field {
  box-shadow: 0 10px 24px -12px rgb(0 0 0 / 0.6);
}
.card {
  box-shadow:
    0 0 0 1px rgb(255 255 255 / 0.08),
    0 18px 40px -14px rgb(0 0 0 / 0.7);
}
/* A soft highlight that follows the pointer across the glass, above the window, below the chips. */
.glare {
  position: absolute;
  inset: 0;
  border-radius: inherit;
  pointer-events: none;
  background: radial-gradient(
    40% 55% at var(--gx, 50%) var(--gy, 30%),
    rgb(255 255 255 / 0.09),
    transparent 70%
  );
  opacity: var(--glare, 0);
  transform: translateZ(80px);
  mix-blend-mode: screen;
}

.chip {
  position: absolute;
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 10px 14px 10px 10px;
  border-radius: 14px;
  border: 1px solid var(--border);
  background: color-mix(in oklab, var(--bg-elev) 92%, transparent);
  box-shadow: var(--shadow-md);
  font-size: 13px;
  white-space: nowrap;
}
.chip-icon {
  display: grid;
  place-items: center;
  width: 32px;
  height: 32px;
  border-radius: 10px;
  background: var(--accent-soft);
  color: var(--accent);
}
.chip-text {
  display: grid;
  line-height: 1.3;
}
.chip-text strong {
  font-weight: 600;
  color: var(--text);
}
.chip-text .mono {
  font-size: 12px;
  color: var(--text-3);
}
/* Each chip sits next to what it describes. */
.c1 {
  /* the welcome banner: the vault was unlocked to connect */
  left: -3%;
  top: 14%;
  transform: translateZ(90px);
}
.c2 {
  /* the "router" tab */
  left: 23%;
  top: -3%;
  transform: translateZ(120px);
}
.c3 {
  /* below the snippets */
  right: -3%;
  top: 56%;
  transform: translateZ(110px);
}
.c4 {
  /* below the prompt, where the session's history would sync from */
  left: 6%;
  top: 66%;
  transform: translateZ(80px);
}
.c3 .chip-icon {
  color: rgb(var(--glow-3));
  background: rgb(var(--glow-3) / 0.14);
}
.c4 .chip-icon {
  color: var(--accent-2);
  background: rgb(var(--glow-2) / 0.16);
}
@media (max-width: 900px) {
  .chip {
    display: none;
  }
  .stage-wrap {
    margin-top: 56px;
  }
  .shot,
  .shot img {
    border-radius: 10px;
  }
  .tabs {
    border-radius: 10px 10px 0 0;
  }
}
@media (prefers-reduced-motion: reduce) {
  .stage-wrap {
    animation: none;
  }
}
</style>
