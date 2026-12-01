<!-- SPDX-License-Identifier: GPL-3.0-or-later -->
<script setup lang="ts">
/**
 * The terminal's inline AI, played out. At the prompt someone types `#` and a request in plain
 * words and presses Enter; the request shimmers while the model on the device thinks, then the
 * words morph into the shell command letter by letter, each letter spinning through a few
 * random characters before it lands, coloured like the terminal colours it. A risk rating and
 * "inserted · not run" follow, and Ctrl+C clears the line for the next request.
 *
 * It plays only while in view; with reduced motion the first answer simply sits there.
 */
import { Cpu, KeyRound, ShieldCheck, Sparkles } from '@lucide/vue';
import { withBase } from 'vitepress';
import { computed, onBeforeUnmount, ref, watch } from 'vue';

import { prefersReducedMotion, useInView } from '../../composables/motion';

interface Example {
  ask: string;
  cmd: string;
  risk: 'low' | 'medium';
}
const EXAMPLES: Example[] = [
  {
    ask: 'find the 10 largest files in /var/log',
    cmd: 'du -ah /var/log | sort -rh | head -10',
    risk: 'low',
  },
  { ask: "what's listening on port 443", cmd: "sudo ss -ltnp 'sport = :443'", risk: 'low' },
  {
    ask: 'restart nginx if its config is valid',
    cmd: 'sudo nginx -t && sudo systemctl restart nginx',
    risk: 'medium',
  },
];

type Kind = 'ask' | 'cmd' | 'flag' | 'op' | 'str' | 'arg' | 'scr' | 'gone';
interface Cell {
  ch: string;
  kind: Kind;
}

/** Colours a command the way the terminal's highlighter would: programs, flags, operators. */
function highlight(cmd: string): Kind[] {
  const kinds: Kind[] = [];
  let expectCmd = true;
  let quote = '';
  for (const word of cmd.split(/(\s+)/)) {
    let kind: Kind;
    if (/^\s+$/.test(word)) kind = 'arg';
    else if (quote || /^['"]/.test(word)) kind = 'str';
    else if (/^(\||&&|;|>|<)$/.test(word)) kind = 'op';
    else if (word.startsWith('-')) kind = 'flag';
    else if (expectCmd) kind = 'cmd';
    else kind = 'arg';
    if (/^['"]/.test(word) && !quote) quote = word[0]!;
    if (quote && word.length > 1 && word.endsWith(quote)) quote = '';
    if (!/^\s+$/.test(word)) expectCmd = kind === 'op' || word === 'sudo';
    for (let i = 0; i < word.length; i++) kinds.push(kind);
  }
  return kinds;
}

const GLYPHS = 'abcdefghijklmnopqrstuvwxyz0123456789-_/|&$*.:';

const root = ref<HTMLElement | null>(null);
const inView = useInView(root, '0px');

const hash = ref(false);
const cells = ref<Cell[]>([]);
const phase = ref<'idle' | 'typing' | 'enter' | 'thinking' | 'morph' | 'done'>('idle');
const example = ref(0);
const history = ref<string[]>([]);
const risk = computed(() => EXAMPLES[example.value]?.risk ?? 'low');

let run = 0;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function showFinal(i: number) {
  const ex = EXAMPLES[i]!;
  const kinds = highlight(ex.cmd);
  hash.value = false;
  cells.value = [...ex.cmd].map((ch, k) => ({ ch, kind: kinds[k] ?? 'arg' }));
  example.value = i;
  phase.value = 'done';
}

async function play() {
  const id = ++run;
  const alive = () => id === run;
  let i = example.value;
  for (;;) {
    const ex = EXAMPLES[i % EXAMPLES.length]!;
    example.value = i % EXAMPLES.length;
    // Type "# " and the request.
    phase.value = 'typing';
    cells.value = [];
    hash.value = false;
    await sleep(500);
    if (!alive()) return;
    hash.value = true;
    await sleep(260);
    for (const ch of ex.ask) {
      if (!alive()) return;
      cells.value = [...cells.value, { ch, kind: 'ask' }];
      await sleep(ch === ' ' ? 70 : 28 + Math.random() * 40);
    }
    // Enter, and the model thinks.
    await sleep(350);
    if (!alive()) return;
    phase.value = 'enter';
    await sleep(260);
    phase.value = 'thinking';
    await sleep(1300);
    if (!alive()) return;
    // The words morph into the command: a wave from left to right, each letter spinning first.
    phase.value = 'morph';
    hash.value = false;
    const kinds = highlight(ex.cmd);
    const from = [...ex.ask];
    const to = [...ex.cmd];
    const n = Math.max(from.length, to.length);
    const start = performance.now();
    for (;;) {
      if (!alive()) return;
      const t = performance.now() - start;
      let settled = true;
      const next: Cell[] = [];
      for (let k = 0; k < n; k++) {
        const at = k * 16;
        if (t < at) {
          settled = false;
          next.push({ ch: from[k] ?? ' ', kind: from[k] ? 'ask' : 'gone' });
        } else if (t < at + 260) {
          settled = false;
          const ch = GLYPHS[(Math.random() * GLYPHS.length) | 0] ?? 'x';
          next.push({ ch: to[k] === ' ' ? ' ' : ch, kind: 'scr' });
        } else if (k < to.length) {
          next.push({ ch: to[k]!, kind: kinds[k] ?? 'arg' });
        }
      }
      cells.value = next;
      if (settled) break;
      await sleep(34);
    }
    phase.value = 'done';
    await sleep(3400);
    if (!alive()) return;
    // Ctrl+C: the line goes up into the scrollback, and the prompt is clear again.
    history.value = [...history.value, `${ex.cmd}^C`].slice(-2);
    i += 1;
  }
}

watch(inView, (v) => {
  if (prefersReducedMotion()) {
    if (v && phase.value === 'idle') showFinal(0);
    return;
  }
  if (v) void play();
  else run++;
});
onBeforeUnmount(() => run++);

const FACTS = [
  {
    icon: Cpu,
    title: 'On this device',
    text: 'Qwen2.5-Coder runs locally through llama.cpp. Nothing you type leaves the device.',
  },
  {
    icon: KeyRound,
    title: 'Nothing runs by itself',
    text: 'The command replaces your question at the prompt. You read it, you press Enter.',
  },
  {
    icon: ShieldCheck,
    title: 'Rated before you run it',
    text: 'A deterministic checker rates every command low, medium, high or critical.',
  },
];
</script>

<template>
  <section ref="root" class="ask" aria-labelledby="ask-title">
    <div class="layout container">
      <div class="copy">
        <p class="eyebrow" v-reveal>Inline AI</p>
        <h2 id="ask-title" class="h-section" v-reveal="80">
          Type <span class="hash mono">#</span>.
          <span class="h-soft">Say what you want.</span>
        </h2>
        <p class="lede" v-reveal="160">
          Start a line with # and describe the command in plain words. A small model on your device
          writes it in place of your question. Off by default, and offline once it is set up.
        </p>
        <ul class="facts">
          <li v-for="(f, i) in FACTS" :key="f.title" v-reveal="220 + i * 80">
            <span class="fact-icon"><component :is="f.icon" :size="18" /></span>
            <span>
              <strong>{{ f.title }}</strong>
              <span>{{ f.text }}</span>
            </span>
          </li>
        </ul>
        <a :href="withBase('/guide/local-ai')" class="more" v-reveal="460"
          >How the local AI works →</a
        >
      </div>

      <div class="term" :class="`is-${phase}`" v-reveal="120">
        <div class="bar">
          <i /><i /><i />
          <span class="mono">deploy@api-prod-eu-1</span>
          <span class="model mono" :class="{ busy: phase === 'thinking' }"
            ><Sparkles :size="12" /> local model</span
          >
        </div>
        <div class="body mono" aria-hidden="true">
          <p class="line old">
            <span class="ps">~ ❯</span>{{ ' ' }}<span class="k-cmd">tail</span>{{ ' '
            }}<span class="k-flag">-n</span>{{ ' 2 /var/log/syslog' }}
          </p>
          <p class="out">Dec 01 17:42:10 api-prod-eu-1 kernel: EXT4-fs warning: disk usage 91%</p>
          <p class="out">Dec 01 17:42:11 api-prod-eu-1 systemd[1]: Started logrotate.service</p>
          <p v-for="(h, k) in history" :key="k + h" class="line old">
            <span class="ps">~ ❯</span>{{ ' ' + h }}
          </p>
          <p class="line now">
            <span class="ps">~ ❯</span>{{ ' ' }}<span v-if="hash" class="k-hash">#</span
            ><span v-if="hash">{{ ' ' }}</span
            ><span class="cells" :class="{ shimmer: phase === 'thinking' }"
              ><span v-for="(c, k) in cells" :key="k" :class="`k-${c.kind}`">{{ c.ch }}</span></span
            ><span class="caret" /><kbd v-if="phase === 'enter'" class="enter">⏎</kbd>
          </p>
          <p class="status">
            <span v-if="phase === 'thinking'" class="thinking"
              ><i /><i /><i /> thinking on this device…</span
            >
            <span v-else-if="phase === 'done'" class="verdict">
              <span class="risk" :class="`risk-${risk}`">{{ risk }} risk</span>
              <span>inserted · not run · ⏎ to run</span>
            </span>
          </p>
        </div>
        <p class="sr-only">
          Example: typing "# {{ EXAMPLES[0]!.ask }}" and pressing Enter puts "{{
            EXAMPLES[0]!.cmd
          }}" at the prompt, without running it.
        </p>
      </div>
    </div>
  </section>
</template>

<style scoped>
.ask {
  position: relative;
  padding: 120px 0;
}
.layout {
  display: grid;
  grid-template-columns: minmax(0, 0.9fr) minmax(0, 1.25fr);
  align-items: center;
  gap: clamp(32px, 5vw, 72px);
}
.copy {
  display: grid;
  justify-items: start;
  gap: 18px;
}
.hash {
  display: inline-grid;
  place-items: center;
  width: 1.05em;
  height: 1.05em;
  border-radius: 0.22em;
  font-size: 0.9em;
  color: var(--on-accent);
  background: linear-gradient(135deg, var(--accent-strong), var(--accent));
  box-shadow: 0 0 0.5em rgb(var(--glow-1) / 0.6);
  vertical-align: 0.06em;
}
.facts {
  display: grid;
  gap: 14px;
  margin: 8px 0 0;
  padding: 0;
  list-style: none;
}
.facts li {
  display: flex;
  gap: 14px;
}
.fact-icon {
  display: grid;
  place-items: center;
  flex: none;
  width: 36px;
  height: 36px;
  border-radius: 11px;
  border: 1px solid var(--border);
  color: var(--accent);
  background: var(--accent-soft);
}
.facts strong {
  display: block;
  font-size: 15px;
  font-weight: 600;
}
.facts li span span {
  display: block;
  margin-top: 2px;
  font-size: 14px;
  line-height: 1.5;
  color: var(--text-2);
}
.more {
  font-weight: 550;
  font-size: 14.5px;
  color: var(--accent);
}
.more:hover {
  text-decoration: underline;
  text-underline-offset: 4px;
}

/* --------------------------------------------- terminal (dark in both themes) */
.term {
  overflow: hidden;
  border-radius: 18px;
  border: 1px solid var(--border-strong);
  background:
    radial-gradient(70% 60% at 100% 0%, rgb(var(--glow-1) / 0.16), transparent 70%), #0e0c16;
  box-shadow:
    0 40px 90px -30px rgb(0 0 0 / 0.6),
    0 0 120px -50px rgb(var(--glow-1) / 0.8);
  color: #e9e7f2;
}
.bar {
  display: flex;
  align-items: center;
  gap: 7px;
  padding: 11px 14px;
  border-bottom: 1px solid rgb(255 255 255 / 0.08);
  font-size: 12px;
  color: rgb(255 255 255 / 0.5);
}
.bar i {
  width: 10px;
  height: 10px;
  border-radius: 50%;
  background: rgb(255 255 255 / 0.14);
}
.bar .mono:first-of-type {
  margin-left: 8px;
}
.model {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  margin-left: auto;
  padding: 3px 9px;
  border-radius: 999px;
  border: 1px solid rgb(255 255 255 / 0.1);
  transition:
    color 0.3s,
    border-color 0.3s,
    box-shadow 0.3s;
}
.model.busy {
  color: #fff;
  border-color: var(--accent);
  box-shadow: 0 0 16px rgb(var(--glow-1) / 0.6);
}
.body {
  display: grid;
  align-content: start;
  gap: 4px;
  min-height: 250px;
  padding: 18px 20px 20px;
  font-size: 14.5px;
  line-height: 1.6;
}
.body p {
  margin: 0;
  overflow-wrap: anywhere;
}
/* Letters of the live line are spans, spaces included: keep every one of them. */
.cells {
  white-space: pre-wrap;
}
.ps {
  color: var(--mint-400);
}
.out {
  color: rgb(255 255 255 / 0.45);
}
.old {
  color: rgb(255 255 255 / 0.55);
}
.now {
  margin-top: 6px;
}

/* The # that hands the line to the model. */
.k-hash {
  padding: 0 0.15em;
  border-radius: 4px;
  color: #fff;
  background: rgb(var(--glow-1) / 0.35);
  box-shadow: 0 0 12px rgb(var(--glow-1) / 0.6);
  animation: hash-in 0.4s var(--ease-spring) both;
}
@keyframes hash-in {
  from {
    opacity: 0;
    transform: scale(1.6);
  }
}
.k-ask {
  color: #d9d4ff;
  font-style: italic;
}
/* The model thinking: a light runs over the request. */
.cells.shimmer {
  background: linear-gradient(
    100deg,
    #d9d4ff 30%,
    #fff 45%,
    rgb(var(--glow-2)) 50%,
    #fff 55%,
    #d9d4ff 70%
  );
  background-size: 250% 100%;
  -webkit-background-clip: text;
  background-clip: text;
  animation: shimmer 1.1s linear infinite;
}
.cells.shimmer .k-ask {
  color: transparent;
}
@keyframes shimmer {
  from {
    background-position: 100% 0;
  }
  to {
    background-position: -150% 0;
  }
}
.k-scr {
  color: var(--accent);
  text-shadow: 0 0 8px rgb(var(--glow-1) / 0.9);
}
.k-gone {
  color: transparent;
}
.k-cmd {
  color: var(--mint-400);
  font-weight: 600;
}
.k-flag {
  color: var(--cyan-400);
}
.k-op {
  color: var(--rose-400);
}
.k-str {
  color: var(--amber-400);
}
.k-arg {
  color: #e9e7f2;
}
.caret {
  display: inline-block;
  width: 0.6em;
  height: 1.15em;
  margin-left: 1px;
  vertical-align: -0.22em;
  background: var(--accent);
  animation: caret 1s steps(1) infinite;
}
.is-thinking .caret,
.is-morph .caret {
  opacity: 0;
  animation: none;
}
@keyframes caret {
  50% {
    opacity: 0;
  }
}
.enter {
  margin-left: 10px;
  padding: 1px 7px;
  border-radius: 6px;
  border: 1px solid var(--accent);
  background: var(--accent-soft);
  color: #fff;
  font-size: 12px;
  animation: press 0.26s var(--ease-out) both;
}
@keyframes press {
  from {
    transform: translateY(-3px) scale(1.2);
    opacity: 0;
  }
}
.status {
  min-height: 2em;
  margin-top: 10px !important;
  font-size: 12.5px;
  color: rgb(255 255 255 / 0.55);
}
.thinking {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}
.thinking i {
  width: 5px;
  height: 5px;
  border-radius: 50%;
  background: var(--accent);
  animation: dot 0.9s var(--ease-in-out) infinite;
}
.thinking i:nth-child(2) {
  animation-delay: 0.15s;
}
.thinking i:nth-child(3) {
  animation-delay: 0.3s;
  margin-right: 6px;
}
@keyframes dot {
  50% {
    transform: translateY(-4px);
    opacity: 0.4;
  }
}
.verdict {
  display: inline-flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px;
  animation: verdict-in 0.5s var(--ease-out) both;
}
@keyframes verdict-in {
  from {
    opacity: 0;
    transform: translateY(6px);
  }
}
.risk {
  padding: 2px 9px;
  border-radius: 999px;
  font-weight: 600;
  text-transform: uppercase;
  letter-spacing: 0.06em;
  font-size: 11px;
}
.risk-low {
  color: var(--mint-400);
  background: color-mix(in oklab, var(--mint-400) 16%, transparent);
}
.risk-medium {
  color: var(--amber-400);
  background: color-mix(in oklab, var(--amber-400) 16%, transparent);
}

@media (max-width: 960px) {
  .layout {
    grid-template-columns: 1fr;
  }
  .body {
    min-height: 230px;
    font-size: 12.5px;
    padding: 14px;
  }
}
@media (prefers-reduced-motion: reduce) {
  .caret,
  .k-hash,
  .verdict {
    animation: none;
  }
}
</style>
