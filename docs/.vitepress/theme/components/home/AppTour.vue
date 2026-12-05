<!-- SPDX-License-Identifier: GPL-3.0-or-later -->
<script setup lang="ts">
/**
 * A tour of the real app as a deck of cards. Each chapter is a card with its text and a
 * screenshot; the cards stick below the navigation one after another, so each new card slides
 * up over the last, which sinks back, shrinks and dims beneath it, leaving its edge showing in
 * the stack. As a card arrives its screenshot swings up from a tilt and its text rises in
 * layers (all scrubbed by the scroll); once it has landed, a frame draws itself around the part
 * of the app the chapter is about, the rest of the screen dims, and a sheen runs across it.
 * On narrow screens the cards are a plain list that rises in.
 */
import { withBase } from 'vitepress';
import { onBeforeUnmount, onMounted, ref } from 'vue';

import { addScene } from '../../composables/scroll';

/** A part of a screenshot, in its pixels (2000 × 1250), measured from the image: box and radius. */
interface Hotspot {
  x: number;
  y: number;
  w: number;
  h: number;
  r: number;
  label: string;
}
interface Chapter {
  id: string;
  kicker: string;
  title: string;
  text: string;
  points: string[];
  image: string;
  alt: string;
  hotspot: Hotspot;
  tone: string;
  link: { text: string; href: string };
}

const CHAPTERS: Chapter[] = [
  {
    id: 'terminal',
    kicker: 'Terminal',
    title: 'Everything you reach for, beside the prompt.',
    text: 'Snippets, command history and themes live in a side panel next to your session. Run a snippet in one tab or all of them, or bring back an old command with ↑ or Ctrl+R at the prompt.',
    points: [
      'Tabs and splits with ⌘/Ctrl+T, D and W, every shortcut rebindable',
      'Autocomplete from what is installed, with inline suggestions',
      'Command blocks, syntax highlighting and a prompt that shows the folder and git branch',
    ],
    image: 'terminal',
    alt: 'A terminal session with the snippets side panel open',
    hotspot: { x: 1621, y: 66, w: 359, h: 756, r: 16, label: 'Side panel' },
    tone: 'var(--iris-400)',
    link: { text: 'The terminal', href: '/guide/terminal' },
  },
  {
    id: 'editor',
    kicker: 'Editor',
    title: 'Open the file. Fix it. Commit.',
    text: 'A file you open from the terminal opens in a code editor beside it, on this device or on the server. The project explorer follows your cd, and git shows what changed: stage, commit and switch branches without leaving the tab.',
    points: [
      'Monaco, the editor of VS Code, with Markdown preview and viewers',
      'Language servers in one click, from pinned, checked downloads',
      'Gutter marks, inline blame, file history and branches',
      'Search and replace across the folder',
    ],
    image: 'editor',
    alt: 'A terminal with a file open in an editor pane beside it, and the project explorer showing the git changes, with a commit message ready',
    hotspot: { x: 10, y: 122, w: 332, h: 396, r: 12, label: 'Source control' },
    tone: 'var(--mint-400)',
    link: { text: 'The editor', href: '/guide/editor' },
  },
  {
    id: 'vault',
    kicker: 'Vault',
    title: 'Every host, in one encrypted vault.',
    text: 'Groups pass settings down to their hosts, tags and favourites keep things findable, and the omnibox connects to anything you type, ssh user@host included.',
    points: [
      'Per-setting inheritance',
      'Import from ~/.ssh/config, PuTTY, MobaXterm, SecureCRT',
      'AWS, DigitalOcean and Azure inventory',
    ],
    image: 'hosts',
    alt: 'The hosts view with groups, tagged host cards and the omnibox',
    hotspot: { x: 340, y: 201, w: 1442, h: 55, r: 27, label: 'Omnibox' },
    tone: 'var(--cyan-400)',
    link: { text: 'Hosts & groups', href: '/guide/hosts-and-groups' },
  },
  {
    id: 'workspace',
    kicker: 'Split panes',
    title: 'Four servers. One keystroke.',
    text: 'Split a tab into terminals, file explorers and editors, and broadcast your input to every terminal at once with one click in the title bar.',
    points: [
      'Terminals, file explorers and editors side by side',
      'Broadcast to every terminal',
      'Drag panes anywhere',
    ],
    image: 'workspace',
    alt: 'A split tab with four terminals side by side and broadcast input turned on',
    hotspot: { x: 1862, y: 8, w: 42, h: 42, r: 21, label: 'Broadcast' },
    tone: 'var(--amber-400)',
    link: { text: 'Split panes & broadcast', href: '/guide/workspaces' },
  },
  {
    id: 'agents',
    kicker: 'AI agents',
    title: 'AI agents, on a short leash.',
    text: 'Termwire speaks MCP. Claude Code, Cursor, VS Code or Codex can work on your hosts, but every action waits for your approval, and they never see a credential.',
    points: [
      'Off by default',
      'Per-action approval, read-only mode',
      'Can read your open terminals, with your OK',
      'Every call in the activity log',
    ],
    image: 'agent',
    alt: 'An approval dialog for a command that Claude Code wants to run on a host',
    hotspot: { x: 674, y: 427, w: 652, h: 396, r: 28, label: 'Your call' },
    tone: 'var(--rose-400)',
    link: { text: 'AI agents (MCP)', href: '/guide/ai-agents' },
  },
];

const SHOT_W = 2000;
const SHOT_H = 1250;
/** The gap between the part and the frame drawn round it, in screenshot pixels. */
const GAP = 10;
/**
 * Where a hotspot's label goes: centred under it, or, for a part near the left or right edge of
 * the screenshot, lined up with that edge of the part, so the label stays inside the picture.
 */
const labelAt = (h: Hotspot) => {
  const mid = (h.x + h.w / 2) / SHOT_W;
  const [x, shift] =
    mid < 0.15
      ? [h.x - GAP, '0%']
      : mid > 0.85
        ? [h.x + h.w + GAP, '-100%']
        : [mid * SHOT_W, '-50%'];
  return {
    left: `${(Math.min(Math.max(x, 0), SHOT_W) / SHOT_W) * 100}%`,
    top: `${((h.y + h.h + GAP) / SHOT_H) * 100}%`,
    '--shift': shift,
  };
};
/** The frame round a hotspot, in the screenshot's own pixels (the SVG's viewBox). */
const frame = (h: Hotspot) => ({
  x: h.x - GAP,
  y: h.y - GAP,
  width: h.w + GAP * 2,
  height: h.h + GAP * 2,
  rx: h.r + GAP,
});

/** The heading, word by word: it assembles as the build finishes. */
const TITLE = ['Built', 'like', 'a', 'native', 'app.'];
/** A release build of the real crates, as cargo prints it. */
const BUILD = [
  { kind: 'crate', verb: 'Compiling', what: 'vault v1.0.0' },
  { kind: 'crate', verb: 'Compiling', what: 'ssh-engine v1.0.0' },
  { kind: 'crate', verb: 'Compiling', what: 'sftp-engine v1.0.0' },
  { kind: 'crate', verb: 'Compiling', what: 'term-intel v1.0.0' },
  { kind: 'crate', verb: 'Compiling', what: 'hw-keys v1.0.0' },
  { kind: 'crate', verb: 'Compiling', what: 'termwire v1.0.0' },
  { kind: 'done', verb: 'Finished', what: '`release` profile [optimized]' },
  { kind: 'done', verb: 'Bundled', what: 'macOS · Windows · Linux · iOS · Android' },
];
const head = ref<HTMLElement | null>(null);

const cards = ref<HTMLElement[]>([]);
let removers: (() => void)[] = [];

onMounted(() => {
  // --bp: how far the build has got, from the head entering the viewport to its top third.
  if (head.value)
    removers.push(addScene(head.value, { mode: 'enter', enterEnd: 0.3, prop: '--bp' }));
  const arrived = CHAPTERS.map(() => 0);
  // Only wide screens stack the cards; on narrow ones a card stays live once it has arrived.
  const stacked = window.matchMedia('(min-width: 961px)');
  // How far each card has sunk into the stack: the sum of how far every later card has arrived.
  const restack = () => {
    let below = 0;
    for (let i = cards.value.length - 1; i >= 0; i--) {
      const el = cards.value[i];
      if (!el) continue;
      el.style.setProperty('--depth', below.toFixed(3));
      el.classList.toggle('live', (arrived[i] ?? 0) > 0.97 && (!stacked.matches || below < 0.5));
      below += arrived[i] ?? 0;
    }
  };
  cards.value.forEach((el, i) => {
    removers.push(
      addScene(el, {
        mode: 'enter',
        enterEnd: 0.14,
        prop: '--in',
        onProgress: (p) => {
          arrived[i] = p;
          restack();
        },
      }),
    );
  });
});
onBeforeUnmount(() => removers.forEach((r) => r()));

const src = (name: string) => withBase(`/screens/${name}.webp`);
</script>

<template>
  <section id="tour" class="tour">
    <div ref="head" class="head container">
      <div class="head-copy">
        <p class="eyebrow">tour</p>
        <h2 class="h-section title">
          <span class="sr-only">Built like a native app. Because it is one.</span>
          <span class="built" aria-hidden="true"
            ><template v-for="(w, wi) in TITLE" :key="wi"
              ><span class="w" :style="{ '--w': wi }">{{ w }}</span
              >{{ wi < TITLE.length - 1 ? ' ' : '' }}</template
            ></span
          >
          <span class="h-soft because" aria-hidden="true">Because it is one.</span>
        </h2>
        <p class="lede">
          A Rust core does everything that touches a secret; a fast, keyboard-first interface does
          the rest. Here is the real thing.
        </p>
      </div>
      <!-- The build, scrubbed by the scroll: the app compiles as the section comes in. -->
      <div class="build mono" aria-hidden="true">
        <div class="build-bar"><i /><i /><i /><span>cargo tauri build --release</span></div>
        <div class="build-log">
          <p
            v-for="(l, i) in BUILD"
            :key="i"
            class="build-line"
            :class="l.kind"
            :style="{ '--i': i }"
          >
            <b>{{ l.verb }}</b> {{ l.what }}<em v-if="l.kind === 'crate'">✓</em>
          </p>
        </div>
        <div class="build-progress"><span /></div>
      </div>
    </div>

    <div class="deck container">
      <article
        v-for="(c, i) in CHAPTERS"
        :key="c.id"
        :ref="
          (el) => {
            if (el) cards[i] = el as HTMLElement;
          }
        "
        class="card"
        :style="{ '--i': i, '--tone': c.tone }"
      >
        <div class="copy">
          <p class="kicker mono">
            <span class="count">0{{ i + 1 }} / 0{{ CHAPTERS.length }}</span
            >{{ c.kicker }}
          </p>
          <h3>{{ c.title }}</h3>
          <p class="text">{{ c.text }}</p>
          <ul>
            <li v-for="p in c.points" :key="p">{{ p }}</li>
          </ul>
          <a :href="withBase(c.link.href)" class="more">{{ c.link.text }} →</a>
        </div>
        <figure class="shot">
          <img :src="src(c.image)" :alt="c.alt" loading="lazy" width="2000" height="1250" />
          <svg
            class="focus"
            :viewBox="`0 0 ${SHOT_W} ${SHOT_H}`"
            preserveAspectRatio="none"
            aria-hidden="true"
          >
            <defs>
              <mask :id="`tour-mask-${c.id}`">
                <rect :width="SHOT_W" :height="SHOT_H" fill="#fff" />
                <rect v-bind="frame(c.hotspot)" fill="#000" />
              </mask>
            </defs>
            <rect class="dim" :width="SHOT_W" :height="SHOT_H" :mask="`url(#tour-mask-${c.id})`" />
            <rect class="ring" v-bind="frame(c.hotspot)" pathLength="100" />
          </svg>
          <span class="label mono" :style="labelAt(c.hotspot)" aria-hidden="true">{{
            c.hotspot.label
          }}</span>
          <span class="sheen" aria-hidden="true" />
        </figure>
      </article>
    </div>
  </section>
</template>

<style scoped>
.tour {
  position: relative;
  padding: 120px 0 80px;
}
.head {
  --bp: 1;
  display: grid;
  grid-template-columns: minmax(0, 1.25fr) minmax(0, 1fr);
  align-items: end;
  gap: clamp(28px, 5vw, 72px);
}
.head-copy {
  display: grid;
  justify-items: start;
  gap: 18px;
}
.head .lede {
  max-width: 620px;
  opacity: clamp(0, var(--bp) * 3 - 2, 1);
  transform: translate3d(0, calc((1 - var(--bp)) * 24px), 0);
}

/*
 * The heading assembles as the build runs: each word drops into place out of a blur and a tilt,
 * one after another, and the second line lands with a stamp once the build has finished. The
 * perspective is on the line the words are in: it only reaches an element's own children.
 */
.built {
  display: block;
  perspective: 900px;
}
.w {
  --t: clamp(0, var(--bp) * 2.1 - var(--w) * 0.2, 1);
  display: inline-block;
  transform-origin: 50% 100%;
  transform: translate3d(0, calc((1 - var(--t)) * -0.5em), 0) rotateX(calc((1 - var(--t)) * 80deg));
  opacity: var(--t);
}
.because {
  --t: clamp(0, (var(--bp) - 0.82) * 6, 1);
  /* At 135% it lands back to its size: it comes from near the viewer, not a scale (see .card). */
  --zoom: calc(1.35 - var(--t) * 0.35);
  display: inline-block;
  transform: perspective(1000px) translateZ(calc(1000px - 1000px / var(--zoom)));
  transform-origin: 0 60%;
  opacity: var(--t);
}

/* The build log, in a small terminal window. */
.build {
  align-self: center;
  overflow: hidden;
  border-radius: 16px;
  border: 1px solid var(--border-strong);
  background: color-mix(in oklab, var(--code-bg) 92%, transparent);
  box-shadow:
    0 30px 70px -30px rgb(0 0 0 / 0.6),
    0 0 80px -40px rgb(var(--glow-1) / 0.7);
  font-size: 12.5px;
  transform: perspective(1200px) rotateY(calc((1 - var(--bp)) * -18deg))
    translate3d(calc((1 - var(--bp)) * 60px), 0, 0);
  opacity: clamp(0, var(--bp) * 4, 1);
}
.build-bar {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 10px 14px;
  border-bottom: 1px solid var(--border);
  color: var(--text-3);
}
.build-bar i {
  width: 9px;
  height: 9px;
  border-radius: 50%;
  background: var(--surface-3);
}
.build-bar span {
  margin-left: 8px;
}
.build-bar span::before {
  content: '$ ';
  color: var(--accent);
}
.build-log {
  display: grid;
  gap: 3px;
  padding: 14px 16px 10px;
}
/* Each line prints when the build gets to it. */
.build-line {
  --t: clamp(0, (var(--bp) * 9.5 - var(--i) - 0.6) * 2, 1);
  display: flex;
  gap: 8px;
  margin: 0;
  white-space: nowrap;
  color: var(--text-2);
  opacity: var(--t);
  transform: translate3d(calc((1 - var(--t)) * -10px), 0, 0);
}
.build-line b {
  min-width: 9ch;
  text-align: right;
  font-weight: 600;
  color: var(--mint-400);
}
.build-line.done b {
  color: var(--cyan-400);
}
.build-line em {
  margin-left: auto;
  font-style: normal;
  color: var(--mint-400);
}
.build-progress {
  height: 3px;
  margin: 4px 16px 16px;
  border-radius: 3px;
  background: var(--surface-3);
  overflow: hidden;
}
.build-progress span {
  display: block;
  height: 100%;
  background: linear-gradient(90deg, var(--accent), var(--accent-2), var(--mint-400));
  transform-origin: left;
  transform: scaleX(var(--bp));
}

/* -------------------------------------------------------------- the deck */
.deck {
  --stick: calc(var(--vp-nav-height, 64px) + 28px);
  margin-top: 56px;
}
/*
 * Every card sticks a little lower than the one before, so the stack keeps an edge of each.
 * --in: how far this card has arrived (0 … 1); --depth: how far it has sunk under later cards.
 */
.card {
  --in: 1;
  --depth: 0;
  position: sticky;
  top: calc(var(--stick) + var(--i) * 14px);
  display: grid;
  grid-template-columns: minmax(0, 0.85fr) minmax(0, 1.5fr);
  align-items: center;
  gap: clamp(28px, 4vw, 56px);
  height: min(calc(100svh - var(--stick) - 90px), 640px);
  min-height: 460px;
  margin-bottom: 34vh;
  padding: clamp(28px, 3.4vw, 48px);
  border-radius: 28px;
  border: 1px solid color-mix(in oklab, var(--tone) 28%, var(--border));
  background:
    radial-gradient(
      70% 90% at 100% 0%,
      color-mix(in oklab, var(--tone) 16%, transparent),
      transparent 70%
    ),
    linear-gradient(160deg, color-mix(in oklab, var(--tone) 7%, var(--bg-elev)), var(--bg-elev) 55%);
  box-shadow:
    0 -1px 0 color-mix(in oklab, var(--tone) 40%, transparent) inset,
    0 40px 90px -30px rgb(0 0 0 / 0.55);
  overflow: hidden;
  isolation: isolate;
  transform-origin: 50% 0;
  /*
   * It shrinks a little for each card that covers it: as a move away from the viewer under a
   * perspective of its own, not a scale(). Both look the same, but Safari repaints a layer whose
   * scale changes, and this one changes on every frame of the scroll (see depthZoom.ts).
   */
  --zoom: calc(1 - min(var(--depth), 3) * 0.045);
  transform: translate3d(0, calc(var(--depth) * -10px), 0) perspective(1000px)
    translateZ(calc(1000px - 1000px / var(--zoom)));
  will-change: transform;
}
.card:last-child {
  margin-bottom: 0;
}
/* Sunk cards dim under a veil of the page colour, so the stack reads front to back. */
.card::after {
  content: '';
  position: absolute;
  inset: 0;
  z-index: 3;
  border-radius: inherit;
  background: var(--bg);
  opacity: min(0.72, calc(var(--depth) * 0.5));
  pointer-events: none;
}
/* ------------------------------------------------------------------- copy */
/* The copy rises in layers as the card arrives: further down the card, further to travel. */
.copy > * {
  --k: 0;
  transform: translate3d(0, calc((1 - var(--in)) * (40px + var(--k) * 26px)), 0);
  opacity: clamp(0, calc(var(--in) * 2.2 - var(--k) * 0.22), 1);
}
.copy > :nth-child(2) {
  --k: 1;
}
.copy > :nth-child(3) {
  --k: 2;
}
.copy > :nth-child(4) {
  --k: 3;
}
.copy > :nth-child(5) {
  --k: 4;
}
.kicker {
  display: flex;
  align-items: center;
  gap: 12px;
  font-size: 12.5px;
  font-weight: 600;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: color-mix(in oklab, var(--tone) 75%, var(--text));
}
.count {
  padding: 4px 9px;
  border-radius: 999px;
  border: 1px solid color-mix(in oklab, var(--tone) 40%, transparent);
  background: color-mix(in oklab, var(--tone) 12%, transparent);
  letter-spacing: 0.04em;
}
.copy h3 {
  margin-top: 16px;
  font-size: clamp(28px, 3vw, 42px);
  line-height: 1.06;
  letter-spacing: -0.035em;
  font-weight: 600;
  text-wrap: balance;
}
.text {
  margin-top: 14px;
  color: var(--text-2);
  font-size: 16px;
  line-height: 1.65;
}
.copy ul {
  list-style: none;
  padding: 0;
  margin: 16px 0 0;
  display: grid;
  gap: 7px;
}
.copy li {
  display: flex;
  gap: 10px;
  font-size: 14.5px;
  color: var(--text-2);
}
.copy li::before {
  content: '';
  flex: none;
  width: 6px;
  height: 6px;
  margin-top: 9px;
  border-radius: 2px;
  background: var(--tone);
  transform: rotate(45deg);
}
.more {
  display: inline-block;
  margin-top: 18px;
  padding: 4px 0;
  font-weight: 550;
  font-size: 14.5px;
  color: color-mix(in oklab, var(--tone) 80%, var(--text));
}
.more:hover {
  text-decoration: underline;
  text-underline-offset: 4px;
}

/* ------------------------------------------------------------- screenshot */
/* It swings up from a tilt as the card arrives. */
.shot {
  position: relative;
  margin: 0;
  aspect-ratio: 16 / 10;
  border-radius: 14px;
  border: 1px solid rgb(255 255 255 / 0.12);
  background: #0d0c12;
  box-shadow:
    0 30px 70px -20px rgb(0 0 0 / 0.6),
    0 0 90px -30px color-mix(in oklab, var(--tone) 70%, transparent);
  overflow: hidden;
  transform-origin: 50% 100%;
  /*
   * Growing from 94% as it swings up, by coming closer to the eye of its own perspective rather
   * than by a scale() (see .card): the move towards the eye, and the rise divided by the growth.
   */
  --zoom: calc(0.94 + var(--in) * 0.06);
  transform: perspective(1400px)
    translate3d(0, calc((1 - var(--in)) * 90px / var(--zoom)), calc(1400px - 1400px / var(--zoom)))
    rotateX(calc((1 - var(--in)) * 22deg));
}
.shot img {
  display: block;
  width: 100%;
  height: 100%;
  object-fit: cover;
}
.focus {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
}
.dim {
  fill: rgb(4 3 10 / 0.5);
  opacity: 0;
  transition: opacity 0.9s var(--ease-out) 0.35s;
}
/* The frame draws itself round the hotspot once the card has landed. */
.ring {
  fill: none;
  stroke: var(--tone);
  stroke-width: 2;
  vector-effect: non-scaling-stroke;
  stroke-dasharray: 100;
  stroke-dashoffset: 100;
  filter: drop-shadow(0 0 6px var(--tone));
  transition: stroke-dashoffset 1.1s var(--ease-in-out);
}
.label {
  position: absolute;
  padding: 3px 10px;
  border-radius: 999px;
  background: var(--tone);
  color: #0b0a10;
  font-size: 12px;
  font-weight: 700;
  white-space: nowrap;
  opacity: 0;
  transform: translate(var(--shift, -50%), 4px) scale(0.85);
  transition:
    opacity 0.4s var(--ease-out) 0.9s,
    transform 0.6s var(--ease-spring) 0.9s;
}
.sheen {
  position: absolute;
  inset: -10% auto -10% 0;
  width: 40%;
  background: linear-gradient(
    100deg,
    transparent,
    rgb(255 255 255 / 0.1) 45%,
    rgb(255 255 255 / 0.16) 50%,
    transparent 60%
  );
  transform: translateX(-120%) skewX(-12deg);
  pointer-events: none;
}
.card.live .dim {
  opacity: 1;
}
.card.live .ring {
  stroke-dashoffset: 0;
}
.card.live .label {
  opacity: 1;
  transform: translate(var(--shift, -50%), 10px) scale(1);
}
.card.live .sheen {
  transition: transform 1.3s var(--ease-in-out) 0.15s;
  transform: translateX(320%) skewX(-12deg);
}

/* ---------------------------------------------------------- small screens */
@media (max-width: 960px) {
  .head {
    grid-template-columns: 1fr;
  }
  .build {
    font-size: 11px;
  }
  .deck {
    display: grid;
    gap: 24px;
    margin-top: 40px;
  }
  .card {
    position: relative;
    top: auto;
    grid-template-columns: 1fr;
    height: auto;
    min-height: 0;
    margin: 0;
    padding: 26px 20px 20px;
    transform: none;
  }
  .card::after {
    display: none;
  }
}

@media (prefers-reduced-motion: reduce) {
  .card {
    position: relative;
    top: auto;
    margin-bottom: 32px;
    transform: none;
  }
  .card::after,
  .sheen {
    display: none;
  }
  .copy > *,
  .shot,
  .w,
  .because,
  .build,
  .build-line,
  .head .lede {
    transform: none;
    opacity: 1;
  }
  .ring,
  .dim,
  .label {
    transition: none;
  }
  .ring {
    stroke-dashoffset: 0;
  }
  .dim,
  .label {
    opacity: 1;
  }
  .label {
    transform: translate(var(--shift, -50%), 10px);
  }
}
</style>
