<!-- SPDX-License-Identifier: GPL-3.0-or-later -->
<script setup lang="ts">
/**
 * A paragraph that streams in word by word, the way the local AI's answers do, with a block
 * cursor riding the edge of the text. When the stream ends, the key phrases light up like
 * syntax highlighting in the terminal: each turns to its own colour and a marker sweeps in
 * under it, one after another.
 *
 * Key phrases are marked in the source as `[phrase|tone]`, with tone one of iris, cyan, mint
 * or rose. Pure CSS once rendered, so it plays exactly once; with reduced motion the text is
 * simply there, highlighted.
 */
import { computed } from 'vue';

import { useSettled } from '../../composables/motion';

const props = withDefaults(
  defineProps<{
    source: string;
    /** When the first word appears. */
    start?: number;
    /** Time between words. */
    step?: number;
  }>(),
  { start: 600, step: 26 },
);

const TONES: Record<string, string> = {
  iris: 'var(--iris-400)',
  cyan: 'var(--cyan-400)',
  mint: 'var(--mint-400)',
  rose: 'var(--rose-400)',
};

interface Token {
  text: string;
  /** Index of the word in the stream; spaces have none. */
  i?: number;
}
interface Segment {
  tokens: Token[];
  tone?: string;
  /** When a key phrase lights up. */
  hl?: number;
}

const parsed = computed(() => {
  const segments: Segment[] = [];
  let n = 0;
  const split = (text: string): Token[] =>
    text
      .split(/(\s+)/)
      .filter(Boolean)
      .map((t) => (/^\s+$/.test(t) ? { text: ' ' } : { text: t, i: n++ }));
  for (const part of props.source.split(/(\[[^\]]+\])/).filter(Boolean)) {
    const m = /^\[([^|\]]+)\|(\w+)\]$/.exec(part);
    if (m) segments.push({ tokens: split(m[1] ?? ''), tone: TONES[m[2] ?? ''] ?? TONES.iris });
    else segments.push({ tokens: split(part) });
  }
  // Highlights follow the stream, one key phrase after another.
  const end = props.start + n * props.step;
  let k = 0;
  for (const s of segments) if (s.tone) s.hl = end + 120 + 170 * k++;
  return { segments, last: n - 1, end: end + 120 + 170 * k + 3000 };
});
/** After the highlights have landed and the cursor has blinked out. */
const settled = useSettled(parsed.value.end);
</script>

<template>
  <span
    class="stream"
    :class="{ settled }"
    :style="{ '--start': `${start}ms`, '--step': `${step}ms` }"
  >
    <template v-for="(seg, si) in parsed.segments" :key="si">
      <span v-if="seg.tone" class="kw" :style="{ '--tone': seg.tone, '--hl': `${seg.hl}ms` }"
        ><template v-for="(t, ti) in seg.tokens" :key="ti"
          ><span
            v-if="t.i !== undefined"
            class="tok"
            :class="{ last: t.i === parsed.last }"
            :style="{ '--i': t.i }"
            >{{ t.text }}</span
          ><template v-else>{{ ' ' }}</template></template
        ></span
      >
      <template v-else>
        <template v-for="(t, ti) in seg.tokens" :key="ti"
          ><span
            v-if="t.i !== undefined"
            class="tok"
            :class="{ last: t.i === parsed.last }"
            :style="{ '--i': t.i }"
            >{{ t.text }}</span
          ><template v-else>{{ ' ' }}</template></template
        >
      </template>
    </template>
  </span>
</template>

<style scoped>
.tok {
  position: relative;
  display: inline-block;
  animation: tok-in 0.7s var(--ease-out) calc(var(--start) + var(--i) * var(--step)) both;
}
@keyframes tok-in {
  from {
    opacity: 0;
    transform: translateY(0.45em);
    filter: blur(5px);
  }
}
/* The block cursor at the edge of the stream: each word holds it for a moment. */
.tok::after {
  content: '';
  position: absolute;
  left: calc(100% + 0.15em);
  top: 0.2em;
  bottom: 0.15em;
  width: 0.5em;
  border-radius: 2px;
  background: var(--accent);
  box-shadow: 0 0 0.6em rgb(var(--glow-1) / 0.7);
  opacity: 0;
  pointer-events: none;
  animation: cursor calc(var(--step) * 1.6) steps(1) calc(var(--start) + var(--i) * var(--step));
}
.tok.last::after {
  animation: cursor-end 0.9s steps(1) calc(var(--start) + var(--i) * var(--step)) 3;
}
@keyframes cursor {
  0% {
    opacity: 1;
  }
  100% {
    opacity: 0;
  }
}
@keyframes cursor-end {
  0% {
    opacity: 1;
  }
  50%,
  100% {
    opacity: 0;
  }
}

/* Key phrases: they take their colour and a marker sweeps in under them. */
.kw {
  --kw-mix: 78%;
  font-weight: 560;
  background-image: linear-gradient(
    color-mix(in oklab, var(--tone) 26%, transparent),
    color-mix(in oklab, var(--tone) 26%, transparent)
  );
  background-repeat: no-repeat;
  background-position: 0 88%;
  background-size: 0% 0.32em;
  animation: kw-in 0.8s var(--ease-out) var(--hl) both;
}
:global(html:not(.dark)) .kw {
  --kw-mix: 52%;
}
@keyframes kw-in {
  from {
    color: var(--text-2);
    background-size: 0% 0.32em;
  }
  to {
    color: color-mix(in oklab, var(--tone) var(--kw-mix), var(--text));
    background-size: 100% 0.32em;
  }
}

/* Once played, the animations come off: words and highlights stay as they ended. */
.settled .tok,
.settled .tok::after {
  animation: none;
}
.settled .kw {
  animation: none;
  color: color-mix(in oklab, var(--tone) var(--kw-mix), var(--text));
  background-size: 100% 0.32em;
}

@media (prefers-reduced-motion: reduce) {
  .tok,
  .kw {
    animation: none;
  }
  .tok::after {
    display: none;
  }
  .kw {
    color: color-mix(in oklab, var(--tone) var(--kw-mix), var(--text));
    background-size: 100% 0.32em;
  }
}
</style>
