<!-- SPDX-License-Identifier: GPL-3.0-or-later -->
<script setup lang="ts">
/**
 * Documentation page: a glass sidebar, the Markdown content under a header with the section,
 * reading time and last update, "on this page" and the page footer (edit link, previous/next).
 * Section dividers draw themselves as their heading scrolls in, over a slowly drifting aurora.
 * On small screens the sidebar becomes a drawer and the outline a dropdown.
 */
import {
  ArrowLeft,
  ArrowRight,
  BookOpen,
  CalendarClock,
  ChevronDown,
  Clock3,
  PanelLeft,
  PencilLine,
  X,
} from '@lucide/vue';
import { onContentUpdated, useData, useRoute, withBase } from 'vitepress';
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue';

import { sections } from '../../../nav';
import { REPO_URL } from '../../../site';
import DocOutline, { type Heading } from './DocOutline.vue';
import DocSidebar from './DocSidebar.vue';
import { SECTION_ICONS } from './sectionIcons';

const { page, frontmatter } = useData();
const route = useRoute();

const headings = ref<Heading[]>([]);
const minutes = ref(0);
let headingObserver: IntersectionObserver | null = null;
const drawerOpen = ref(false);
const outlineOpen = ref(false);

onContentUpdated(() => {
  const nodes = document.querySelectorAll<HTMLElement>('.prose :is(h2, h3)[id]');
  headings.value = [...nodes].map((n) => {
    const clone = n.cloneNode(true) as HTMLElement;
    clone.querySelectorAll('.header-anchor, .VPBadge').forEach((a) => a.remove());
    return { id: n.id, text: clone.textContent?.trim() ?? '', level: n.tagName === 'H3' ? 3 : 2 };
  });
  const words = document.querySelector('.prose')?.textContent?.split(/\s+/).length ?? 0;
  minutes.value = Math.max(1, Math.round(words / 220));

  // Each section's divider draws itself once its heading scrolls into view.
  headingObserver?.disconnect();
  const h2s = document.querySelectorAll<HTMLElement>('.prose h2');
  if (!('IntersectionObserver' in window)) return;
  headingObserver = new IntersectionObserver(
    (entries) => {
      for (const e of entries) {
        if (!e.isIntersecting) continue;
        (e.target as HTMLElement).dataset.seen = '';
        headingObserver?.unobserve(e.target);
      }
    },
    { rootMargin: '0px 0px -12% 0px' },
  );
  h2s.forEach((h) => {
    // Headings already above the fold at load are simply drawn.
    if (h.getBoundingClientRect().top < window.innerHeight) h.dataset.seen = '';
    else headingObserver?.observe(h);
  });
});
onBeforeUnmount(() => headingObserver?.disconnect());

watch(
  () => route.path,
  () => {
    drawerOpen.value = false;
    outlineOpen.value = false;
  },
);
watch(drawerOpen, async (open) => {
  document.documentElement.style.overflow = open ? 'hidden' : '';
  if (!open) return;
  await nextTick();
  document.querySelector<HTMLElement>('.drawer-close')?.focus();
});
function onDrawerKey(e: KeyboardEvent) {
  if (e.key === 'Escape') drawerOpen.value = false;
}

const flat = computed(() =>
  sections.flatMap((s) => s.items.map((i) => ({ ...i, section: s.text }))),
);
const currentIndex = computed(() => {
  const rel = '/' + page.value.relativePath.replace(/(^|\/)index\.md$/, '$1').replace(/\.md$/, '');
  return flat.value.findIndex((i) => i.link === rel);
});
const current = computed(() => flat.value[currentIndex.value]);
const prev = computed(() =>
  currentIndex.value > 0 ? flat.value[currentIndex.value - 1] : undefined,
);
const next = computed(() =>
  currentIndex.value >= 0 ? flat.value[currentIndex.value + 1] : undefined,
);

const editUrl = computed(() => `${REPO_URL}/edit/main/docs/${page.value.relativePath}`);
const lastUpdated = computed(() => {
  const ts = page.value.lastUpdated;
  if (!ts) return null;
  return {
    iso: new Date(ts).toISOString(),
    text: new Intl.DateTimeFormat('en', { dateStyle: 'medium', timeZone: 'UTC' }).format(
      new Date(ts),
    ),
  };
});
</script>

<template>
  <div class="doc-shell">
    <div class="aurora" aria-hidden="true"><span /><span /><span /></div>
    <!-- Mobile toolbar -->
    <div class="doc-bar">
      <button type="button" class="bar-btn" @click="drawerOpen = true">
        <PanelLeft :size="16" aria-hidden="true" /> Menu
      </button>
      <button
        v-if="headings.length"
        type="button"
        class="bar-btn"
        :aria-expanded="outlineOpen"
        @click="outlineOpen = !outlineOpen"
      >
        On this page
        <ChevronDown
          :size="15"
          class="bar-chev"
          :class="{ open: outlineOpen }"
          aria-hidden="true"
        />
      </button>
      <Transition name="drop">
        <div v-if="outlineOpen" class="outline-drop">
          <a
            v-for="h in headings"
            :key="h.id"
            :href="`#${h.id}`"
            :class="`lvl-${h.level}`"
            @click="outlineOpen = false"
            >{{ h.text }}</a
          >
        </div>
      </Transition>
    </div>

    <aside class="doc-sidebar" aria-label="Documentation navigation">
      <DocSidebar />
    </aside>

    <Transition name="drawer">
      <div
        v-if="drawerOpen"
        class="drawer-backdrop"
        @click.self="drawerOpen = false"
        @keydown="onDrawerKey"
      >
        <div class="drawer" role="dialog" aria-modal="true" aria-label="Documentation navigation">
          <button
            type="button"
            class="drawer-close"
            aria-label="Close menu"
            @click="drawerOpen = false"
          >
            <X :size="18" />
          </button>
          <DocSidebar />
        </div>
      </div>
    </Transition>

    <article :key="route.path" class="doc-main page-enter">
      <div class="doc-head">
        <p v-if="current" class="chip chip-section">
          <component
            :is="SECTION_ICONS[current.section] ?? BookOpen"
            :size="14"
            aria-hidden="true"
          />
          {{ current.section }}
        </p>
        <p v-if="minutes" class="chip">
          <Clock3 :size="14" aria-hidden="true" /> {{ minutes }} min read
        </p>
        <p v-if="lastUpdated && frontmatter.lastUpdated !== false" class="chip">
          <CalendarClock :size="14" aria-hidden="true" />
          <time :datetime="lastUpdated.iso">{{ lastUpdated.text }}</time>
        </p>
      </div>
      <Content class="prose" />

      <footer class="doc-foot">
        <div class="meta">
          <a :href="editUrl" target="_blank" rel="noreferrer" class="edit">
            <PencilLine :size="15" aria-hidden="true" /> Edit this page on GitHub
          </a>
          <span v-if="lastUpdated && frontmatter.lastUpdated !== false" class="updated">
            Last updated <time :datetime="lastUpdated.iso">{{ lastUpdated.text }}</time>
          </span>
        </div>
        <nav v-if="prev || next" class="pager" aria-label="Previous and next pages">
          <a v-if="prev" v-spotlight :href="withBase(prev.link)" class="pager-card prev">
            <span class="pager-label"
              ><ArrowLeft :size="14" class="pager-arrow" aria-hidden="true" /> Previous ·
              {{ prev.section }}</span
            >
            <span class="pager-title">{{ prev.text }}</span>
          </a>
          <span v-else />
          <a v-if="next" v-spotlight :href="withBase(next.link)" class="pager-card next">
            <span class="pager-label"
              >Next · {{ next.section }}
              <ArrowRight :size="14" class="pager-arrow" aria-hidden="true"
            /></span>
            <span class="pager-title">{{ next.text }}</span>
          </a>
        </nav>
      </footer>
    </article>

    <aside class="doc-outline">
      <DocOutline :headings="headings" />
    </aside>
  </div>
</template>

<style scoped>
.doc-shell {
  --sidebar-w: 272px;
  --outline-w: 220px;
  position: relative;
  display: grid;
  grid-template-columns: var(--sidebar-w) minmax(0, 1fr) var(--outline-w);
  gap: clamp(32px, 4vw, 64px);
  max-width: 1440px;
  margin: 0 auto;
  padding: calc(var(--nav-h) + 32px) clamp(16px, 2.4vw, 32px) 80px;
}
/* A slowly drifting aurora behind the page header, fading into the page. */
.aurora {
  position: absolute;
  inset: 0 0 auto;
  height: 640px;
  z-index: -1;
  overflow: hidden;
  pointer-events: none;
  mask-image: linear-gradient(180deg, #000 30%, transparent);
  -webkit-mask-image: linear-gradient(180deg, #000 30%, transparent);
}
.aurora span {
  position: absolute;
  border-radius: 50%;
  filter: blur(60px);
  opacity: 0.55;
  animation: drift 26s var(--ease-in-out) infinite alternate;
}
.aurora span:nth-child(1) {
  left: 8%;
  top: -220px;
  width: 640px;
  height: 420px;
  background: radial-gradient(closest-side, rgb(var(--glow-1) / 0.45), transparent);
}
.aurora span:nth-child(2) {
  left: 46%;
  top: -260px;
  width: 520px;
  height: 380px;
  background: radial-gradient(closest-side, rgb(var(--glow-2) / 0.35), transparent);
  animation-duration: 31s;
  animation-delay: -9s;
}
.aurora span:nth-child(3) {
  right: 4%;
  top: -180px;
  width: 420px;
  height: 320px;
  background: radial-gradient(closest-side, rgb(var(--glow-3) / 0.22), transparent);
  animation-duration: 37s;
  animation-delay: -17s;
}
@keyframes drift {
  50% {
    transform: translate3d(60px, 40px, 0) scale(1.15, 0.9);
  }
  100% {
    transform: translate3d(-50px, 10px, 0) scale(0.9, 1.1);
  }
}
.doc-sidebar,
.doc-outline {
  position: sticky;
  top: calc(var(--nav-h) + 24px);
  align-self: start;
  max-height: calc(100vh - var(--nav-h) - 40px);
  overflow: hidden auto;
  overscroll-behavior: contain;
  scrollbar-width: thin;
}
/* Both side columns are panes of frosted glass. */
.doc-sidebar {
  padding: 14px 10px 18px;
  border-radius: var(--radius-lg);
  border: 1px solid var(--border);
  background: linear-gradient(180deg, var(--surface-2), var(--surface));
  backdrop-filter: blur(20px) saturate(1.3);
  -webkit-backdrop-filter: blur(20px) saturate(1.3);
  box-shadow: inset 0 1px 0 rgb(255 255 255 / 0.05);
}
.doc-outline {
  padding: 16px 14px;
  border-radius: var(--radius-lg);
  border: 1px solid var(--border);
  background: linear-gradient(180deg, var(--surface), transparent);
  backdrop-filter: blur(20px);
  -webkit-backdrop-filter: blur(20px);
}
.doc-main {
  min-width: 0;
  max-width: 780px;
  width: 100%;
  margin: 0 auto;
}
.doc-head {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin-bottom: 22px;
  animation: page-in 0.6s var(--ease-out) both;
}
.chip {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  height: 30px;
  padding: 0 12px;
  border-radius: 999px;
  border: 1px solid var(--border);
  background: color-mix(in oklab, var(--bg) 50%, transparent);
  backdrop-filter: blur(12px);
  -webkit-backdrop-filter: blur(12px);
  font-size: 12.5px;
  font-weight: 540;
  color: var(--text-3);
}
.chip-section {
  color: var(--accent);
  border-color: color-mix(in oklab, var(--accent) 30%, transparent);
  background: var(--accent-soft);
}
.doc-foot {
  margin-top: 72px;
  padding-top: 24px;
  border-top: 1px solid var(--border);
}
.meta {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  gap: 12px;
  font-size: 13.5px;
  color: var(--text-3);
}
.edit {
  min-height: 28px;
  display: inline-flex;
  align-items: center;
  gap: 8px;
  color: var(--accent);
  font-weight: 500;
}
.edit:hover {
  text-decoration: underline;
  text-underline-offset: 3px;
}
.pager {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 16px;
  margin-top: 32px;
}
.pager-card {
  position: relative;
  display: grid;
  gap: 6px;
  padding: 22px 24px;
  border-radius: var(--radius-lg);
  border: 1px solid var(--border);
  background: linear-gradient(180deg, var(--surface-2), var(--surface));
  backdrop-filter: blur(16px);
  -webkit-backdrop-filter: blur(16px);
  overflow: hidden;
  transition:
    border-color 0.3s,
    transform 0.4s var(--ease-out),
    background-color 0.3s;
}
.pager-card::after {
  content: '';
  position: absolute;
  inset: auto 0 0;
  height: 2px;
  background: linear-gradient(90deg, var(--accent), var(--accent-2));
  transform: scaleX(0);
  transform-origin: left;
  transition: transform 0.5s var(--ease-out);
}
.pager-card.next {
  text-align: right;
}
.pager-card.next::after {
  transform-origin: right;
}
.pager-card:hover {
  border-color: var(--border-strong);
  background: var(--surface-2);
  transform: translateY(-2px);
}
.pager-card:hover::after {
  transform: scaleX(1);
}
.pager-label {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 12.5px;
  color: var(--text-3);
}
.next .pager-label {
  justify-content: flex-end;
}
.pager-arrow {
  transition: transform 0.4s var(--ease-out);
}
.prev:hover .pager-arrow {
  transform: translateX(-4px);
}
.next:hover .pager-arrow {
  transform: translateX(4px);
}
.pager-title {
  font-weight: 600;
  font-size: 18px;
  letter-spacing: -0.015em;
  color: var(--text);
}

/*
 * The outline button (up to 1280px, where the outline column is gone) and, on small screens,
 * the menu button: a bar that stays under the site's navigation while the page scrolls.
 */
.doc-bar {
  position: relative;
  display: none;
}
.drawer-backdrop {
  position: fixed;
  inset: 0;
  z-index: 60;
  background: rgb(4 3 8 / 0.5);
  backdrop-filter: blur(4px);
}
.drawer {
  position: absolute;
  inset: 0 auto 0 0;
  width: min(320px, 86vw);
  padding: 20px 16px;
  overflow-y: auto;
  background: color-mix(in oklab, var(--bg-elev) 78%, transparent);
  backdrop-filter: blur(24px) saturate(1.4);
  -webkit-backdrop-filter: blur(24px) saturate(1.4);
  border-right: 1px solid var(--border);
  box-shadow: var(--shadow-lg);
}
.drawer-close {
  display: grid;
  place-items: center;
  width: 36px;
  height: 36px;
  margin: 0 0 8px auto;
  border-radius: 999px;
  color: var(--text-2);
}
.drawer-close:hover {
  background: var(--surface-2);
}
.drawer-enter-active,
.drawer-leave-active {
  transition: opacity 0.3s;
}
.drawer-enter-active .drawer,
.drawer-leave-active .drawer {
  transition: transform 0.45s var(--ease-out);
}
.drawer-enter-from,
.drawer-leave-to {
  opacity: 0;
}
.drawer-enter-from .drawer,
.drawer-leave-to .drawer {
  transform: translateX(-100%);
}

@media (prefers-reduced-motion: reduce) {
  .aurora span {
    animation: none;
  }
}
@media (max-width: 1280px) {
  .doc-shell {
    grid-template-columns: var(--sidebar-w) minmax(0, 1fr);
  }
  .doc-outline {
    display: none;
  }
}
@media (max-width: 1280px) and (min-width: 961px) {
  /* The sidebar starts at the top, beside the bar rather than under it. */
  .doc-sidebar {
    grid-row: 1 / span 2;
  }
  .doc-bar {
    position: sticky;
    top: calc(var(--nav-h) + 12px);
    z-index: 20;
    display: flex;
    grid-column: 2;
    justify-self: end;
    margin-bottom: calc(-1 * clamp(32px, 4vw, 64px) + 8px);
  }
  .doc-main {
    grid-column: 2;
  }
  .doc-bar .bar-btn:first-child {
    display: none;
  }
  /* A pill of its own, readable over the text it floats above. */
  .doc-bar .bar-btn {
    border: 1px solid var(--border);
    background: color-mix(in oklab, var(--bg) 80%, transparent);
    backdrop-filter: blur(16px);
    -webkit-backdrop-filter: blur(16px);
  }
}
@media (max-width: 960px) {
  .doc-shell {
    grid-template-columns: minmax(0, 1fr);
    padding-top: var(--nav-h);
  }
  .doc-sidebar {
    display: none;
  }
  .aurora {
    height: 420px;
  }
  .doc-bar {
    position: sticky;
    top: var(--nav-h);
    z-index: 20;
    display: flex;
    justify-content: space-between;
    margin: 0 calc(-1 * clamp(16px, 2.4vw, 32px));
    padding: 8px clamp(16px, 2.4vw, 32px);
    background: color-mix(in oklab, var(--bg) 80%, transparent);
    backdrop-filter: blur(16px);
    -webkit-backdrop-filter: blur(16px);
    border-bottom: 1px solid var(--border);
  }
  .pager {
    grid-template-columns: 1fr;
  }
}
.bar-btn {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  height: 36px;
  padding: 0 12px;
  border-radius: 999px;
  font-size: 13.5px;
  font-weight: 500;
  color: var(--text-2);
}
.bar-btn:hover {
  background: var(--surface-2);
  color: var(--text);
}
.bar-chev {
  transition: transform 0.3s var(--ease-out);
}
.bar-chev.open {
  transform: rotate(180deg);
}
.outline-drop {
  position: absolute;
  right: 12px;
  top: calc(100% + 6px);
  z-index: 30;
  display: grid;
  width: min(320px, calc(100vw - 32px));
  max-height: 60vh;
  overflow-y: auto;
  padding: 8px;
  border-radius: var(--radius);
  border: 1px solid var(--border-strong);
  background: color-mix(in oklab, var(--bg-elev) 82%, transparent);
  backdrop-filter: blur(24px) saturate(1.4);
  -webkit-backdrop-filter: blur(24px) saturate(1.4);
  box-shadow: var(--shadow-lg);
}
.outline-drop a {
  padding: 7px 10px;
  border-radius: 8px;
  font-size: 14px;
  color: var(--text-2);
}
.outline-drop a.lvl-3 {
  padding-left: 22px;
  font-size: 13px;
}
.outline-drop a:hover {
  background: var(--surface-2);
  color: var(--text);
}
.drop-enter-active,
.drop-leave-active {
  transition:
    opacity 0.2s,
    transform 0.3s var(--ease-out);
}
.drop-enter-from,
.drop-leave-to {
  opacity: 0;
  transform: translateY(-6px) scale(0.98);
}
</style>
