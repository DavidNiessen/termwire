<!-- SPDX-License-Identifier: GPL-3.0-or-later -->
<script setup lang="ts">
/**
 * A line that arrives the way Termwire's autocomplete does: it first shows up as dim ghost text
 * behind a blinking caret, then the caret runs along the suggestion,
 * accepting it letter by letter. Pure CSS once rendered, so it plays exactly once; with reduced
 * motion the text is simply there. Screen readers and search engines get the plain text.
 */
import { computed } from 'vue';

import { useSettled } from '../../composables/motion';

const props = withDefaults(
  defineProps<{
    text: string;
    /** When the ghost suggestion appears. */
    ghost?: number;
    /** When the caret starts accepting the suggestion. */
    start?: number;
    /** Time per letter while the caret accepts the suggestion. */
    step?: number;
  }>(),
  { ghost: 120, start: 820, step: 24 },
);

/** Words of letters, each letter with the moment the caret reaches it. */
const words = computed(() => {
  let n = 0;
  return props.text.split(' ').map((w) => {
    const letters = [...w].map((c) => ({ c, at: props.start + props.step * n++ }));
    n++; // the space after a word takes a step too, so the caret pauses between words
    return letters;
  });
});

/** When the last letter is accepted. */
const end = computed(() => props.start + props.step * ([...props.text].length - 1));
/** After the last letter is accepted and the caret has blinked out. */
const settled = useSettled(end.value + 6000);
</script>

<template>
  <span
    class="accept"
    :class="{ settled }"
    :style="{
      '--ghost': `${ghost}ms`,
      '--start': `${start}ms`,
      '--step': `${step}ms`,
      '--end': `${end}ms`,
    }"
  >
    <span class="sr-only">{{ text }}</span>
    <span class="glyphs" aria-hidden="true">
      <template v-for="(word, wi) in words" :key="wi">
        <span class="word" :class="{ last: wi === words.length - 1 }"
          ><span
            v-for="(l, li) in word"
            :key="li"
            class="ch"
            :class="{
              first: wi === 0 && li === 0,
              final: wi === words.length - 1 && li === word.length - 1,
            }"
            :style="{ '--at': `${l.at}ms` }"
            >{{ l.c }}</span
          ></span
        >{{ wi < words.length - 1 ? ' ' : '' }}
      </template>
    </span>
  </span>
</template>

<style scoped>
.accept {
  display: inline;
}
.glyphs {
  animation: ghost-in 0.5s var(--ease-out) var(--ghost) both;
}
@keyframes ghost-in {
  from {
    opacity: 0;
    filter: blur(10px);
  }
}
.word {
  position: relative;
  display: inline-block;
  white-space: nowrap;
}
.ch {
  position: relative;
  display: inline-block;
  animation: accept 0.6s var(--ease-out) var(--at) both;
}
/* Ghost text first, as the terminal shows a suggestion, then a flash of colour as it lands. */
@keyframes accept {
  0% {
    color: color-mix(in oklab, var(--text) 24%, transparent);
    transform: translateY(0.02em);
  }
  30% {
    color: rgb(var(--glow-2));
    transform: translateY(-0.04em);
  }
  100% {
    color: var(--text);
    transform: none;
  }
}

/* The caret: it waits before the suggestion, then passes from letter to letter. */
.ch::after,
.first::before {
  content: '';
  position: absolute;
  top: 0.14em;
  bottom: 0.1em;
  width: 0.055em;
  border-radius: 0.03em;
  background: var(--accent);
  box-shadow: 0 0 0.25em rgb(var(--glow-1) / 0.8);
  opacity: 0;
}
.ch::after {
  right: -0.03em;
  animation: caret-pass calc(var(--step) * 1.5) steps(1) var(--at);
}
.first::before {
  left: -0.06em;
  animation: caret-wait calc(var(--start) - var(--ghost)) linear var(--ghost) both;
}
.final::after {
  animation: caret-blink 1.05s steps(1) var(--at) 5;
}
@keyframes caret-pass {
  0% {
    opacity: 1;
  }
  100% {
    opacity: 0;
  }
}
@keyframes caret-wait {
  0%,
  30%,
  60% {
    opacity: 1;
  }
  15%,
  45%,
  99% {
    opacity: 0.15;
  }
  100% {
    opacity: 0;
  }
}
@keyframes caret-blink {
  0% {
    opacity: 1;
  }
  50%,
  100% {
    opacity: 0;
  }
}

/* Once played, the animations come off: the letters stay as they ended. */
.settled :is(.glyphs, .ch),
.settled .ch::after,
.settled .first::before {
  animation: none;
}

@media (prefers-reduced-motion: reduce) {
  .glyphs,
  .ch {
    animation: none;
  }
  .ch::after,
  .first::before {
    display: none;
  }
}
</style>
