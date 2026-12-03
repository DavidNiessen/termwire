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
 * Progress comes from the scroll engine as `--p` and every effect is CSS `calc()` on transform
 * and opacity. The pointer adds a small tilt (`--tx`/`--ty`) and moves a glare. Phones get a
 * phone instead of a desktop window. With reduced motion the scene is a static, upright
 * composition in normal flow.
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
import { prefersReducedMotion } from '../../composables/motion';
import { OS_LABEL, usePlatform } from '../../composables/platform';
import { useScene } from '../../composables/scroll';
import Live from '../Live.vue';
import PhoneMockup from '../PhoneMockup.vue';
import AcceptLine from './AcceptLine.vue';
import DecryptLine from './DecryptLine.vue';
import LIFTS from './heroLifts.json';
import ShaderBackdrop from './ShaderBackdrop.vue';
import StreamText from './StreamText.vue';
import { useTypist } from './useTypist';

const platform = usePlatform();
const downloadLabel = computed(() => {
  const os = platform.value?.os;
  return os ? `Download for ${OS_LABEL[os]}` : 'Download Termwire';
});

const root = ref<HTMLElement | null>(null);
/*
 * Which act the scene is in (the thresholds are the middles of the --b and --v cross-fades
 * below). The words beneath the window follow it: the board flips, the detail is rewritten.
 */
const act = ref(1);
const prevAct = ref(0);
const current = computed(() => ACTS[act.value - 1] ?? ACTS[0]!);
useScene(root, {
  mode: 'pin',
  rest: 0,
  onProgress: (p, el) => {
    // The copy has faded out by p 0.1 (see .plx). Taking it out of rendering after that keeps
    // its few hundred animated letters from being restyled on every frame of the scene.
    el.classList.toggle('copy-gone', p > 0.13);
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
          <span class="line plx" style="--k: 1">
            <AcceptLine :text="HEADLINE" :start="820" :step="24" />
          </span>
          <span class="line serif accent-line plx" style="--k: 0.78">
            <DecryptLine text="in one encrypted app." :delay="decryptAt" :duration="1200" />
          </span>
        </h1>
        <div class="plx" style="--k: 0.56">
          <p class="lede sub">
            <StreamText :source="LEDE" :start="1180" :step="26" />
          </p>
        </div>
        <div class="plx" style="--k: 0.4">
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
        <div class="plx" style="--k: 0.28">
          <p class="platforms" v-reveal="1350">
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
        <div class="acts">
          <!-- Its own render: the typing below must not re-render the whole hero. -->
          <Live>
            <div class="act" :class="{ typing: busy }">
              <div class="act-head">
                <p class="act-kicker">
                  <span class="mono act-count">0{{ act }} / 03</span>
                  <span class="act-bars" aria-hidden="true">
                    <i v-for="n in 3" :key="n" :style="{ '--f': `var(--f${n})` }" />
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
 * Timeline (p = pin progress):
 *   --a  0 → 1 over p 0 … 0.4     the copy leaves, the window stands up and grows (terminal)
 *   --ae           the same, eased out
 *   --b  0 → 1 over p 0.44 … 0.6  the editor takes over
 *   --v  0 → 1 over p 0.68 … 0.84 the vault's home view takes over
 */
.hero {
  --p: 0;
  --tx: 0;
  --ty: 0;
  --a: clamp(0, var(--p) * 2.5, 1);
  --ae: calc(var(--a) * (2 - var(--a)));
  --b: clamp(0, (var(--p) - 0.44) * 6.25, 1);
  --v: clamp(0, (var(--p) - 0.68) * 6.25, 1);
  /* Once the window has landed it rises a little to make room for the act's words beneath it. */
  --settle: clamp(0, (var(--a) - 0.6) * 2.5, 1);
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
  --w: min(1100px, 86vw, calc((100svh - 330px) * 1.6));
  position: relative;
  width: var(--w);
  aspect-ratio: 16 / 10;
  transform-style: preserve-3d;
  /* Act one: from leaning back low in the viewport to upright and centred. */
  transform: translate3d(0, calc((1 - var(--ae)) * 68svh + 2svh - var(--settle) * 9svh), 0)
    rotateX(calc((1 - var(--ae)) * 38deg + var(--ty) * 1deg))
    rotateY(calc(var(--tx) * 1deg * (0.4 + var(--ae) * 0.6))) scale(calc(0.74 + var(--ae) * 0.26));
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
/* The editor, then the vault view, cross-fade in beneath the parts that change over. */
.s2 {
  opacity: clamp(0, (var(--b) - 0.3) * 3, 1);
}
.s3 {
  opacity: clamp(0, (var(--v) - 0.3) * 3, 1);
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
  transform: translate3d(
    calc(var(--tx) * var(--z) * -0.04px),
    calc((var(--mid) - var(--p)) * var(--z) * 0.5px),
    calc(var(--z) * (0.35 + var(--a) * 0.65) * 1px + var(--rise, 0px))
  );
}
/* Each act's parts lift off (--rise grows, they fade) and the next act's drop in (--rise shrinks). */
.lift-1 {
  --mid: 0.3;
  --rise: calc(clamp(0, var(--b) * 2, 1) * 180px);
  opacity: clamp(0, 1 - var(--b) * 2.4, 1);
}
.lift-2 {
  --mid: 0.62;
  --in: clamp(0, (var(--b) - 0.35) * 2.2, 1);
  --out: clamp(0, var(--v) * 2, 1);
  --rise: calc((1 - var(--in)) * 180px + var(--out) * 180px);
  opacity: calc(var(--in) * clamp(0, 1 - var(--v) * 2.4, 1));
}
.lift-3 {
  --mid: 0.9;
  --in: clamp(0, (var(--v) - 0.35) * 2.2, 1);
  --rise: calc((1 - var(--in)) * 180px);
  opacity: var(--in);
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
/* Each act's chips arrive with it (the first as the window rises) and leave with the next. */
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
  --s: clamp(0, (var(--a) - 0.72) * 5, 1);
  --f1: var(--s);
  --f2: var(--b);
  --f3: var(--v);
  position: absolute;
  left: 50%;
  bottom: clamp(14px, 3.5svh, 40px);
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 0.85fr);
  align-items: end;
  column-gap: 48px;
  width: min(1100px, 86vw);
  transform: translate3d(-50%, calc((1 - var(--s)) * 20px), 0);
  opacity: clamp(0, var(--s) * 1.5, 1);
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
  transform: scaleX(var(--f));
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
  transform: translate3d(0, calc((1 - var(--s)) * 16px), 0);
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
  /* On a phone: the same frame, its screen cross-fading to the editor, then to the vault. */
  .phone-2 {
    opacity: clamp(0, var(--b) * 2.5 - 0.5, 1);
  }
  .phone-3 {
    opacity: clamp(0, var(--v) * 2.5 - 0.5, 1);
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
  .acts,
  .lift-2,
  .lift-3 {
    display: none;
  }
}
</style>
