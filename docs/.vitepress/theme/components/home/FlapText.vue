<!-- SPDX-License-Identifier: GPL-3.0-or-later -->
<script setup lang="ts">
/**
 * Text on a split-flap board, like a departure board in a station. It never goes away: when the
 * lines change, every cell whose letter changes flips through a few random letters and lands on
 * its new one, a wave running left to right and line by line, while letters that stay the same
 * stay put. Cells are fixed-width, so the board keeps its shape: lines are padded to the longest
 * line they will ever hold (`width`).
 *
 * The flips write to the DOM directly (a few dozen cells, no re-render per flip), so the
 * template renders only the first text. With reduced motion the letters simply change.
 */
import { onBeforeUnmount, ref, watch } from 'vue';

import { prefersReducedMotion } from '../../composables/motion';

const props = withDefaults(
  defineProps<{
    lines: string[];
    /** Cells per line (defaults to the longest of the first lines). */
    width?: number[];
    /** Draw each letter on its own tile with a hinge line. */
    tiles?: boolean;
    /** Lines (by index) drawn in the gradient. */
    accent?: number[];
  }>(),
  { width: undefined, tiles: false, accent: () => [] },
);

const CHARSET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789.,/';
const FLIP_MS = 70;

const pad = (lines: string[]) =>
  lines.map((l, r) => l.padEnd(props.width?.[r] ?? Math.max(...props.lines.map((x) => x.length))));

/** The board as first rendered; later changes are flipped in by script. */
const first = pad(props.lines).map((l) => [...l]);
const shown = first.map((row) => [...row]);

const root = ref<HTMLElement | null>(null);
let timers: number[] = [];

function setCell(cell: HTMLElement, ch: string, animate: boolean) {
  const face = cell.firstElementChild as HTMLElement | null;
  if (!face) return;
  face.textContent = ch === ' ' ? ' ' : ch;
  cell.classList.toggle('blank', ch === ' ');
  if (animate) {
    face.animate(
      [
        { transform: 'rotateX(-88deg)', filter: 'brightness(1.8)' },
        { transform: 'rotateX(0deg)', filter: 'brightness(1)' },
      ],
      { duration: FLIP_MS, easing: 'cubic-bezier(0.3, 0, 0.4, 1)' },
    );
  }
}

watch(
  () => props.lines.join('\n'),
  () => {
    const el = root.value;
    if (!el) return;
    timers.forEach(clearTimeout);
    timers = [];
    const still = prefersReducedMotion();
    const rows = [...el.querySelectorAll<HTMLElement>('.row')];
    pad(props.lines).forEach((line, r) => {
      const cells = [...(rows[r]?.querySelectorAll<HTMLElement>('.cell') ?? [])];
      [...line].forEach((target, c) => {
        const cell = cells[c];
        const row = shown[r];
        if (!cell || !row || row[c] === target) return;
        row[c] = target;
        if (still) return setCell(cell, target, false);
        // A wave: later cells start later and spin a little longer before they land.
        const start = c * 26 + r * 90;
        const spins = 2 + ((c * 7 + r * 3) % 4);
        for (let k = 0; k <= spins; k++) {
          const ch = k === spins ? target : (CHARSET[(Math.random() * CHARSET.length) | 0] ?? 'x');
          timers.push(window.setTimeout(() => setCell(cell, ch, true), start + k * FLIP_MS));
        }
      });
    });
  },
);
onBeforeUnmount(() => timers.forEach(clearTimeout));
</script>

<template>
  <span ref="root" class="board" :class="{ tiles }">
    <span v-for="(row, r) in first" :key="r" class="row" :class="{ accent: accent.includes(r) }"
      ><span
        v-for="(ch, c) in row"
        :key="c"
        class="cell"
        :class="{ blank: ch === ' ' }"
        :style="{ '--mix': `${Math.round((c / Math.max(1, row.length - 1)) * 100)}%` }"
        ><span class="face">{{ ch === ' ' ? ' ' : ch }}</span></span
      ></span
    >
  </span>
</template>

<style scoped>
.board {
  display: inline-grid;
  gap: 0.12em;
  font-family: var(--font-mono);
  font-variant-ligatures: none;
}
.row {
  display: flex;
  gap: 0.06em;
  white-space: pre;
}
.cell {
  position: relative;
  display: inline-block;
  width: 1ch;
  text-align: center;
  perspective: 3em;
}
.face {
  display: block;
  transform-origin: 50% 50%;
  backface-visibility: hidden;
}
.accent .face {
  color: color-mix(in oklab, rgb(var(--glow-1)) calc(100% - var(--mix)), rgb(var(--glow-2)));
}

/* Tiles: each letter on its own dark plate, split by the hinge it flips on. */
.tiles .row {
  gap: 0.08em;
}
.tiles .cell {
  width: calc(1ch + 0.16em);
  padding: 0.06em 0;
  border-radius: 0.1em;
  background: linear-gradient(
    180deg,
    color-mix(in oklab, var(--text) 9%, transparent) 0 50%,
    color-mix(in oklab, var(--text) 6%, transparent) 50% 100%
  );
  box-shadow:
    inset 0 1px 0 rgb(255 255 255 / 0.06),
    0 0.04em 0.1em rgb(0 0 0 / 0.35);
}
.tiles .cell::after {
  content: '';
  position: absolute;
  left: 0;
  right: 0;
  top: 50%;
  height: 1px;
  background: color-mix(in oklab, var(--bg) 70%, transparent);
  pointer-events: none;
}
.tiles .cell.blank {
  opacity: 0.4;
}
</style>
