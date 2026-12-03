<!-- SPDX-License-Identifier: GPL-3.0-or-later -->
<script setup lang="ts">
/**
 * What Termwire speaks and supports, as two rows drifting in opposite directions. Scrolling
 * feeds them: the faster the page moves, the faster they run (in the scroll's direction) and
 * the more they lean, then they ease back to a drift. Runs only while on screen; with reduced
 * motion the rows are still.
 */
import { onBeforeUnmount, onMounted, ref } from 'vue';

import { addTicker, scrollVelocity } from '../../composables/scroll';

const ROWS = [
  [
    'SSH',
    'SFTP',
    'Mosh',
    'Telnet',
    'Serial',
    'Local shells',
    'Jump hosts',
    'SOCKS5 & HTTP proxies',
    'Port forwarding',
    'Agent forwarding',
    'OpenSSH certificates',
    'Split panes',
    'Broadcast input',
  ],
  [
    'Post-quantum key exchange',
    'FIDO2 security keys',
    'Secure Enclave',
    'Windows Hello',
    'Android Keystore',
    'Code editor',
    'Project explorer',
    'Git',
    'Language servers',
    'Snippets',
    'Sealed session logs',
    'Local AI',
    'MCP for AI agents',
  ],
];

const root = ref<HTMLElement | null>(null);
const rows = ref<HTMLElement[]>([]);
let remove: (() => void) | null = null;
let observer: IntersectionObserver | null = null;
const offsets = [0, 0];
/** Half of each row's width (it holds two copies), measured on resize, never per frame. */
let halves: number[] = [];
let resize: ResizeObserver | null = null;
const measure = () => (halves = rows.value.map((el) => el.scrollWidth / 2));

function start() {
  remove ??= addTicker((_t, dt) => {
    const v = scrollVelocity();
    // Scrolling down pushes both rows along their direction; scrolling up reverses them.
    const push = Math.sign(v) * Math.min(1.2, Math.abs(v) * 0.06);
    rows.value.forEach((el, i) => {
      const half = halves[i] ?? 0;
      if (!half) return;
      const dir = i === 0 ? -1 : 1;
      let x = ((offsets[i] ?? 0) + dir * (0.035 + push) * dt) % half;
      if (x > 0) x -= half;
      offsets[i] = x;
      el.style.transform = `translate3d(${x.toFixed(1)}px,0,0) skewX(${(-v * 0.3).toFixed(2)}deg)`;
    });
  });
}
function stop() {
  remove?.();
  remove = null;
}

onMounted(() => {
  measure();
  offsets[1] = -(halves[1] ?? 0) * 0.3;
  resize = new ResizeObserver(measure);
  rows.value.forEach((el) => resize?.observe(el));
  observer = new IntersectionObserver(([e]) => (e?.isIntersecting ? start() : stop()), {
    rootMargin: '100px',
  });
  if (root.value) observer.observe(root.value);
});
onBeforeUnmount(() => {
  stop();
  observer?.disconnect();
  resize?.disconnect();
});
</script>

<template>
  <section ref="root" class="marquee" aria-label="Capabilities">
    <ul class="sr-only">
      <li v-for="item in ROWS.flat()" :key="item">{{ item }}</li>
    </ul>
    <div v-for="(row, r) in ROWS" :key="r" class="row" :class="`row-${r}`" aria-hidden="true">
      <div ref="rows" class="track">
        <template v-for="copy in 2" :key="copy">
          <span v-for="item in row" :key="`${copy}-${item}`" class="item">
            <span class="spark" />{{ item }}
          </span>
        </template>
      </div>
    </div>
  </section>
</template>

<style scoped>
.marquee {
  position: relative;
  display: grid;
  gap: 14px;
  padding: 56px 0;
  overflow: hidden;
  mask-image: linear-gradient(90deg, transparent, #000 12%, #000 88%, transparent);
  -webkit-mask-image: linear-gradient(90deg, transparent, #000 12%, #000 88%, transparent);
}
.row {
  overflow: visible;
}
.track {
  display: flex;
  width: max-content;
  gap: 14px;
  will-change: transform;
}
.item {
  display: inline-flex;
  align-items: center;
  gap: 12px;
  padding: 14px 24px 14px 20px;
  border-radius: 999px;
  border: 1px solid var(--border);
  background: linear-gradient(180deg, var(--surface-2), var(--surface));
  font-size: clamp(16px, 1.6vw, 22px);
  font-weight: 560;
  letter-spacing: -0.02em;
  white-space: nowrap;
  color: var(--text-2);
  box-shadow: inset 0 1px 0 rgb(255 255 255 / 0.05);
}
.row-1 .item {
  font-family: var(--font-serif);
  font-style: italic;
  font-weight: 400;
  font-size: clamp(18px, 1.9vw, 26px);
  letter-spacing: -0.01em;
  color: var(--text);
  padding: 12px 26px 12px 20px;
}
.spark {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--accent);
  box-shadow: 0 0 12px rgb(var(--glow-1) / 0.9);
}
.row-1 .spark {
  background: var(--accent-2);
  box-shadow: 0 0 12px rgb(var(--glow-2) / 0.9);
}
/* Before the ticker runs (and with reduced motion) the second row sits offset. */
.row-1 .track {
  transform: translateX(-30%);
}
</style>
