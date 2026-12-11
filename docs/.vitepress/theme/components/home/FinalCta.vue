<!-- SPDX-License-Identifier: GPL-3.0-or-later -->
<script setup lang="ts">
/**
 * Closing call to action. The headline assembles as it scrolls in: every letter starts scattered
 * (its own deterministic offset, spin and blur) and settles into place with the scroll, then
 * a faint light follows the pointer across the box. Magnetic download and source buttons below.
 */
import { ArrowRight, Download } from '@lucide/vue';
import { withBase } from 'vitepress';
import { computed, ref } from 'vue';

import { useScene } from '../../composables/scroll';

import { REPO_URL } from '../../../site';
import { useInView } from '../../composables/motion';
import { OS_LABEL, usePlatform } from '../../composables/platform';
import GithubIcon from '../chrome/GithubIcon.vue';

const platform = usePlatform();
const label = computed(() =>
  platform.value?.os ? `Download for ${OS_LABEL[platform.value.os]}` : 'Download Termwire',
);

const box = ref<HTMLElement | null>(null);
const headline = ref<HTMLElement | null>(null);
/*
 * The letters get layers of their own only while they move: kept for good, they would be nineteen
 * layers more for the browser to arrange in every frame of the whole page.
 */
useScene(headline, {
  mode: 'enter',
  enterEnd: 0.42,
  onProgress: (p, el) => el.classList.toggle('moving', p > 0 && p < 1),
});
/** The tint at the bottom of the box turns only while the box is on screen. */
const inView = useInView(box);

/** Letters with a scatter that is the same on server and client. */
let seed = 7;
const rand = () => {
  seed = (seed * 16807) % 2147483647;
  return seed / 2147483647 - 0.5;
};
const lines = [
  { text: 'Take back', accent: false },
  { text: 'your keys.', accent: true },
].map((line) => ({
  ...line,
  chars: [...line.text].map((c, k) => ({
    c,
    k,
    sx: Math.round(rand() * 900),
    sy: Math.round(rand() * 520 + 160),
    sr: Math.round(rand() * 220),
    lag: Math.abs(rand()) * 0.5,
  })),
}));
function move(e: PointerEvent) {
  const el = box.value;
  if (!el) return;
  const r = el.getBoundingClientRect();
  el.style.setProperty('--cx', `${e.clientX - r.left}px`);
  el.style.setProperty('--cy', `${e.clientY - r.top}px`);
}
</script>

<template>
  <section class="cta">
    <div
      ref="box"
      v-parallax="0.08"
      class="box container"
      :class="{ live: inView }"
      @pointermove="move"
    >
      <div class="halo" aria-hidden="true" />
      <h2 ref="headline" class="big">
        <span class="sr-only">Take back your keys.</span>
        <span
          v-for="line in lines"
          :key="line.text"
          class="line"
          :class="{ accent: line.accent }"
          aria-hidden="true"
          ><span
            v-for="ch in line.chars"
            :key="ch.k"
            class="ch"
            :style="{ '--sx': ch.sx, '--sy': ch.sy, '--sr': ch.sr, '--lag': ch.lag }"
            >{{ ch.c === ' ' ? '\u00a0' : ch.c }}</span
          ></span
        >
      </h2>
      <p class="lede" v-reveal="100">
        Free and open source on Windows, macOS, Linux, iOS and Android. No sign-up, ever.
      </p>
      <div class="actions" v-reveal="200">
        <a v-magnetic="0.3" :href="withBase('/download')" class="btn btn-primary btn-lg">
          <Download aria-hidden="true" /> {{ label }}
        </a>
        <a v-magnetic="0.3" :href="REPO_URL" target="_blank" rel="noreferrer" class="btn btn-lg">
          <GithubIcon /> View source <ArrowRight class="btn-arrow" aria-hidden="true" />
        </a>
      </div>
    </div>
  </section>
</template>

<style scoped>
.cta {
  padding: 120px 0 20px;
}
.box {
  --cx: 50%;
  --cy: 30%;
  position: relative;
  display: grid;
  justify-items: center;
  gap: 22px;
  padding-block: 88px;
  text-align: center;
  border-radius: var(--radius-xl);
  overflow: hidden;
  isolation: isolate;
}
.box::before {
  content: '';
  position: absolute;
  inset: 0;
  z-index: -2;
  border-radius: inherit;
  border: 1px solid var(--border);
  background:
    radial-gradient(
      600px circle at var(--cx) var(--cy),
      rgb(var(--glow-1) / 0.06),
      transparent 60%
    ),
    var(--bg-elev);
}
/* A faint, slowly turning tint at the bottom of the box. */
.halo {
  position: absolute;
  left: 50%;
  bottom: -60%;
  z-index: -1;
  width: 900px;
  height: 600px;
  margin-left: -450px;
  border-radius: 50%;
  background: conic-gradient(
    from 90deg,
    rgb(var(--glow-1)),
    rgb(var(--glow-2)),
    rgb(var(--glow-1))
  );
  filter: blur(120px);
  opacity: 0.08;
  animation: spin 16s linear infinite;
  animation-play-state: paused;
}
.live .halo {
  animation-play-state: running;
}
@keyframes spin {
  to {
    transform: rotate(360deg);
  }
}
.big {
  font-size: clamp(48px, 9vw, 132px);
  line-height: 0.95;
  font-weight: 640;
  letter-spacing: -0.05em;
  padding-bottom: 0.12em;
}
.line {
  display: block;
  white-space: nowrap;
}
.line.accent {
  padding: 0 0.04em;
}
/*
 * --p comes from the scroll engine (0 → 1 as the box scrolls in). Each letter waits for its
 * own lag, then glides home from its scatter: offset, spin and blur all shrink to nothing.
 */
.big {
  --p: 1;
}
.ch {
  --e0: clamp(0, (var(--p) - var(--lag) * 0.6) / 0.55, 1);
  --e: calc(1 - (1 - var(--e0)) * (1 - var(--e0)) * (1 - var(--e0)));
  display: inline-block;
  color: var(--text);
  /* 2D: a 3D transform would give every letter a layer of its own for good (see .moving). */
  transform: translate(
      calc(var(--sx) * (1 - var(--e)) * 1px),
      calc(var(--sy) * (1 - var(--e)) * 1px)
    )
    rotate(calc(var(--sr) * (1 - var(--e)) * 1deg));
  opacity: calc(0.1 + var(--e) * 0.9);
}
.moving .ch {
  will-change: transform, opacity;
}
.line.accent .ch {
  color: var(--accent-text);
}
.lede {
  max-width: 520px;
}
.actions {
  display: flex;
  flex-wrap: wrap;
  justify-content: center;
  gap: 10px;
  margin-top: 6px;
}
</style>
