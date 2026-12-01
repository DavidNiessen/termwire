<!-- SPDX-License-Identifier: GPL-3.0-or-later -->
<script setup lang="ts">
/**
 * Closing call to action. The headline assembles as it scrolls in: every letter starts scattered
 * (its own deterministic offset, spin and blur) and settles into place with the scroll, then
 * the pointer lights it. Magnetic download and source buttons below.
 */
import { ArrowRight, Download } from '@lucide/vue';
import { withBase } from 'vitepress';
import { computed, ref } from 'vue';

import { useScene } from '../../composables/scroll';

import { REPO_URL } from '../../../site';
import { OS_LABEL, usePlatform } from '../../composables/platform';
import GithubIcon from '../chrome/GithubIcon.vue';

const platform = usePlatform();
const label = computed(() =>
  platform.value?.os ? `Download for ${OS_LABEL[platform.value.os]}` : 'Download Termwire',
);

const box = ref<HTMLElement | null>(null);
const headline = ref<HTMLElement | null>(null);
useScene(headline, { mode: 'enter', enterEnd: 0.42 });

/** Letters with a scatter that is the same on server and client. */
let seed = 7;
const rand = () => {
  seed = (seed * 16807) % 2147483647;
  return seed / 2147483647 - 0.5;
};
const lines = [
  { text: 'Take back', serif: false },
  { text: 'your keys.', serif: true },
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
  <section class="cta" data-rail="Get it">
    <div ref="box" class="box container" @pointermove="move">
      <div class="glow" aria-hidden="true" />
      <h2 ref="headline" class="big">
        <span class="sr-only">Take back your keys.</span>
        <span
          v-for="line in lines"
          :key="line.text"
          class="line"
          :class="{ serif: line.serif }"
          :style="{ '--len': line.chars.length }"
          aria-hidden="true"
          ><span
            v-for="ch in line.chars"
            :key="ch.k"
            class="ch"
            :style="{ '--sx': ch.sx, '--sy': ch.sy, '--sr': ch.sr, '--lag': ch.lag, '--k': ch.k }"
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
  gap: 24px;
  padding-block: 100px;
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
      rgb(var(--glow-1) / 0.22),
      transparent 60%
    ),
    linear-gradient(180deg, var(--surface-2), transparent);
}
.glow {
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
    rgb(var(--glow-3)),
    rgb(var(--glow-1))
  );
  filter: blur(120px);
  opacity: 0.35;
  animation: spin 16s linear infinite;
}
@keyframes spin {
  to {
    transform: rotate(360deg);
  }
}
.big {
  font-size: clamp(52px, 10vw, 150px);
  line-height: 0.92;
  font-weight: 650;
  letter-spacing: -0.06em;
  padding-bottom: 0.12em;
}
.line {
  display: block;
  white-space: nowrap;
}
.line.serif {
  font-weight: 400;
  letter-spacing: -0.03em;
  padding: 0 0.06em;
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
  transform: translate3d(
      calc(var(--sx) * (1 - var(--e)) * 1px),
      calc(var(--sy) * (1 - var(--e)) * 1px),
      0
    )
    rotate(calc(var(--sr) * (1 - var(--e)) * 1deg));
  opacity: calc(0.1 + var(--e) * 0.9);
  filter: blur(calc((1 - var(--e)) * 10px));
}
.line.serif .ch {
  color: transparent;
  background: var(--grad-text);
  background-size: calc(var(--len) * 100%) 100%;
  background-position: calc(var(--k) / (var(--len) - 1) * 100%) 0;
  -webkit-background-clip: text;
  background-clip: text;
}
.lede {
  max-width: 520px;
}
.actions {
  display: flex;
  flex-wrap: wrap;
  justify-content: center;
  gap: 12px;
  margin-top: 8px;
}
</style>
