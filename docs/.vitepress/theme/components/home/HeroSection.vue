<!-- SPDX-License-Identifier: GPL-3.0-or-later -->
<script setup lang="ts">
/**
 * The opening shot. A pinned, scroll-scrubbed scene in two acts:
 *
 * 1. The headline (whose last line a key decrypts) sits over the WebGL aurora, with the real
 *    app leaning back below it like a screen on a desk. Scrolling lifts the copy away while the
 *    window rises, stands upright and grows to fill the stage; glass status chips fly out of it
 *    to the parts of the app they describe.
 * 2. Held full-size, the terminal hands over to a four-server workspace and the chips drift off,
 *    then the section scrolls away.
 *
 * Progress comes from the scroll engine as `--p` and every effect is CSS `calc()` on transform
 * and opacity. The pointer adds a small tilt (`--tx`/`--ty`) and moves a glare. Phones get a
 * phone instead of a desktop window. With reduced motion the scene is a static, upright
 * composition in normal flow.
 */
import {
  ArrowDown,
  ArrowRight,
  BookOpen,
  Download,
  LayoutGrid,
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

/**
 * Chips: where each one rests on the window (percent of its box), how far it flies out in act
 * two (percent of the window), its depth, and when in act one it appears.
 */
const chips = [
  {
    icon: Lock,
    title: 'Vault unlocked',
    sub: 'XChaCha20-Poly1305',
    x: 4,
    y: 22,
    dx: -18,
    dy: -10,
    z: 120,
    d: 0.25,
    tone: 'iris',
  },
  {
    icon: ShieldCheck,
    title: 'Host key verified',
    sub: 'mlkem768x25519-sha256',
    x: 30,
    y: 3,
    dx: -6,
    dy: -24,
    z: 160,
    d: 0.35,
    tone: 'mint',
  },
  {
    icon: Sparkles,
    title: 'Agent request approved',
    sub: 'Claude Code · run_command',
    x: 94,
    y: 58,
    dx: 18,
    dy: 6,
    z: 140,
    d: 0.45,
    tone: 'rose',
  },
  {
    icon: Waypoints,
    title: 'Synced via Syncthing',
    sub: 'ciphertext only',
    x: 12,
    y: 80,
    dx: -14,
    dy: 18,
    z: 100,
    d: 0.55,
    tone: 'cyan',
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
  <section ref="root" class="hero" data-rail="Start">
    <div class="pin">
      <ShaderBackdrop />
      <div class="floor" aria-hidden="true" />

      <div class="copy container">
        <p class="kicker" v-reveal="0">
          <span class="pulse" aria-hidden="true" />
          Open source · No account · No cloud
        </p>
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
          encrypted vault, no telemetry — and sync only through storage you own.
        </p>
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
        <p class="platforms" v-reveal="520">
          Windows, macOS, Linux, iOS and Android.
          <a :href="REPO_URL" target="_blank" rel="noreferrer">GPL-3.0 on GitHub.</a>
        </p>
      </div>

      <div class="stage" aria-label="The Termwire app">
        <div class="device">
          <div class="halo" aria-hidden="true" />
          <div class="window">
            <div class="window-bar" aria-hidden="true">
              <span /><span /><span />
              <span class="window-title">Termwire</span>
            </div>
            <div class="screens">
              <img
                class="screen s1"
                :src="withBase('/screens/terminal.webp')"
                alt="A terminal session in Termwire's see-through theme, with the snippets side panel"
                width="2000"
                height="1250"
                fetchpriority="high"
              />
              <img
                class="screen s2"
                :src="withBase('/screens/workspace.webp')"
                alt="Four servers side by side in one workspace"
                width="2000"
                height="1250"
                loading="lazy"
              />
            </div>
            <div class="glare" aria-hidden="true" />
          </div>
          <PhoneMockup class="phone" shot="phone-terminal" :lazy="false" alt="" />
          <div
            v-for="(c, i) in chips"
            :key="c.title"
            class="chip"
            :class="[`tone-${c.tone}`, `c${i + 1}`]"
            :style="{
              '--x': `${c.x}%`,
              '--y': `${c.y}%`,
              '--dx': c.dx,
              '--dy': c.dy,
              '--z': `${c.z}px`,
              '--d': c.d,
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
        <p class="caption" aria-hidden="true">
          <LayoutGrid :size="16" />
          <span class="cap-wide">One keystroke, four servers. This is the real app.</span>
          <span class="cap-phone">Your servers, in your pocket. The real app.</span>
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
 *   --a  0 → 1 over p 0 … 0.5    act one: copy leaves, the window stands up and grows
 *   --ae          the same, eased out
 *   --b  0 → 1 over p 0.55 … 0.9 act two: workspace takes over, chips drift away
 */
.hero {
  --p: 0;
  --tx: 0;
  --ty: 0;
  --a: clamp(0, var(--p) * 2, 1);
  --ae: calc(var(--a) * (2 - var(--a)));
  --b: clamp(0, (var(--p) - 0.55) * 2.86, 1);
  position: relative;
  height: 280vh;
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
  transform: translate3d(0, calc(var(--ae) * -22vh), 0) scale(calc(1 - var(--ae) * 0.1));
  opacity: clamp(0, 1 - var(--a) * 3.4, 1);
  will-change: transform, opacity;
}
.kicker {
  display: inline-flex;
  align-items: center;
  gap: 10px;
  margin-bottom: 26px;
  padding: 7px 14px 7px 12px;
  border-radius: 999px;
  border: 1px solid var(--border);
  background: color-mix(in oklab, var(--bg) 55%, transparent);
  backdrop-filter: blur(14px);
  -webkit-backdrop-filter: blur(14px);
  font-size: 13px;
  font-weight: 560;
  color: var(--text-2);
}
.pulse {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: var(--ok);
  box-shadow: 0 0 0 0 color-mix(in oklab, var(--ok) 60%, transparent);
  animation: pulse 2.2s var(--ease-out) infinite;
}
@keyframes pulse {
  70% {
    box-shadow: 0 0 0 10px transparent;
  }
  100% {
    box-shadow: 0 0 0 0 transparent;
  }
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
  background: color-mix(in oklab, var(--bg) 40%, transparent);
  backdrop-filter: blur(14px);
  -webkit-backdrop-filter: blur(14px);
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
  --w: min(1160px, 90vw, calc((100svh - 200px) * 1.54));
  position: relative;
  width: var(--w);
  aspect-ratio: 16 / 10.4;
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
    from calc(var(--p) * 360deg) at 50% 50%,
    rgb(var(--glow-1)),
    rgb(var(--glow-2)),
    rgb(var(--glow-3)),
    rgb(var(--glow-1))
  );
  filter: blur(80px);
  opacity: calc(0.38 + var(--a) * 0.2);
  transform: translateZ(-200px) scale(1.15);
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
.window-bar {
  display: flex;
  align-items: center;
  gap: 7px;
  height: 30px;
  flex: none;
  padding: 0 12px;
  background: linear-gradient(180deg, rgb(255 255 255 / 0.06), rgb(255 255 255 / 0.02));
  border-bottom: 1px solid rgb(255 255 255 / 0.06);
}
.window-bar > span:not(.window-title) {
  width: 11px;
  height: 11px;
  border-radius: 50%;
  background: rgb(255 255 255 / 0.16);
}
.window-bar > span:nth-child(1) {
  background: #ff5f57;
}
.window-bar > span:nth-child(2) {
  background: #febc2e;
}
.window-bar > span:nth-child(3) {
  background: #28c840;
}
.window-title {
  margin-left: auto;
  margin-right: auto;
  transform: translateX(-24px);
  font-size: 12px;
  font-weight: 560;
  color: rgb(255 255 255 / 0.5);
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
/* Act two: the workspace wipes in from the right with a soft edge. */
.s2 {
  --w2: calc(var(--b) * 140% - 20%);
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

/* Chips appear one by one in act one, then drift outwards and fade in act two. */
.chip {
  --in: clamp(0, (var(--a) - var(--d)) * 5, 1);
  position: absolute;
  left: var(--x);
  top: var(--y);
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 9px 14px 9px 9px;
  border-radius: 16px;
  border: 1px solid rgb(255 255 255 / 0.14);
  background: rgb(18 16 28 / 0.62);
  backdrop-filter: blur(16px) saturate(1.4);
  -webkit-backdrop-filter: blur(16px) saturate(1.4);
  box-shadow:
    inset 0 1px 0 rgb(255 255 255 / 0.1),
    0 20px 50px -18px rgb(0 0 0 / 0.8);
  color: #f3f2f8;
  font-size: 13px;
  white-space: nowrap;
  transform: translate(-50%, -50%)
    translate3d(
      calc(var(--dx) * var(--b) * 1vw),
      calc(var(--dy) * var(--b) * 1vh + (1 - var(--in)) * 24px),
      calc(var(--z) * var(--in))
    )
    scale(calc(0.7 + var(--in) * 0.3));
  opacity: calc(var(--in) * (1 - var(--b) * 1.3));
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
  backdrop-filter: blur(14px);
  -webkit-backdrop-filter: blur(14px);
  font-size: 14px;
  font-weight: 560;
  color: var(--text-2);
  white-space: nowrap;
  transform: translate(-50%, calc((1 - var(--b)) * 30px));
  opacity: clamp(0, var(--b) * 2 - 0.4, 1);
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
@media (max-height: 860px) {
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
    height: 230vh;
  }
  .device {
    --w: min(300px, 70vw, calc((100svh - 140px) * 0.5));
    aspect-ratio: 390 / 820;
    transform: translate3d(0, calc((1 - var(--ae)) * 52svh), 0)
      rotateX(calc((1 - var(--ae)) * 30deg)) scale(calc(0.8 + var(--ae) * 0.2));
  }
  .window {
    display: none;
  }
  .phone {
    display: block;
    position: absolute;
    inset: 0;
  }
  .chip {
    --x: 50% !important;
  }
  .c1 {
    --y: 14% !important;
  }
  .c2 {
    --y: 34% !important;
  }
  .c3 {
    --y: 66% !important;
  }
  .c4 {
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
  .kicker {
    font-size: 12px;
    margin-bottom: 18px;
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
  .copy {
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
  .s2 {
    display: none;
  }
}
</style>
