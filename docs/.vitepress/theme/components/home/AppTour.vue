<!-- SPDX-License-Identifier: GPL-3.0-or-later -->
<script setup lang="ts">
/**
 * A scroll-driven tour of the real app. The screenshot stage stays pinned while the chapters
 * scroll past; each chapter cross-fades to its screenshot and moves a pulsing hotspot onto the
 * part of the UI it talks about. Screens change with a 3D page turn: the outgoing one tilts back
 * and sinks, the next rises into place. On narrow screens every chapter shows its own screenshot.
 *
 * The stage is a camera on the scroll: as a chapter crosses the middle of the viewport the
 * screenshot zooms towards the part of the app it is about and the spotlight around it deepens,
 * then pulls back out between chapters, where the page turns. Each chapter has its own light
 * behind the stage, and the chapters hang on a timeline that fills as they pass.
 */
import { withBase } from 'vitepress';
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';

import { addScene } from '../../composables/scroll';
import PhoneMockup from '../PhoneMockup.vue';

interface Hotspot {
  x: number;
  y: number;
  w: number;
  h: number;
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
  hotspot?: Hotspot;
  phones?: boolean;
  link: { text: string; href: string };
}

const CHAPTERS: Chapter[] = [
  {
    id: 'terminal',
    kicker: 'Terminal',
    title: 'Everything you reach for, beside the prompt.',
    text: 'Snippets, command history, themes and the local AI live in a side panel next to your session. Run a snippet in one tab or all of them, or bring back an old command with Ctrl+R.',
    points: [
      'Tabs and splits with ⌘/Ctrl+T, D and W, every shortcut rebindable',
      'Autocomplete from what is installed, with inline suggestions',
      'Command blocks, syntax highlighting and Ctrl+R history search',
    ],
    image: 'terminal',
    alt: 'A terminal session with the snippets side panel open',
    hotspot: { x: 80.2, y: 5.6, w: 19.2, h: 59, label: 'Side panel' },
    link: { text: 'The terminal', href: '/guide/terminal' },
  },
  {
    id: 'vault',
    kicker: 'Vault',
    title: 'Every host, in one encrypted vault.',
    text: 'Groups pass settings down to their hosts, tags and favourites keep things findable, and the omnibox connects to anything you type — ssh user@host included.',
    points: [
      'Per-setting inheritance',
      'Import from ~/.ssh/config, PuTTY, MobaXterm, SecureCRT',
      'AWS, DigitalOcean and Azure inventory',
    ],
    image: 'hosts',
    alt: 'The hosts view with groups, tagged host cards and the omnibox',
    hotspot: { x: 17, y: 16.3, w: 72.4, h: 3.8, label: 'Omnibox' },
    link: { text: 'Hosts & groups', href: '/guide/hosts-and-groups' },
  },
  {
    id: 'workspace',
    kicker: 'Workspaces',
    title: 'Four servers. One keystroke.',
    text: 'Split a workspace into panes and broadcast your input to every one of them. Save the layout and bring the whole set back tomorrow.',
    points: ['Split and focus modes', 'Broadcast to every pane', 'Saved workspace templates'],
    image: 'workspace',
    alt: 'A workspace with four terminals side by side and broadcast input turned on',
    hotspot: { x: 77.4, y: 5, w: 7.6, h: 3.2, label: 'Broadcast' },
    link: { text: 'Workspaces & broadcast', href: '/guide/workspaces' },
  },
  {
    id: 'agents',
    kicker: 'AI agents',
    title: 'AI agents, on a short leash.',
    text: 'Termwire speaks MCP. Claude Code, Cursor, VS Code or Codex can work on your hosts — but every action waits for your approval, and they never see a credential.',
    points: [
      'Off by default',
      'Per-action approval, read-only mode',
      'Can read your open terminals, with your OK',
      'Every call in the activity log',
    ],
    image: 'agent',
    alt: 'An approval dialog for a command that Claude Code wants to run on a host',
    hotspot: { x: 33.4, y: 33.8, w: 32.2, h: 31.4, label: 'Your call' },
    link: { text: 'AI agents (MCP)', href: '/guide/ai-agents' },
  },
];

const active = ref(0);
const chapterEls = ref<HTMLElement[]>([]);
let observer: IntersectionObserver | null = null;

onMounted(() => {
  observer = new IntersectionObserver(
    (entries) => {
      for (const e of entries) {
        if (e.isIntersecting) active.value = Number((e.target as HTMLElement).dataset.index);
      }
    },
    { rootMargin: '-45% 0px -45% 0px' },
  );
  chapterEls.value.forEach((el) => observer?.observe(el));
});
onBeforeUnmount(() => observer?.disconnect());

/* The camera: how far it has zoomed into the active chapter's hotspot (0 … 1), from the scroll. */
const TONES = ['var(--iris-400)', 'var(--cyan-400)', 'var(--mint-400)', 'var(--rose-400)'];
const stage = ref<HTMLElement | null>(null);
const chaptersEl = ref<HTMLElement | null>(null);
let removers: (() => void)[] = [];
onMounted(() => {
  chapterEls.value.forEach((el, i) => {
    removers.push(
      addScene(el, {
        mode: 'through',
        prop: '--cp',
        rest: 0,
        onProgress: (p) => {
          if (i !== active.value) return;
          // In for the middle of the chapter's pass, out towards its ends; eased both ways.
          const z = Math.max(0, 1 - Math.abs(p - 0.5) * 3.2);
          stage.value?.style.setProperty('--zoom', (z * z * (3 - 2 * z)).toFixed(3));
        },
      }),
    );
  });
  if (chaptersEl.value) {
    removers.push(addScene(chaptersEl.value, { mode: 'line', enterEnd: 0.5, prop: '--fill' }));
  }
});
onBeforeUnmount(() => removers.forEach((r) => r()));

const hotspot = computed(() => CHAPTERS[active.value]?.hotspot);
/** The camera zooms towards the middle of the hotspot (or the middle of the screen). */
const camStyle = computed(() => {
  const h = hotspot.value;
  return {
    '--cx': h ? `${h.x + h.w / 2}%` : '50%',
    '--cy': h ? `${h.y + h.h / 2}%` : '50%',
  };
});
const src = (name: string) => withBase(`/screens/${name}.webp`);
</script>

<template>
  <section id="tour" class="tour">
    <div v-parallax="0.14" class="head container">
      <p class="eyebrow" v-reveal>Take the tour</p>
      <h2 class="h-section" v-reveal="80">
        Built like a native app. <span class="h-soft">Because it is one.</span>
      </h2>
      <p class="lede" v-reveal="160">
        A Rust core does everything that touches a secret; a fast, keyboard-first interface does the
        rest. Here is the real thing.
      </p>
    </div>

    <div class="body container">
      <div ref="chaptersEl" class="chapters">
        <article
          v-for="(c, i) in CHAPTERS"
          :key="c.id"
          :ref="
            (el) => {
              if (el) chapterEls[i] = el as HTMLElement;
            }
          "
          :data-index="i"
          class="chapter"
          :class="{ on: i === active }"
        >
          <span class="num" aria-hidden="true">0{{ i + 1 }}</span>
          <p class="eyebrow">{{ c.kicker }}</p>
          <h3>{{ c.title }}</h3>
          <p class="text">{{ c.text }}</p>
          <ul>
            <li v-for="p in c.points" :key="p">{{ p }}</li>
          </ul>
          <a :href="withBase(c.link.href)" class="more">{{ c.link.text }} →</a>
          <!-- Inline screenshot for narrow screens -->
          <figure class="inline-shot">
            <div v-if="c.phones" class="phones-inline">
              <PhoneMockup shot="phone-hosts" alt="The hosts list on a phone" />
              <PhoneMockup shot="phone-terminal" alt="A terminal session on a phone" />
            </div>
            <img
              v-else
              :src="src(c.image)"
              :alt="c.alt"
              loading="lazy"
              width="2000"
              height="1250"
            />
          </figure>
        </article>
      </div>

      <div class="stage-col">
        <div ref="stage" class="stage" :style="{ '--tone': TONES[active] }">
          <div class="progress" aria-hidden="true">
            <span
              v-for="(c, i) in CHAPTERS"
              :key="c.id"
              :class="{ done: i < active, on: i === active }"
            />
          </div>
          <div class="screen">
            <div class="cam" :style="camStyle">
              <template v-for="(c, i) in CHAPTERS" :key="c.id">
                <div
                  v-if="c.phones"
                  class="shot phones"
                  :class="{ on: i === active, past: i < active }"
                >
                  <PhoneMockup shot="phone-hosts" class="ph" />
                  <PhoneMockup shot="phone-terminal" class="ph" />
                </div>
                <img
                  v-else
                  class="shot"
                  :class="{ on: i === active, past: i < active }"
                  :src="src(c.image)"
                  :alt="i === active ? c.alt : ''"
                  loading="lazy"
                  width="2000"
                  height="1250"
                />
              </template>
              <div
                class="hotspot"
                :class="{ off: !hotspot }"
                :style="
                  hotspot
                    ? {
                        left: `${hotspot.x}%`,
                        top: `${hotspot.y}%`,
                        width: `${hotspot.w}%`,
                        height: `${hotspot.h}%`,
                      }
                    : {}
                "
                aria-hidden="true"
              >
                <span class="hotspot-label mono">{{ hotspot?.label }}</span>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  </section>
</template>

<style scoped>
.tour {
  position: relative;
  padding: 120px 0 40px;
}
.head {
  display: grid;
  justify-items: start;
  gap: 18px;
  max-width: var(--page-max);
}
.head .lede {
  max-width: 620px;
}
.body {
  display: grid;
  grid-template-columns: minmax(0, 0.8fr) minmax(0, 1.6fr);
  gap: clamp(32px, 5vw, 72px);
  margin-top: 40px;
}
/* The timeline: a rail down the chapters that fills as they scroll past (--fill). */
.chapters {
  --fill: 0;
  position: relative;
  padding-left: 72px;
}
.chapters::before,
.chapters::after {
  content: '';
  position: absolute;
  left: 22px;
  top: 0;
  bottom: 0;
  width: 2px;
  border-radius: 2px;
}
.chapters::before {
  background: var(--border);
}
.chapters::after {
  background: linear-gradient(180deg, var(--accent-2), var(--accent), rgb(var(--glow-3)));
  transform-origin: top;
  transform: scaleY(var(--fill));
  box-shadow: 0 0 12px rgb(var(--glow-1) / 0.6);
}
.chapter {
  position: relative;
  min-height: 78vh;
  display: flex;
  flex-direction: column;
  justify-content: center;
  padding: 40px 0;
  transition: opacity 0.6s var(--ease-out);
}
/* Each chapter's number sits on the rail and lights up with it. */
.num {
  position: absolute;
  left: -72px;
  top: 50%;
  display: grid;
  place-items: center;
  width: 46px;
  height: 46px;
  border-radius: 50%;
  border: 1px solid var(--border-strong);
  background: var(--bg-elev);
  font-family: var(--font-mono);
  font-size: 13px;
  font-weight: 600;
  color: var(--text-3);
  transform: translateY(-50%) scale(0.9);
  transition:
    color 0.4s,
    background-color 0.4s,
    border-color 0.4s,
    box-shadow 0.6s var(--ease-out),
    transform 0.6s var(--ease-spring);
}
.chapter.on .num {
  color: var(--on-accent);
  border-color: transparent;
  background: linear-gradient(135deg, var(--accent-strong), var(--accent));
  box-shadow:
    0 0 0 6px var(--accent-soft),
    0 0 30px rgb(var(--glow-1) / 0.6);
  transform: translateY(-50%) scale(1.06);
}
/* The active chapter's text slides in a little from the rail. */
.chapter > :not(.num, .inline-shot) {
  transition:
    transform 0.7s var(--ease-out),
    color 0.5s var(--ease-out);
}
.chapter:not(.on) > :not(.num, .inline-shot) {
  transform: translateX(-8px);
}
/* Inactive chapters are dimmed by colour, not opacity, so they keep 4.5:1 contrast. */
.chapter:not(.on) :is(h3, .text, li) {
  color: var(--text-3);
}
.chapter :is(h3, .text, li) {
  transition: color 0.5s var(--ease-out);
}
.chapter h3 {
  margin-top: 10px;
  font-size: clamp(28px, 3vw, 40px);
  line-height: 1.08;
  letter-spacing: -0.035em;
  font-weight: 600;
  text-wrap: balance;
}
.text {
  margin-top: 14px;
  color: var(--text-2);
  font-size: 16.5px;
  line-height: 1.65;
}
.chapter ul {
  list-style: none;
  padding: 0;
  margin: 18px 0 0;
  display: grid;
  gap: 8px;
}
.chapter li {
  display: flex;
  gap: 10px;
  font-size: 14.5px;
  color: var(--text-2);
}
.chapter li::before {
  content: '';
  flex: none;
  width: 6px;
  height: 6px;
  margin-top: 9px;
  border-radius: 2px;
  background: var(--accent);
  transform: rotate(45deg);
}
.more {
  margin-top: 18px;
  padding: 4px 0;
  font-weight: 550;
  font-size: 14.5px;
  color: var(--accent);
  width: fit-content;
}
.more:hover {
  text-decoration: underline;
  text-underline-offset: 4px;
}
.inline-shot {
  display: none;
}

.stage-col {
  position: relative;
}
.stage {
  --zoom: 0;
  --tone: var(--iris-400);
  position: sticky;
  top: calc(50vh - min(26vw, 300px));
  display: grid;
  gap: 14px;
  isolation: isolate;
}
/* A light in the active chapter's colour behind the stage. */
.stage::before {
  content: '';
  position: absolute;
  inset: 4% -8% -12%;
  z-index: -1;
  background-color: var(--tone);
  -webkit-mask-image: radial-gradient(closest-side, #000, transparent);
  mask-image: radial-gradient(closest-side, #000, transparent);
  opacity: calc(0.22 + var(--zoom) * 0.16);
  filter: blur(30px);
  transition: background-color 0.9s var(--ease-out);
}
.progress {
  display: flex;
  gap: 6px;
}
.progress span {
  position: relative;
  flex: 1;
  height: 3px;
  border-radius: 3px;
  background: var(--surface-3);
  overflow: hidden;
}
.progress span::after {
  content: '';
  position: absolute;
  inset: 0;
  background: linear-gradient(90deg, var(--accent), var(--accent-2));
  transform: scaleX(0);
  transform-origin: left;
  transition: transform 0.6s var(--ease-out);
}
.progress span.done::after,
.progress span.on::after {
  transform: scaleX(1);
}
/* One border, and the screenshot fills it edge to edge, so hotspot percentages map 1:1 onto it. */
.screen {
  position: relative;
  aspect-ratio: 16 / 10;
  border-radius: 16px;
  border: 1px solid rgb(255 255 255 / 0.12);
  background: #0d0c12;
  box-shadow:
    var(--shadow-lg),
    0 0 140px -40px rgb(var(--glow-1) / 0.6);
  overflow: hidden;
  isolation: isolate;
}
/*
 * The camera: everything on the screen scales towards the hotspot (--cx/--cy) by --zoom, and the
 * screen leans back a touch whenever the camera pulls out.
 */
.screen {
  transform: perspective(1600px) rotateX(calc((1 - var(--zoom)) * 3deg));
}
.cam {
  position: absolute;
  inset: 0;
  perspective: 1600px;
  transform-origin: var(--cx) var(--cy);
  transform: scale(calc(1 + var(--zoom) * 0.6));
  transition: transform-origin 0.9s var(--ease-out);
  will-change: transform;
}
.shot {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  object-fit: cover;
  background: #0d0c12;
  opacity: 0;
  /* Waiting below: tipped forward, a little large. */
  transform: translate3d(0, 14%, 0) rotateX(-14deg) scale(1.04);
  transform-origin: 50% 100%;
  transition:
    opacity 0.6s var(--ease-out),
    transform 1s var(--ease-out);
}
.shot.on {
  opacity: 1;
  transform: none;
}
/* Gone: tilted back and sunk away. */
.shot.past {
  transform: translate3d(0, -10%, -120px) rotateX(18deg) scale(0.9);
  transform-origin: 50% 0%;
}
.shot.phones {
  display: flex;
  justify-content: center;
  align-items: center;
  gap: 6%;
  background:
    radial-gradient(60% 70% at 20% 0%, rgb(var(--glow-1) / 0.5), transparent 70%),
    radial-gradient(50% 60% at 100% 100%, rgb(var(--glow-2) / 0.35), transparent 70%), #0d0c12;
}
.shot.phones .ph {
  /* About 88% of the stage height: a mockup is ~1.94× as tall as it is wide. */
  width: 27%;
  transition: transform 0.9s var(--ease-out);
}
.shot.phones.on .ph:first-child {
  transform: rotate(-4deg) translateY(2%);
}
.shot.phones.on .ph:last-child {
  transform: rotate(4deg) translateY(-2%);
}
.hotspot {
  position: absolute;
  border-radius: 10px;
  border: 1.5px solid var(--accent);
  box-shadow:
    0 0 0 4000px rgb(4 3 10 / calc(0.22 + var(--zoom) * 0.4)),
    0 0 30px rgb(var(--glow-1) / 0.6),
    inset 0 0 20px rgb(var(--glow-1) / 0.25);
  transition:
    left 0.8s var(--ease-out),
    top 0.8s var(--ease-out),
    width 0.8s var(--ease-out),
    height 0.8s var(--ease-out),
    opacity 0.4s;
  pointer-events: none;
  animation: pulse 2.4s var(--ease-in-out) infinite;
}
.hotspot.off {
  opacity: 0;
  left: 50%;
  top: 50%;
  width: 0;
  height: 0;
}
@keyframes pulse {
  50% {
    border-color: var(--accent-2);
    box-shadow:
      0 0 0 4000px rgb(4 3 10 / calc(0.22 + var(--zoom) * 0.4)),
      0 0 46px rgb(var(--glow-2) / 0.7),
      inset 0 0 26px rgb(var(--glow-2) / 0.3);
  }
}
.hotspot-label {
  position: absolute;
  left: 50%;
  top: calc(100% + 8px);
  transform: translateX(-50%);
  padding: 3px 9px;
  border-radius: 999px;
  background: var(--accent);
  color: var(--on-accent);
  font-size: 12px;
  font-weight: 600;
  white-space: nowrap;
}

@media (max-width: 960px) {
  .body {
    grid-template-columns: 1fr;
  }
  .stage-col {
    display: none;
  }
  .chapter {
    min-height: 0;
    opacity: 1;
    padding: 32px 0;
  }
  .inline-shot {
    display: block;
    margin-top: 24px;
  }
  .inline-shot img {
    width: 100%;
    height: auto;
    border-radius: 12px;
    border: 1px solid var(--border);
    box-shadow: var(--shadow-md);
  }
  .phones-inline {
    display: flex;
    gap: 12px;
    justify-content: center;
  }
  .phones-inline .phone {
    width: min(44%, 220px);
  }
}
</style>
