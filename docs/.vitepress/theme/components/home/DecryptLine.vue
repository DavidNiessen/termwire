<!-- SPDX-License-Identifier: GPL-3.0-or-later -->
<script setup lang="ts">
/**
 * A line that starts as ciphertext and is decrypted in front of you. The ciphertext sits there
 * in monospace, then starts to churn: every glyph cycles through random characters, heating up
 * as a beam of light approaches. The beam sweeps along the line, and each letter it crosses
 * locks into place in a flash and cools into the gradient. The beam is made of a slice per
 * letter, so it follows the text across a line break.
 *
 * The timing is CSS, so it starts with the first paint; the churning glyphs are a short script
 * that reads the CSS clock, so the two stay in step however late the page hydrates. With
 * reduced motion the text is simply there. Screen readers and search engines get plain text.
 */
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';

import { prefersReducedMotion, useSettled } from '../../composables/motion';

const props = withDefaults(defineProps<{ text: string; delay?: number; duration?: number }>(), {
  delay: 600,
  duration: 1300,
});

const GLYPHS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/=#%&*<>{}$';
/** How long before the beam arrives the glyphs start to churn. */
const CHURN_LEAD = 550;

/** Deterministic ciphertext, so server and client render the same glyphs. */
const chars = computed(() => {
  const list = [...props.text];
  const step = props.duration / list.length;
  let h = 2166136261;
  return list.map((c, i) => {
    h = Math.imul(h ^ (c.charCodeAt(0) + i), 16777619) >>> 0;
    return {
      c,
      i,
      glyph: GLYPHS[h % 64] ?? 'x',
      // When the beam reaches this letter, and where along the gradient it sits.
      at: Math.round(props.delay + step * i),
      mix: Math.round((i / Math.max(1, list.length - 1)) * 100),
    };
  });
});
const step = computed(() => Math.round(props.duration / Math.max(1, [...props.text].length)));

/** The letters grouped into words, so a line only ever wraps between words. */
const words = computed(() => {
  const out: (typeof chars.value)[] = [[]];
  for (const ch of chars.value) {
    if (ch.c === ' ') out.push([]);
    else out[out.length - 1]!.push(ch);
  }
  return out;
});

const root = ref<HTMLElement | null>(null);
/** After the last letter has locked in. */
const settled = useSettled(props.delay + props.duration + 1500);
let raf = 0;
// Settled early (the scene cut its intro short): the ciphertext is gone, nothing left to churn.
watch(settled, (now) => now && cancelAnimationFrame(raf));

onMounted(() => {
  const el = root.value;
  if (!el || prefersReducedMotion()) return;
  const ciphers = [...el.querySelectorAll<HTMLElement>('.cipher')];
  const ats = chars.value.filter((c) => c.c !== ' ').map((c) => c.at);
  const end = Math.max(...ats);
  // The CSS clock: how far the letters' animations have run (their delays count from their
  // start, and it stands still while they are held, as under the boot screen).
  const anim = el.querySelector('.plain')?.getAnimations()[0];
  const mountedAt = document.timeline.currentTime as number;
  let last = 0;
  const churn = (now: number) => {
    const t =
      typeof anim?.currentTime === 'number'
        ? anim.currentTime
        : (document.timeline.currentTime as number) - mountedAt;
    if (t > end + 80 || settled.value) return;
    raf = requestAnimationFrame(churn);
    if (now - last < 50) return;
    last = now;
    ciphers.forEach((c, i) => {
      const at = ats[i] ?? 0;
      if (t > at - CHURN_LEAD && t < at) {
        c.textContent = GLYPHS[(Math.random() * GLYPHS.length) | 0] ?? 'x';
      }
    });
  };
  raf = requestAnimationFrame(churn);
});
onBeforeUnmount(() => cancelAnimationFrame(raf));
</script>

<template>
  <span
    ref="root"
    class="decrypt"
    :class="{ settled }"
    :style="{ '--delay': `${delay}ms`, '--step': `${step}ms`, '--lead': `${CHURN_LEAD}ms` }"
  >
    <span class="sr-only">{{ text }}</span>
    <span class="glyphs" aria-hidden="true">
      <template v-for="(word, wi) in words" :key="wi"
        ><span class="word"
          ><span
            v-for="ch in word"
            :key="ch.i"
            class="ch"
            :style="{ '--at': `${ch.at}ms`, '--mix': `${ch.mix}%` }"
            ><span class="plain">{{ ch.c }}</span
            ><span class="cipher">{{ ch.glyph }}</span></span
          ></span
        >{{ wi < words.length - 1 ? ' ' : '' }}</template
      >
    </span>
  </span>
</template>

<style scoped>
.decrypt {
  position: relative;
  display: inline-block;
}
.glyphs {
  animation: appear 0.6s var(--ease-out) calc(var(--delay) - var(--lead) - 500ms) both;
}
@keyframes appear {
  from {
    opacity: 0;
    filter: blur(8px);
  }
}
.word {
  display: inline-block;
  white-space: nowrap;
}
.ch {
  --tint: color-mix(in oklab, rgb(var(--glow-1)) calc(100% - var(--mix)), rgb(var(--glow-2)));
  position: relative;
  display: inline-block;
}

/* The plain letter: hidden until the beam crosses it, then it locks in with a flash. */
.plain {
  display: inline-block;
  color: var(--tint);
  animation: lock 0.9s var(--ease-out) var(--at) both;
}
@keyframes lock {
  0% {
    opacity: 0;
    color: #fff;
    transform: translateY(-0.12em) scale(1.18);
    text-shadow: 0 0 0.5em rgb(var(--glow-2));
  }
  25% {
    opacity: 1;
    color: #fff;
    text-shadow: 0 0 0.35em rgb(var(--glow-1));
  }
  100% {
    color: var(--tint);
    transform: none;
    text-shadow: 0 0 0 transparent;
  }
}

/* The ciphertext: dim, then hot just before the beam reaches it, then gone. */
.cipher {
  position: absolute;
  inset: 0;
  display: grid;
  place-items: center;
  font-family: var(--font-mono);
  font-style: normal;
  font-size: 0.46em;
  color: var(--text-3);
  animation:
    heat var(--lead) ease-in calc(var(--at) - var(--lead)) both,
    burn 0.12s linear var(--at) forwards;
}
@keyframes heat {
  to {
    color: rgb(var(--glow-2));
    text-shadow: 0 0 0.6em rgb(var(--glow-2) / 0.9);
    transform: scale(1.25);
  }
}
@keyframes burn {
  to {
    opacity: 0;
    transform: scale(1.6);
  }
}

/* One slice of the beam per letter, lit only while the beam is crossing that letter. */
.ch::before {
  content: '';
  position: absolute;
  top: -0.08em;
  bottom: -0.02em;
  left: 0;
  width: 0.07em;
  border-radius: 0.04em;
  background: linear-gradient(180deg, transparent, #fff 30%, rgb(var(--glow-2)) 70%, transparent);
  box-shadow:
    0 0 0.25em rgb(var(--glow-2)),
    0 0 0.7em rgb(var(--glow-1) / 0.8);
  opacity: 0;
  pointer-events: none;
  animation: beam calc(var(--step) * 1.25) linear calc(var(--at) - var(--step) * 0.25);
}
@keyframes beam {
  0% {
    left: 0;
    opacity: 1;
  }
  100% {
    left: 100%;
    opacity: 1;
  }
}

/* Once decrypted, the animations come off and the ciphertext goes. */
.settled :is(.glyphs, .plain),
.settled .ch::before {
  animation: none;
}
.settled .cipher {
  display: none;
}

@media (prefers-reduced-motion: reduce) {
  .glyphs,
  .plain,
  .cipher {
    animation: none;
  }
  .cipher,
  .ch::before {
    display: none;
  }
}
</style>
