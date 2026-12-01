<!-- SPDX-License-Identifier: GPL-3.0-or-later -->
<script setup lang="ts">
/**
 * Footer for marketing pages, built like the tool it belongs to: a terminal status line with
 * what the project promises, the links as directory listings, and a full-width wordmark that
 * rises out of the bottom edge letter by letter as the footer scrolls in and is lit by a glow
 * that follows the pointer. A back-to-top button ends it.
 */
import { ArrowUp, ArrowUpRight, ChevronRight } from '@lucide/vue';
import { withBase } from 'vitepress';
import { ref } from 'vue';

import { LICENSE_URL, RELEASES_URL, REPO_URL, SECURITY_URL } from '../../../site';
import { scrollToTarget, useScene } from '../../composables/scroll';
import LogoMark from './LogoMark.vue';

const COLUMNS = [
  {
    dir: 'product',
    links: [
      { text: 'Download', href: withBase('/download') },
      { text: 'Releases', href: RELEASES_URL, external: true },
      { text: 'Phones & tablets', href: withBase('/guide/mobile') },
      { text: 'AI agents (MCP)', href: withBase('/guide/ai-agents') },
    ],
  },
  {
    dir: 'docs',
    links: [
      { text: 'Introduction', href: withBase('/guide/') },
      { text: 'Quick start', href: withBase('/guide/quick-start') },
      { text: 'FAQ', href: withBase('/faq') },
      { text: 'llms.txt', href: withBase('/llms.txt'), external: true },
    ],
  },
  {
    dir: 'security',
    links: [
      { text: 'Threat model', href: withBase('/security/') },
      { text: 'Vault cryptography', href: withBase('/security/vault-crypto') },
      { text: 'Supply chain', href: withBase('/security/supply-chain') },
      { text: 'Security policy', href: SECURITY_URL, external: true },
    ],
  },
  {
    dir: 'project',
    links: [
      { text: 'Source code', href: REPO_URL, external: true },
      { text: 'Contributing', href: withBase('/development/contributing') },
      { text: 'Architecture', href: withBase('/architecture') },
      { text: 'License (GPL-3.0)', href: LICENSE_URL, external: true },
    ],
  },
];

/** The status line: what is true of every Termwire install, as a terminal would report it. */
const STATUS = [
  { key: 'vault', value: 'sealed' },
  { key: 'servers of ours', value: '0' },
  { key: 'trackers', value: '0' },
  { key: 'accounts', value: '0' },
  { key: 'license', value: 'GPL-3.0' },
];

const WORD = [...'termwire'];

const root = ref<HTMLElement | null>(null);
const mark = ref<HTMLElement | null>(null);
useScene(mark, { mode: 'enter', enterEnd: 0.92 });

function light(e: PointerEvent) {
  const el = mark.value;
  if (!el) return;
  const r = el.getBoundingClientRect();
  el.style.setProperty('--lx', `${e.clientX - r.left}px`);
  el.style.setProperty('--ly', `${e.clientY - r.top}px`);
}
</script>

<template>
  <footer ref="root" class="footer" @pointermove="light">
    <div class="container">
      <div class="status mono" role="status" aria-label="What Termwire promises">
        <span class="seg seg-head"><LogoMark :size="16" /> termwire</span>
        <span v-for="s in STATUS" :key="s.key" class="seg">
          <span class="k">{{ s.key }}</span> <b>{{ s.value }}</b>
        </span>
        <span class="seg seg-tail">
          <span class="k">~ $</span><span class="cursor" aria-hidden="true" />
        </span>
      </div>

      <div class="top">
        <div class="about">
          <p class="pitch">
            Secure, serverless SSH for every device.
            <span class="soft">No account, no telemetry, no servers of ours.</span>
          </p>
          <a :href="withBase('/download')" class="btn btn-primary">Get Termwire</a>
        </div>
        <nav v-for="col in COLUMNS" :key="col.dir" class="col" :aria-label="col.dir">
          <p class="col-title mono"><span class="tilde">~/</span>{{ col.dir }}</p>
          <a
            v-for="l in col.links"
            :key="l.text"
            :href="l.href"
            class="entry"
            :target="l.external ? '_blank' : undefined"
            :rel="l.external ? 'noreferrer' : undefined"
          >
            <ChevronRight class="chev" :size="14" aria-hidden="true" />
            <span>{{ l.text }}</span>
            <ArrowUpRight v-if="l.external" class="ext" :size="13" aria-hidden="true" />
          </a>
        </nav>
      </div>

      <div class="bottom">
        <span>© {{ new Date().getFullYear() }} Termwire contributors · GPL-3.0-or-later</span>
        <span>Built in the open. This site sets no cookies and runs no analytics.</span>
        <button type="button" class="top-btn" @click="scrollToTarget(0)">
          <ArrowUp :size="15" aria-hidden="true" /> Back to top
        </button>
      </div>
    </div>

    <div ref="mark" class="mark" aria-hidden="true">
      <div v-for="layer in ['base', 'glow']" :key="layer" class="mark-row" :class="layer">
        <span v-for="(ch, i) in WORD" :key="i" class="mark-ch" :style="{ '--i': i }">{{ ch }}</span>
      </div>
    </div>
  </footer>
</template>

<style scoped>
.footer {
  position: relative;
  margin-top: 80px;
  padding-top: 64px;
  overflow: hidden;
  isolation: isolate;
  background:
    radial-gradient(70% 60% at 50% 110%, rgb(var(--glow-1) / 0.22), transparent 70%),
    linear-gradient(180deg, transparent, color-mix(in oklab, var(--bg) 40%, transparent));
}
.footer::before {
  content: '';
  position: absolute;
  inset: 0 0 auto;
  height: 1px;
  background: linear-gradient(
    90deg,
    transparent,
    rgb(var(--glow-1) / 0.6),
    rgb(var(--glow-2) / 0.6),
    transparent
  );
}

/* --------------------------------------------------------- status line */
.status {
  display: flex;
  flex-wrap: wrap;
  align-items: stretch;
  overflow: hidden;
  border-radius: 12px;
  border: 1px solid var(--border);
  background: color-mix(in oklab, var(--code-bg) 85%, transparent);
  font-size: 12.5px;
  box-shadow: inset 0 1px 0 rgb(255 255 255 / 0.04);
}
.seg {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  padding: 9px 14px;
  border-right: 1px solid var(--border);
  color: var(--text-2);
  white-space: nowrap;
}
.seg .k {
  color: var(--text-3);
}
.seg b {
  font-weight: 600;
  color: var(--ok);
}
.seg-head {
  background: linear-gradient(90deg, var(--accent-soft), transparent);
  color: var(--text);
  font-weight: 600;
}
.seg-tail {
  flex: 1;
  border-right: 0;
}
.cursor {
  width: 8px;
  height: 15px;
  background: var(--accent);
  animation: blink 1.1s steps(1) infinite;
}
@keyframes blink {
  50% {
    opacity: 0;
  }
}

/* ---------------------------------------------------------------- links */
.top {
  display: grid;
  grid-template-columns: minmax(0, 1.5fr) repeat(4, minmax(0, 1fr));
  gap: 32px;
  margin-top: 56px;
}
.pitch {
  max-width: 320px;
  font-size: 20px;
  line-height: 1.35;
  letter-spacing: -0.02em;
  font-weight: 560;
}
.soft {
  display: block;
  margin-top: 6px;
  font-size: 15px;
  font-weight: 450;
  letter-spacing: 0;
  color: var(--text-3);
}
.about .btn {
  margin-top: 22px;
  height: 42px;
  padding: 0 18px;
  font-size: 14px;
}
.col {
  display: grid;
  align-content: start;
  gap: 4px;
}
.col-title {
  margin-bottom: 8px;
  font-size: 13px;
  color: var(--text);
}
.tilde {
  color: var(--accent);
}
.entry {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-height: 32px;
  width: fit-content;
  font-size: 14.5px;
  color: var(--text-2);
  transition: color 0.25s;
}
.chev {
  color: var(--accent);
  opacity: 0;
  margin-left: -20px;
  transition:
    opacity 0.25s,
    margin 0.35s var(--ease-out);
}
.entry:hover,
.entry:focus-visible {
  color: var(--text);
}
.entry:hover .chev,
.entry:focus-visible .chev {
  opacity: 1;
  margin-left: 0;
}
.ext {
  color: var(--text-3);
}

/* --------------------------------------------------------------- bottom */
.bottom {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px 24px;
  margin-top: 56px;
  padding-top: 20px;
  border-top: 1px solid var(--border);
  font-size: 13px;
  color: var(--text-3);
}
.top-btn {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  margin-left: auto;
  min-height: 36px;
  padding: 0 14px;
  border-radius: 999px;
  border: 1px solid var(--border);
  color: var(--text-2);
  font-size: 13px;
  font-weight: 560;
  transition:
    border-color 0.25s,
    color 0.25s;
}
.top-btn:hover {
  border-color: var(--border-strong);
  color: var(--text);
}
.top-btn svg {
  transition: transform 0.35s var(--ease-out);
}
.top-btn:hover svg {
  transform: translateY(-2px);
}

/* ------------------------------------------------------------- wordmark */
/*
 * The name, as wide as the page, rising out of the bottom edge letter by letter as the footer
 * scrolls in (--p from the scroll engine), lit where the pointer is.
 */
.mark {
  --p: 1;
  --lx: 50%;
  --ly: 30%;
  position: relative;
  z-index: -1;
  display: flex;
  justify-content: center;
  margin-top: 24px;
  margin-bottom: -0.2em;
  font-size: clamp(88px, 21.5vw, 360px);
  font-weight: 700;
  line-height: 0.8;
  letter-spacing: -0.065em;
  user-select: none;
  pointer-events: none;
}
.mark-row {
  display: flex;
  justify-content: center;
}
/* The lit copy sits on the dim one, shown only in a spotlight around the pointer. */
.glow {
  position: absolute;
  inset: 0;
  -webkit-mask-image: radial-gradient(
    26vw circle at var(--lx) var(--ly),
    #000,
    rgb(0 0 0 / 0.25) 45%,
    transparent 75%
  );
  mask-image: radial-gradient(
    26vw circle at var(--lx) var(--ly),
    #000,
    rgb(0 0 0 / 0.25) 45%,
    transparent 75%
  );
}
.mark-ch {
  display: inline-block;
  transform: translate3d(0, calc((1 - clamp(0, var(--p) * 1.6 - var(--i) * 0.08, 1)) * 70%), 0);
}
.base .mark-ch {
  color: color-mix(in oklab, var(--text) 9%, transparent);
}
.glow .mark-ch {
  background: var(--grad-text);
  -webkit-background-clip: text;
  background-clip: text;
  color: transparent;
}

@media (max-width: 960px) {
  .top {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
  .about {
    grid-column: 1 / -1;
  }
}
@media (max-width: 560px) {
  .seg:nth-child(n + 4):not(.seg-tail) {
    display: none;
  }
  .top-btn {
    margin-left: 0;
  }
}
@media (prefers-reduced-motion: reduce) {
  .cursor {
    animation: none;
  }
  .mark-ch {
    transform: none;
  }
}
</style>
