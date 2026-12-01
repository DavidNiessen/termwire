<!-- SPDX-License-Identifier: GPL-3.0-or-later -->
<script setup lang="ts">
/**
 * The promise, read at the speed of the scroll: a pinned statement whose words light up one by
 * one, with the important phrases igniting in the brand gradient. Each word knows its index and
 * the section's progress, so the whole effect is one CSS `clamp()` per word. Screen readers get
 * the sentence once; with reduced motion it is simply lit.
 */
import { ref } from 'vue';

import { useScene } from '../../composables/scroll';

/** `*word*` marks a highlighted word. */
const TEXT =
  'Termwire has *no* *servers.* No account to create, no telemetry to switch off, no cloud to breach. Your keys are *sealed* on your device and opened only inside its core. Sync moves *ciphertext* through storage you already own. And every line of it is *open* *source.*';

const words = TEXT.split(' ').map((w) => ({
  text: w.replace(/\*/g, ''),
  hot: w.startsWith('*'),
}));
const plain = words.map((w) => w.text).join(' ');

const root = ref<HTMLElement | null>(null);
useScene(root, { mode: 'pin', rest: 1 });
</script>

<template>
  <section ref="root" class="manifesto" data-rail="Promise" :style="{ '--n': words.length }">
    <div class="pin">
      <div class="inner container">
        <p class="eyebrow">The promise</p>
        <p class="statement">
          <span class="sr-only">{{ plain }}</span>
          <span aria-hidden="true">
            <template v-for="(w, i) in words" :key="i"
              ><span class="w" :class="{ hot: w.hot }" :style="{ '--i': i }">{{ w.text }}</span
              >{{ ' ' }}</template
            >
          </span>
        </p>
      </div>
      <div class="orb" aria-hidden="true" />
    </div>
  </section>
</template>

<style scoped>
.manifesto {
  --p: 0;
  /* Words light up over the middle 80% of the pin, leaving a beat at each end. */
  --t: calc((var(--p) - 0.08) / 0.8 * var(--n));
  position: relative;
  height: 300vh;
}
.pin {
  position: sticky;
  top: 0;
  height: 100vh;
  height: 100svh;
  display: grid;
  align-items: center;
  overflow: hidden;
}
.inner {
  position: relative;
  z-index: 1;
  max-width: 1120px;
}
.statement {
  margin-top: 22px;
  font-size: clamp(30px, 4.3vw, 64px);
  line-height: 1.12;
  letter-spacing: -0.035em;
  font-weight: 600;
  text-wrap: pretty;
}
.w {
  --on: clamp(0, var(--t) - var(--i), 1);
  color: color-mix(in oklab, var(--text) calc(16% + var(--on) * 84%), transparent);
  transition: color 0.15s linear;
}
.hot {
  font-family: var(--font-serif);
  font-style: italic;
  font-weight: 400;
  letter-spacing: -0.01em;
  background: var(--grad-text);
  -webkit-background-clip: text;
  background-clip: text;
  color: transparent;
  opacity: calc(0.18 + var(--on) * 0.82);
  filter: drop-shadow(0 0 calc(var(--on) * 22px) rgb(var(--glow-1) / 0.45));
}
/* A slow light that crosses behind the text as it is read. */
.orb {
  position: absolute;
  top: 50%;
  left: calc(10% + var(--p) * 80%);
  width: 60vmax;
  height: 60vmax;
  border-radius: 50%;
  background: radial-gradient(closest-side, rgb(var(--glow-1) / 0.16), transparent);
  transform: translate(-50%, -50%);
  pointer-events: none;
}
@media (max-width: 640px) {
  .manifesto {
    height: 260vh;
  }
}
@media (prefers-reduced-motion: reduce) {
  .manifesto {
    height: auto;
  }
  .pin {
    position: relative;
    height: auto;
    padding: 120px 0;
  }
}
</style>
