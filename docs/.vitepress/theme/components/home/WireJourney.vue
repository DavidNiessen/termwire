<!-- SPDX-License-Identifier: GPL-3.0-or-later -->
<script setup lang="ts">
/**
 * "Follow the wire": one SSH connection, end to end, as a scroll-driven journey.
 *
 * Wide screens pin the section and turn vertical scrolling into a horizontal ride along six
 * checkpoints. A wire runs through all of them and draws itself up to the middle of the
 * viewport, where a glowing packet travels; each checkpoint comes alive (its little UI plays)
 * the moment the packet reaches it. Narrow screens stack the checkpoints along a vertical wire
 * that fills as they scroll past. With reduced motion everything is shown, lit, in a grid.
 *
 * Geometry (node positions, the path and a length lookup table) is measured on resize; per frame
 * the engine only maps progress to a translate, a dash offset and a packet position.
 */
import {
  ArrowRightLeft,
  CircleCheck,
  Fingerprint,
  KeyRound,
  LockOpen,
  Route,
  TerminalSquare,
} from '@lucide/vue';
import { nextTick, onBeforeUnmount, onMounted, ref } from 'vue';

import { prefersReducedMotion } from '../../composables/motion';
import { addScene, refreshScenes } from '../../composables/scroll';

const STAGES = [
  {
    key: 'type',
    icon: TerminalSquare,
    label: 'You type',
    title: 'One command.',
    text: 'Pick a host from the vault, or just type ssh like you always have. The omnibox understands both.',
  },
  {
    key: 'vault',
    icon: LockOpen,
    label: 'The vault opens',
    title: 'The key never surfaces.',
    text: 'Your private key is unsealed inside the Rust core and used there. The interface only ever holds an opaque handle.',
  },
  {
    key: 'jump',
    icon: Route,
    label: 'Through the bastion',
    title: 'Hop by verified hop.',
    text: 'ProxyJump chains, HTTP CONNECT and SOCKS5. Every hop is authenticated and its host key checked on its own.',
  },
  {
    key: 'kex',
    icon: ArrowRightLeft,
    label: 'Key exchange',
    title: 'Quantum-resistant by default.',
    text: 'Hybrid ML-KEM + X25519 is offered first, so traffic recorded today stays sealed tomorrow. Legacy algorithms stay off.',
  },
  {
    key: 'hostkey',
    icon: Fingerprint,
    label: 'Host key',
    title: 'No blind trust.',
    text: 'The server proves who it is against known_hosts. A changed key stops the connection cold — no click-through.',
  },
  {
    key: 'done',
    icon: CircleCheck,
    label: 'Connected',
    title: 'You’re in. Nobody else is.',
    text: 'An encrypted session, an optional sealed log, and not a single byte of it passed through a server of ours.',
  },
] as const;

const root = ref<HTMLElement | null>(null);
const track = ref<HTMLElement | null>(null);
const path = ref<SVGPathElement | null>(null);
const packet = ref<SVGGElement | null>(null);
const stageEls = ref<HTMLElement[]>([]);
const d = ref('');
const svgSize = ref({ w: 0, h: 0 });

let mq: MediaQueryList | null = null;
let removers: (() => void)[] = [];
let resize: ResizeObserver | null = null;

/* Horizontal geometry, measured on resize. */
let nodes: number[] = [];
let dist = 0;
let total = 0;
/** Arc length at evenly spaced x positions, to find how much wire lies left of any x. */
let lut: { x: number; len: number }[] = [];
const WIRE_Y = 44;

function buildPath() {
  const t = track.value;
  if (!t) return;
  const tr = t.getBoundingClientRect();
  nodes = stageEls.value.map((el) => {
    const r = el.getBoundingClientRect();
    return r.left - tr.left + 34;
  });
  const w = t.scrollWidth;
  svgSize.value = { w, h: 120 };
  // From off-screen left, through every node, with a gentle swing between them.
  const pts = [-200, ...nodes, w + 200];
  let s = `M ${pts[0]} ${WIRE_Y}`;
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1] ?? 0;
    const b = pts[i] ?? 0;
    const mid = (a + b) / 2;
    const sway = i % 2 ? 30 : -18;
    s += ` C ${mid} ${WIRE_Y + sway}, ${mid} ${WIRE_Y + sway}, ${b} ${WIRE_Y}`;
  }
  d.value = s;
  void nextTick(() => {
    const p = path.value;
    if (!p) return;
    total = p.getTotalLength();
    lut = [];
    const n = 400;
    for (let i = 0; i <= n; i++) {
      const len = (total * i) / n;
      lut.push({ x: p.getPointAtLength(len).x, len });
    }
    p.style.strokeDasharray = `${total}`;
    // End with the packet just past the last checkpoint, its card in the middle of the screen.
    dist = Math.max(0, (nodes.at(-1) ?? w) + 80 - window.innerWidth * 0.42);
    root.value?.style.setProperty('--dist', `${dist}px`);
    refreshScenes();
  });
}

function lengthAt(x: number): number {
  if (!lut.length) return 0;
  let lo = 0;
  let hi = lut.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if ((lut[mid]?.x ?? 0) < x) lo = mid + 1;
    else hi = mid;
  }
  return lut[lo]?.len ?? 0;
}

function onHorizontal(p: number) {
  const el = path.value;
  if (!el || !total) return;
  // The packet rides at 42% of the viewport width, in track coordinates.
  const head = p * dist + window.innerWidth * 0.42 - (track.value?.offsetLeft ?? 0);
  const len = lengthAt(head);
  el.style.strokeDashoffset = `${total - len}`;
  const pt = el.getPointAtLength(len);
  packet.value?.setAttribute('transform', `translate(${pt.x.toFixed(1)} ${pt.y.toFixed(1)})`);
  stageEls.value.forEach((s, i) => {
    const on = head >= (nodes[i] ?? Infinity) - 4;
    if ((s.dataset.on === '1') !== on) s.dataset.on = on ? '1' : '0';
  });
}

function teardown() {
  removers.forEach((r) => r());
  removers = [];
}

function setup() {
  teardown();
  const el = root.value;
  if (!el) return;
  if (prefersReducedMotion()) {
    stageEls.value.forEach((s) => (s.dataset.on = '1'));
    return;
  }
  if (mq?.matches) {
    buildPath();
    removers.push(addScene(el, { mode: 'pin', rest: 1, onProgress: onHorizontal }));
  } else {
    // Vertical: the wire fills with the list; each stage lights up as it crosses 60%.
    const list = el.querySelector<HTMLElement>('.stages');
    if (list) removers.push(addScene(list, { mode: 'line', enterEnd: 0.6, prop: '--fill' }));
    stageEls.value.forEach((s) => {
      removers.push(
        addScene(s, {
          mode: 'enter',
          enterEnd: 0.45,
          prop: '--in',
          onProgress: (p) => {
            const on = p > 0.6;
            if ((s.dataset.on === '1') !== on) s.dataset.on = on ? '1' : '0';
          },
        }),
      );
    });
  }
}

onMounted(() => {
  mq = window.matchMedia('(min-width: 900px)');
  mq.addEventListener('change', setup);
  setup();
  resize = new ResizeObserver(() => {
    if (mq?.matches && !prefersReducedMotion()) buildPath();
  });
  if (track.value) resize.observe(track.value);
});
onBeforeUnmount(() => {
  teardown();
  mq?.removeEventListener('change', setup);
  resize?.disconnect();
});

/* Deterministic hex for the key-exchange visual (a seeded xorshift, same on server and client). */
let seed = 0x9e3779b9;
const nibble = () => {
  seed ^= seed << 13;
  seed ^= seed >>> 17;
  seed ^= seed << 5;
  return ((seed >>> 0) % 16).toString(16);
};
const hex = Array.from({ length: 6 }, () => Array.from({ length: 24 }, nibble).join(''));
</script>

<template>
  <section ref="root" class="wire" data-rail="The wire" aria-labelledby="wire-title">
    <div class="pin">
      <header class="head container">
        <p class="eyebrow" v-reveal>Follow the wire</p>
        <h2 id="wire-title" class="h-section" v-reveal="80">
          One connection, <span class="serif grad-text">end to end.</span>
        </h2>
        <p class="lede" v-reveal="160">
          Every hop sealed, verified or both — and none of it routed through us.
        </p>
      </header>

      <div class="backdrop" aria-hidden="true">
        <div class="glow" />
        <div class="ghost-cmd mono">ssh deploy@db-prod</div>
      </div>

      <div ref="track" class="track">
        <svg
          class="wire-svg"
          :width="svgSize.w"
          :height="svgSize.h"
          :viewBox="`0 0 ${svgSize.w} ${svgSize.h}`"
          aria-hidden="true"
        >
          <defs>
            <linearGradient id="wire-grad" x1="0" x2="1" y1="0" y2="0">
              <stop offset="0" stop-color="rgb(var(--glow-2))" />
              <stop offset="0.5" stop-color="rgb(var(--glow-1))" />
              <stop offset="1" stop-color="rgb(var(--glow-3))" />
            </linearGradient>
            <filter id="wire-glow" x="-50%" y="-50%" width="200%" height="200%">
              <feGaussianBlur stdDeviation="6" />
            </filter>
          </defs>
          <path class="wire-ghost" :d="d" />
          <path ref="path" class="wire-live" :d="d" stroke="url(#wire-grad)" />
          <g ref="packet" class="packet">
            <circle r="16" class="packet-glow" filter="url(#wire-glow)" />
            <circle r="5" class="packet-core" />
          </g>
        </svg>

        <ol class="stages">
          <li
            v-for="(s, i) in STAGES"
            :key="s.key"
            ref="stageEls"
            class="stage"
            :class="`stage-${s.key}`"
            data-on="0"
          >
            <div class="node" aria-hidden="true">
              <component :is="s.icon" :size="18" />
            </div>
            <div class="card">
              <p class="label">
                <span class="num mono">0{{ i + 1 }}</span>
                {{ s.label }}
              </p>
              <h3 class="title">{{ s.title }}</h3>
              <p class="text">{{ s.text }}</p>

              <div class="viz" aria-hidden="true">
                <!-- 01: the command types itself -->
                <div v-if="s.key === 'type'" class="v-term mono">
                  <span class="prompt">~ $</span>
                  <span class="typed">ssh deploy@db-prod</span><span class="caret" />
                </div>
                <!-- 02: the key is used inside the core -->
                <div v-else-if="s.key === 'vault'" class="v-vault">
                  <div class="core">
                    <KeyRound :size="18" />
                    <span class="mono">Rust core</span>
                  </div>
                  <div class="ui mono">UI · <b>0</b> bytes of secrets</div>
                </div>
                <!-- 03: you → bastion → db-prod -->
                <div v-else-if="s.key === 'jump'" class="v-jump mono">
                  <span class="hop">you</span>
                  <span class="link" />
                  <span class="hop">bastion</span>
                  <span class="link" />
                  <span class="hop">db-prod</span>
                </div>
                <!-- 04: hybrid post-quantum exchange -->
                <div v-else-if="s.key === 'kex'" class="v-kex mono">
                  <div class="algo">mlkem768x25519-sha256</div>
                  <div class="hex">
                    <span v-for="(h, r) in hex" :key="r" :style="{ '--r': r }">{{ h }}</span>
                  </div>
                </div>
                <!-- 05: the fingerprint matches known_hosts -->
                <div v-else-if="s.key === 'hostkey'" class="v-host mono">
                  <div class="fp"><span>server</span>SHA256:9fK2vQx…T0e8</div>
                  <div class="fp"><span>known_hosts</span>SHA256:9fK2vQx…T0e8</div>
                  <div class="match"><CircleCheck :size="15" /> match</div>
                </div>
                <!-- 06: a live prompt -->
                <div v-else class="v-done mono">
                  <span class="user">deploy@db-prod</span><span class="dim">:~$</span>
                  <span class="caret" />
                </div>
              </div>
            </div>
          </li>
        </ol>
      </div>
    </div>
  </section>
</template>

<style scoped>
.wire {
  --p: 0;
  --dist: 0px;
  position: relative;
  padding: 120px 0 80px;
}
.head {
  max-width: var(--page-max);
}
.head .lede {
  max-width: 520px;
  margin-top: 18px;
}
.serif {
  font-size: 1.06em;
  padding-right: 0.06em;
}

/* --------------------------------------------------------------- stages */
.stages {
  list-style: none;
  margin: 0;
  padding: 0;
}
.stage {
  position: relative;
}
.node {
  position: relative;
  z-index: 2;
  display: grid;
  place-items: center;
  width: 44px;
  height: 44px;
  margin-left: 12px;
  border-radius: 50%;
  border: 1px solid var(--border-strong);
  background: var(--bg-elev);
  color: var(--text-3);
  transition:
    color 0.5s,
    border-color 0.5s,
    box-shadow 0.6s var(--ease-out),
    transform 0.6s var(--ease-spring);
}
.stage[data-on='1'] .node {
  color: var(--on-accent);
  border-color: transparent;
  background: linear-gradient(135deg, var(--accent-strong), var(--accent));
  box-shadow:
    0 0 0 6px var(--accent-soft),
    0 0 40px 4px rgb(var(--glow-1) / 0.55);
  transform: scale(1.08);
}
.card {
  position: relative;
  margin-top: 26px;
  padding: 26px 26px 24px;
  border-radius: var(--radius-lg);
  border: 1px solid var(--border);
  background: linear-gradient(180deg, var(--surface-2), var(--surface));
  backdrop-filter: blur(18px) saturate(1.3);
  -webkit-backdrop-filter: blur(18px) saturate(1.3);
  box-shadow: inset 0 1px 0 rgb(255 255 255 / 0.06);
  opacity: 0.45;
  transform: translateY(18px) scale(0.98);
  transition:
    opacity 0.7s var(--ease-out),
    transform 0.9s var(--ease-out),
    border-color 0.6s,
    box-shadow 0.8s var(--ease-out);
}
.stage[data-on='1'] .card {
  opacity: 1;
  transform: none;
  border-color: color-mix(in oklab, var(--accent) 35%, var(--border));
  box-shadow:
    inset 0 1px 0 rgb(255 255 255 / 0.08),
    0 30px 80px -30px rgb(var(--glow-1) / 0.45);
}
.label {
  display: flex;
  align-items: center;
  gap: 10px;
  font-size: 13px;
  font-weight: 600;
  color: var(--accent);
}
.num {
  font-size: 12px;
  color: var(--text-3);
}
.title {
  margin-top: 10px;
  font-size: clamp(22px, 2vw, 28px);
  line-height: 1.1;
  letter-spacing: -0.03em;
  font-weight: 600;
}
.text {
  margin-top: 10px;
  font-size: 15px;
  line-height: 1.55;
  color: var(--text-2);
}

/* ---------------------------------------------------------------- visuals */
.viz {
  margin-top: 20px;
  min-height: 92px;
  padding: 16px;
  border-radius: 14px;
  border: 1px solid var(--border);
  background: color-mix(in oklab, var(--code-bg) 80%, transparent);
  font-size: 13px;
  overflow: hidden;
}
.caret {
  display: inline-block;
  width: 8px;
  height: 1.1em;
  margin-left: 2px;
  vertical-align: -0.2em;
  background: var(--accent);
  animation: blink 1s steps(1) infinite;
}
@keyframes blink {
  50% {
    opacity: 0;
  }
}
.v-term {
  display: flex;
  align-items: center;
  min-height: 60px;
}
.prompt {
  color: var(--ok);
  margin-right: 10px;
}
.typed {
  display: inline-block;
  overflow: hidden;
  white-space: nowrap;
  width: 0;
  vertical-align: bottom;
}
.stage[data-on='1'] .typed {
  width: 18ch;
  transition: width 1.1s steps(18);
}

.v-vault {
  display: grid;
  gap: 10px;
}
.core {
  display: inline-flex;
  align-items: center;
  gap: 10px;
  justify-self: start;
  padding: 8px 12px;
  border-radius: 10px;
  background: var(--accent-soft);
  color: var(--accent);
  font-size: 13px;
}
.core svg {
  transition: transform 0.8s var(--ease-spring) 0.2s;
}
.stage[data-on='1'] .core svg {
  transform: rotate(-45deg) translateX(-2px);
}
.ui {
  color: var(--text-3);
}
.ui b {
  color: var(--ok);
}

.v-jump {
  display: flex;
  align-items: center;
  gap: 8px;
  min-height: 60px;
  font-size: 12.5px;
}
.hop {
  padding: 6px 10px;
  border-radius: 8px;
  border: 1px solid var(--border-strong);
  white-space: nowrap;
  transition:
    border-color 0.4s,
    color 0.4s;
}
.link {
  flex: 1;
  min-width: 14px;
  height: 2px;
  background: repeating-linear-gradient(90deg, var(--accent) 0 6px, transparent 6px 11px);
  background-size: 22px 2px;
  opacity: 0.3;
}
.stage[data-on='1'] .link {
  opacity: 1;
  animation: dash 0.8s linear infinite;
}
.stage[data-on='1'] .hop {
  border-color: color-mix(in oklab, var(--accent) 60%, transparent);
}
.stage[data-on='1'] .hop:nth-child(3) {
  transition-delay: 0.25s;
}
.stage[data-on='1'] .hop:nth-child(5) {
  transition-delay: 0.5s;
  color: var(--ok);
}
@keyframes dash {
  to {
    background-position: 22px 0;
  }
}

.v-kex .algo {
  color: var(--accent-2);
  margin-bottom: 8px;
}
.hex {
  display: grid;
  font-size: 11px;
  line-height: 1.45;
  color: var(--text-3);
  opacity: 0.35;
}
.hex span {
  white-space: nowrap;
  overflow: hidden;
}
.stage[data-on='1'] .hex {
  opacity: 1;
}
.stage[data-on='1'] .hex span {
  animation: hex-in 0.6s var(--ease-out) both;
  animation-delay: calc(var(--r) * 90ms);
}
@keyframes hex-in {
  from {
    opacity: 0;
    transform: translateX(-12px);
    color: var(--accent);
  }
}

.v-host {
  display: grid;
  gap: 6px;
  font-size: 12px;
}
.fp {
  display: flex;
  gap: 10px;
  white-space: nowrap;
}
.fp span {
  width: 86px;
  flex: none;
  color: var(--text-3);
}
.match {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  margin-top: 4px;
  color: var(--ok);
  opacity: 0;
  transform: translateY(6px);
  transition:
    opacity 0.5s 0.4s,
    transform 0.6s var(--ease-spring) 0.4s;
}
.stage[data-on='1'] .match {
  opacity: 1;
  transform: none;
}

.v-done {
  display: flex;
  align-items: center;
  min-height: 60px;
  font-size: 14px;
}
.user {
  color: var(--ok);
  font-weight: 600;
}
.dim {
  color: var(--text-2);
  margin-right: 6px;
}

/* =============================================================== wide: ride */
@media (min-width: 900px) {
  .wire {
    height: 520vh;
    padding: 0;
  }
  .pin {
    position: sticky;
    top: 0;
    height: 100vh;
    height: 100svh;
    overflow: hidden;
    display: flex;
    flex-direction: column;
    justify-content: center;
  }
  .head {
    position: absolute;
    top: calc(var(--nav-h) + 6svh);
    left: 0;
    right: 0;
    transform: translateX(calc(var(--p) * -12vw));
    opacity: clamp(0, 1 - var(--p) * 3, 1);
  }
  .backdrop {
    position: absolute;
    inset: 0;
    z-index: -1;
    overflow: hidden;
    pointer-events: none;
  }
  /* A pool of light that rides under the packet. */
  .glow {
    position: absolute;
    left: 42vw;
    top: 58%;
    width: 70vw;
    height: 70vh;
    border-radius: 50%;
    background: radial-gradient(
      closest-side,
      rgb(var(--glow-1) / 0.22),
      rgb(var(--glow-2) / 0.08) 55%,
      transparent
    );
    transform: translate(-50%, -50%) scale(calc(0.8 + var(--p) * 0.4));
  }
  /* The command, huge and hollow, drifting at a third of the ride's speed. */
  .ghost-cmd {
    position: absolute;
    left: 6vw;
    bottom: 4svh;
    font-size: clamp(120px, 17vw, 300px);
    font-weight: 700;
    line-height: 1;
    letter-spacing: -0.05em;
    white-space: nowrap;
    color: transparent;
    -webkit-text-stroke: 1px var(--border-strong);
    opacity: 0.6;
    transform: translate3d(calc(var(--p) * var(--dist) * -0.35), 0, 0);
    mask-image: linear-gradient(180deg, #000 30%, transparent 95%);
    -webkit-mask-image: linear-gradient(180deg, #000 30%, transparent 95%);
  }
  .track {
    position: relative;
    width: max-content;
    padding: 0 40vw 0 42vw;
    margin-top: 22svh;
    transform: translate3d(calc(var(--p) * var(--dist) * -1), 0, 0);
    will-change: transform;
  }
  .wire-svg {
    position: absolute;
    left: 0;
    top: 0;
    overflow: visible;
    pointer-events: none;
  }
  .stages {
    display: flex;
    gap: 7vw;
  }
  .stage {
    width: clamp(340px, 31vw, 460px);
    padding-top: 22px;
  }
  .card {
    padding: 30px 30px 28px;
  }
  .viz {
    min-height: 110px;
    font-size: 14px;
  }
  .wire-ghost {
    fill: none;
    stroke: var(--border-strong);
    stroke-width: 2;
    stroke-dasharray: 2 7;
    stroke-linecap: round;
  }
  .wire-live {
    fill: none;
    stroke-width: 3;
    stroke-linecap: round;
    filter: drop-shadow(0 0 8px rgb(var(--glow-1) / 0.8));
  }
  .packet-glow {
    fill: rgb(var(--glow-1) / 0.9);
  }
  .packet-core {
    fill: #fff;
  }
}

/* ============================================================ narrow: stack */
@media (max-width: 899px) {
  .wire {
    --fill: 0;
  }
  .wire-svg {
    display: none;
  }
  .track {
    position: relative;
    margin-top: 48px;
    padding: 0 var(--gutter);
  }
  .stages {
    position: relative;
    display: grid;
    gap: 40px;
  }
  /* The vertical wire: a track and a gradient fill driven by --fill. */
  .stages::before,
  .stages::after {
    content: '';
    position: absolute;
    left: 33px;
    top: 22px;
    bottom: 0;
    width: 2px;
    border-radius: 2px;
  }
  .stages::before {
    background: var(--border);
  }
  .stages::after {
    background: linear-gradient(180deg, var(--accent-2), var(--accent), rgb(var(--glow-3)));
    transform-origin: top;
    transform: scaleY(var(--fill));
    box-shadow: 0 0 12px rgb(var(--glow-1) / 0.7);
  }
  .stage {
    display: grid;
    grid-template-columns: 68px 1fr;
    align-items: start;
  }
  .node {
    margin: 0;
    margin-left: 12px;
  }
  .card {
    margin-top: 0;
    padding: 20px;
  }
}

/* ========================================================== reduced motion */
@media (prefers-reduced-motion: reduce) {
  .wire {
    height: auto !important;
    padding: 96px 0 64px;
  }
  .pin {
    position: relative !important;
    height: auto !important;
    overflow: visible !important;
  }
  .head {
    position: relative !important;
    top: auto !important;
    transform: none !important;
    opacity: 1 !important;
  }
  .track {
    transform: none !important;
    width: auto !important;
    padding: 0 var(--gutter) !important;
    max-width: var(--page-max);
    margin: 48px auto 0 !important;
  }
  .wire-svg {
    display: none;
  }
  .stages {
    display: grid !important;
    grid-template-columns: repeat(auto-fill, minmax(300px, 1fr));
    gap: 20px !important;
  }
  .stages::before,
  .stages::after {
    display: none;
  }
  .stage {
    width: auto !important;
    display: block !important;
  }
  .typed {
    width: 18ch;
  }
}
</style>
