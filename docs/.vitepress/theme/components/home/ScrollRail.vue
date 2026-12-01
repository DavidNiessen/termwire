<!-- SPDX-License-Identifier: GPL-3.0-or-later -->
<script setup lang="ts">
/**
 * The wire down the edge of a landing page: a thin line that fills as the page scrolls, a
 * glowing packet at its head, and a marker for every section that carries `data-rail="Label"`.
 * Markers jump to their section. Wide screens only; nothing moves with reduced motion (the
 * line simply shows the position).
 */
import { useRoute } from 'vitepress';
import { nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';

import { addScene, refreshScenes, scrollToTarget } from '../../composables/scroll';

interface Mark {
  label: string;
  at: number;
  el: HTMLElement;
}

const rail = ref<HTMLElement | null>(null);
const marks = ref<Mark[]>([]);
const active = ref(-1);
const route = useRoute();
let remove: (() => void) | null = null;
let resize: ResizeObserver | null = null;

function collect() {
  const els = [...document.querySelectorAll<HTMLElement>('[data-rail]')];
  const total = Math.max(1, document.documentElement.scrollHeight - window.innerHeight);
  marks.value = els.map((el) => ({
    label: el.dataset.rail ?? '',
    at: Math.min(1, (el.getBoundingClientRect().top + window.scrollY) / total),
    el,
  }));
}

function attach() {
  remove?.();
  const main = document.getElementById('main');
  if (!main || !rail.value) return;
  const target = rail.value;
  remove = addScene(main, {
    mode: 'pin',
    rest: 0,
    onProgress: (p) => {
      target.style.setProperty('--p', p.toFixed(4));
      let idx = -1;
      marks.value.forEach((m, i) => {
        if (p + 0.002 >= m.at) idx = i;
      });
      active.value = idx;
    },
  });
}

onMounted(async () => {
  await nextTick();
  collect();
  attach();
  resize = new ResizeObserver(() => {
    collect();
    refreshScenes();
  });
  resize.observe(document.body);
});
watch(
  () => route.path,
  async () => {
    await nextTick();
    collect();
    attach();
  },
);
onBeforeUnmount(() => {
  remove?.();
  resize?.disconnect();
});
</script>

<template>
  <nav ref="rail" class="rail" aria-label="Page sections">
    <div class="track" aria-hidden="true">
      <div class="fill" />
      <div class="packet" />
    </div>
    <button
      v-for="(m, i) in marks"
      :key="m.label"
      type="button"
      class="mark"
      :class="{ on: i <= active, current: i === active }"
      :style="{ top: `${m.at * 100}%` }"
      :aria-current="i === active ? 'true' : undefined"
      @click="scrollToTarget(m.el, -24)"
    >
      <span class="dot" aria-hidden="true" />
      <span class="label">{{ m.label }}</span>
    </button>
  </nav>
</template>

<style scoped>
.rail {
  --p: 0;
  position: fixed;
  left: 26px;
  top: 50%;
  z-index: 40;
  height: min(52vh, 520px);
  width: 16px;
  transform: translateY(-50%);
}
.track {
  position: absolute;
  left: 7px;
  top: 0;
  bottom: 0;
  width: 2px;
  border-radius: 2px;
  background: var(--border);
}
.fill {
  position: absolute;
  inset: 0;
  border-radius: inherit;
  background: linear-gradient(180deg, var(--accent-2), var(--accent) 60%, rgb(var(--glow-3)));
  transform-origin: top;
  transform: scaleY(var(--p));
}
.packet {
  position: absolute;
  left: 50%;
  top: calc(var(--p) * 100%);
  width: 10px;
  height: 10px;
  border-radius: 50%;
  background: #fff;
  box-shadow:
    0 0 0 3px rgb(var(--glow-1) / 0.35),
    0 0 18px 4px rgb(var(--glow-1) / 0.8);
  transform: translate(-50%, -50%);
}
.mark {
  position: absolute;
  left: 0;
  display: flex;
  align-items: center;
  gap: 12px;
  height: 16px;
  transform: translateY(-50%);
  color: var(--text-3);
}
.dot {
  width: 16px;
  height: 16px;
  border-radius: 50%;
  display: grid;
  place-items: center;
}
.dot::before {
  content: '';
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--bg);
  box-shadow: 0 0 0 1.5px var(--border-strong);
  transition:
    background-color 0.3s,
    box-shadow 0.3s,
    transform 0.4s var(--ease-spring);
}
.mark.on .dot::before {
  background: var(--accent);
  box-shadow: 0 0 0 1.5px var(--accent);
}
.mark.current .dot::before {
  transform: scale(1.5);
}
.label {
  font-size: 12px;
  font-weight: 560;
  letter-spacing: 0.01em;
  white-space: nowrap;
  padding: 4px 10px;
  border-radius: 999px;
  border: 1px solid var(--border);
  background: color-mix(in oklab, var(--bg) 70%, transparent);
  backdrop-filter: blur(12px);
  -webkit-backdrop-filter: blur(12px);
  opacity: 0;
  transform: translateX(-6px);
  transition:
    opacity 0.25s,
    transform 0.35s var(--ease-out);
  pointer-events: none;
}
.rail:hover .label,
.mark:focus-visible .label {
  opacity: 0.6;
  transform: none;
}
.rail:hover .mark:hover .label,
.rail:hover .mark.current .label {
  opacity: 1;
  color: var(--text);
}
@media (max-width: 1279px) {
  .rail {
    display: none;
  }
}
</style>
