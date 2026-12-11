<!-- SPDX-License-Identifier: GPL-3.0-or-later -->
<script setup lang="ts">
/**
 * Documentation page: a sidebar pane, the Markdown content under a header with the section,
 * reading time and last update, "on this page" and the page footer (edit link, previous/next).
 * Section dividers draw themselves as their heading scrolls in.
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
  --sidebar-w: 260px;
  --outline-w: 216px;
  --doc-gap: clamp(24px, 3.4vw, 56px);
  position: relative;
  display: grid;
  grid-template-columns: var(--sidebar-w) minmax(0, 1fr) var(--outline-w);
  gap: var(--doc-gap);
  max-width: 1440px;
  margin: 0 auto;
  padding: calc(var(--nav-h) + 20px) clamp(12px, 2vw, 24px) 80px;
}
.doc-sidebar,
.doc-outline {
  position: sticky;
  top: calc(var(--nav-h) + 20px);
  align-self: start;
  max-height: calc(100vh - var(--nav-h) - 32px);
  overflow: hidden auto;
  overscroll-behavior: contain;
  scrollbar-width: thin;
}
/* The sidebar is a pane, like the app's; the outline is a plain list beside the text. */
.doc-sidebar {
  padding: 10px 8px 14px;
  border-radius: var(--radius);
  border: 1px solid var(--border);
  background: var(--bg-elev);
}
.doc-outline {
  padding: 8px 4px;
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
  gap: 6px;
  margin-bottom: 18px;
  animation: page-in 0.6s var(--ease-out) both;
}
.chip {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 26px;
  padding: 0 9px;
  border-radius: 6px;
  border: 1px solid var(--border);
  background: var(--surface);
  font-size: 12.5px;
  font-weight: 500;
  color: var(--text-3);
}
.chip-section {
  color: var(--accent-text);
  border-color: color-mix(in oklab, var(--accent) 26%, transparent);
  background: var(--accent-soft);
}
.doc-foot {
  margin-top: 64px;
  padding-top: 20px;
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
  color: var(--accent-text);
  font-weight: 500;
}
.edit:hover {
  text-decoration: underline;
  text-underline-offset: 3px;
}
.pager {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 10px;
  margin-top: 24px;
}
.pager-card {
  position: relative;
  display: grid;
  gap: 4px;
  padding: 16px 18px;
  border-radius: var(--radius);
  border: 1px solid var(--border);
  background: var(--bg-elev);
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
  background: var(--accent);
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
  font-size: 16.5px;
  letter-spacing: -0.012em;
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
  background: rgb(3 5 8 / 0.5);
}
html:not(.dark) .drawer-backdrop {
  background: rgb(22 24 29 / 0.28);
}
.drawer {
  position: absolute;
  inset: 0 auto 0 0;
  width: min(320px, 86vw);
  padding: 12px 10px;
  overflow-y: auto;
  background: var(--bg-elev);
  border-right: 1px solid var(--border);
  box-shadow: var(--shadow-lg);
}
.drawer-close {
  display: grid;
  place-items: center;
  width: 40px;
  height: 40px;
  margin: 0 0 4px auto;
  border-radius: var(--radius-sm);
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
    margin-bottom: calc(-1 * var(--doc-gap) + 8px);
  }
  .doc-main {
    grid-column: 2;
  }
  .doc-bar .bar-btn:first-child {
    display: none;
  }
  /* A button of its own, solid so it reads over the text it floats above. */
  .doc-bar .bar-btn {
    border: 1px solid var(--border);
    background: var(--bg-elev);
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
  .doc-bar {
    position: sticky;
    top: var(--nav-h);
    z-index: 20;
    display: flex;
    justify-content: space-between;
    margin: 0 calc(-1 * clamp(12px, 2vw, 24px));
    padding: 6px clamp(12px, 2vw, 24px);
    background: var(--bg);
    border-bottom: 1px solid var(--border);
  }
  .pager {
    grid-template-columns: 1fr;
  }
}
.bar-btn {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  height: 32px;
  padding: 0 10px;
  border-radius: var(--radius-control);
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
  padding: 6px;
  border-radius: var(--radius);
  border: 1px solid var(--border-strong);
  background: var(--bg-elev);
  box-shadow: var(--shadow-lg);
}
.outline-drop a {
  padding: 6px 10px;
  border-radius: var(--radius-sm);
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
