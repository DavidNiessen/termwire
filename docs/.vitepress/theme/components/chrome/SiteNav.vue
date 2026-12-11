<!-- SPDX-License-Identifier: GPL-3.0-or-later -->
<script setup lang="ts">
/**
 * Top navigation. On marketing pages it floats as a compact bar that gains a solid background
 * once the page scrolls (its size and position never change, so it does not jump); in the docs it
 * is a full-width bar. A highlight slides between
 * links under the pointer. Phones get a full-screen menu with staggered links.
 */
import { Menu, Search, X } from '@lucide/vue';
import { useRoute, withBase } from 'vitepress';
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';

import { navLinks } from '../../../nav';
import { REPO_URL } from '../../../site';
import { detectModKey, modKey, openSearch } from '../../composables/search';
import GithubIcon from './GithubIcon.vue';
import LogoMark from './LogoMark.vue';
import ThemeToggle from './ThemeToggle.vue';

defineProps<{ variant: 'landing' | 'doc' | 'notfound' }>();
const route = useRoute();

const scrolled = ref(false);
const menuOpen = ref(false);

const activeIndex = computed(() => {
  const path = route.path.replace(withBase('/'), '/');
  return navLinks.findIndex((l) => l.match.test(path));
});

/* Sliding hover highlight */
const linksEl = ref<HTMLElement | null>(null);
const pill = ref({ x: 0, w: 0, visible: false });
function hover(e: PointerEvent | FocusEvent) {
  const target = e.currentTarget as HTMLElement;
  pill.value = { x: target.offsetLeft, w: target.offsetWidth, visible: true };
}
function unhover() {
  pill.value = { ...pill.value, visible: false };
}

let frame = 0;
function onScroll() {
  if (frame) return;
  frame = requestAnimationFrame(() => {
    frame = 0;
    scrolled.value = window.scrollY > 12;
  });
}

function onKey(e: KeyboardEvent) {
  if (e.key === 'Escape') menuOpen.value = false;
}

onMounted(() => {
  detectModKey();
  onScroll();
  window.addEventListener('scroll', onScroll, { passive: true });
  window.addEventListener('keydown', onKey);
});
onBeforeUnmount(() => {
  window.removeEventListener('scroll', onScroll);
  window.removeEventListener('keydown', onKey);
});

watch(
  () => route.path,
  () => {
    menuOpen.value = false;
    void nextTick(onScroll);
  },
);
const menuBtn = ref<HTMLButtonElement | null>(null);
watch(menuOpen, async (open, wasOpen) => {
  document.documentElement.style.overflow = open ? 'hidden' : '';
  // Move focus into the menu when it opens and back to the button when it closes.
  await nextTick();
  if (open) document.querySelector<HTMLElement>('#mobile-menu a')?.focus();
  else if (wasOpen) menuBtn.value?.focus();
});
</script>

<template>
  <header
    class="nav"
    :class="[`nav--${variant === 'doc' ? 'doc' : 'landing'}`, { scrolled, open: menuOpen }]"
  >
    <div class="nav-inner">
      <a :href="withBase('/')" class="brand" aria-label="Termwire home">
        <LogoMark :size="28" />
        <span class="wordmark">Termwire</span>
      </a>

      <nav ref="linksEl" class="links" aria-label="Main" @pointerleave="unhover">
        <span
          class="hover-pill"
          :style="{
            transform: `translateX(${pill.x}px)`,
            width: `${pill.w}px`,
            opacity: pill.visible ? 1 : 0,
          }"
          aria-hidden="true"
        />
        <a
          v-for="(l, i) in navLinks"
          :key="l.link"
          :href="withBase(l.link)"
          class="link"
          :class="{ active: i === activeIndex }"
          :aria-current="i === activeIndex ? 'page' : undefined"
          @pointerenter="hover"
          @focus="hover"
          @blur="unhover"
          >{{ l.text }}</a
        >
      </nav>

      <div class="actions">
        <!-- Named by what it shows (and the shortcut), for voice control and screen readers alike;
             on phones only the icon shows. -->
        <button
          type="button"
          class="search-btn"
          :aria-label="modKey ? `Search docs, ${modKey} K` : 'Search docs'"
          :aria-keyshortcuts="modKey ? (modKey === 'Ctrl' ? 'Control+K' : 'Meta+K') : undefined"
          @click="openSearch"
        >
          <Search :size="16" aria-hidden="true" />
          <!-- The space (not drawn in the flex box) keeps "docs" and the shortcut two words. -->
          <span class="search-label">Search docs</span>{{ ' ' }}
          <kbd v-if="modKey" class="search-kbd">{{ modKey }} K</kbd>
        </button>
        <ThemeToggle />
        <a
          class="icon-btn gh"
          :href="REPO_URL"
          target="_blank"
          rel="noreferrer"
          aria-label="Termwire on GitHub"
        >
          <GithubIcon />
        </a>
        <button
          ref="menuBtn"
          type="button"
          class="icon-btn menu-btn"
          :aria-expanded="menuOpen"
          aria-controls="mobile-menu"
          :aria-label="menuOpen ? 'Close menu' : 'Open menu'"
          @click="menuOpen = !menuOpen"
        >
          <X v-if="menuOpen" :size="20" aria-hidden="true" />
          <Menu v-else :size="20" aria-hidden="true" />
        </button>
      </div>
    </div>
  </header>

  <Transition name="menu">
    <div v-if="menuOpen" id="mobile-menu" class="mobile-menu" role="dialog" aria-label="Menu">
      <nav aria-label="Main">
        <a
          v-for="(l, i) in [{ text: 'Home', link: '/' }, ...navLinks]"
          :key="l.link"
          :href="withBase(l.link)"
          class="m-link"
          :style="{ '--i': i }"
        >
          <span class="m-index mono">0{{ i + 1 }}</span>
          {{ l.text }}
        </a>
      </nav>
      <div class="m-foot" :style="{ '--i': navLinks.length + 1 }">
        <a :href="REPO_URL" target="_blank" rel="noreferrer" class="btn"
          ><GithubIcon /> Star on GitHub</a
        >
      </div>
    </div>
  </Transition>
</template>

<style scoped>
.nav {
  position: fixed;
  inset: 0 0 auto;
  z-index: 50;
  height: var(--nav-h);
  transition:
    background-color 0.3s,
    border-color 0.3s;
}
.nav-inner {
  display: flex;
  align-items: center;
  gap: 12px;
  height: 100%;
}

/* Docs: a full-width bar */
.nav--doc {
  border-bottom: 1px solid transparent;
  background: var(--bg);
}
.nav--doc.scrolled {
  border-bottom-color: var(--border);
}
.nav--doc .nav-inner {
  padding: 0 clamp(16px, 2.4vw, 32px);
}

/* Landing: a floating bar */
.nav--landing {
  top: 10px;
  padding: 0 var(--gutter);
}
.nav--landing .nav-inner {
  max-width: 1120px;
  height: 48px;
  margin: 0 auto;
  padding: 0 8px 0 12px;
  border-radius: var(--radius);
  border: 1px solid transparent;
  transition:
    background-color 0.4s,
    border-color 0.4s,
    box-shadow 0.4s;
}
.nav--landing.scrolled .nav-inner,
.nav--landing.open .nav-inner {
  background: var(--bg-elev);
  border-color: var(--border);
  box-shadow: var(--shadow-md);
}

.brand {
  display: flex;
  align-items: center;
  gap: 9px;
  margin-right: auto;
  font-weight: 620;
  font-size: 15.5px;
  letter-spacing: -0.02em;
}

.links {
  position: relative;
  display: flex;
  align-items: center;
  gap: 2px;
}
.hover-pill {
  position: absolute;
  left: 0;
  top: 0;
  height: 100%;
  border-radius: var(--radius-sm);
  background: var(--surface-2);
  pointer-events: none;
  transition:
    transform 0.4s var(--ease-out),
    width 0.4s var(--ease-out),
    opacity 0.25s;
}
.link {
  position: relative;
  padding: 6px 12px;
  border-radius: var(--radius-sm);
  font-size: 14px;
  font-weight: 500;
  color: var(--text-2);
  transition: color 0.2s;
}
.link:hover,
.link.active {
  color: var(--text);
}
.link.active::after {
  content: '';
  position: absolute;
  left: 50%;
  bottom: 0;
  width: 4px;
  height: 4px;
  margin-left: -2px;
  border-radius: 50%;
  background: var(--accent);
}

.actions {
  display: flex;
  align-items: center;
  gap: 4px;
  margin-left: auto;
}
.search-btn {
  display: flex;
  align-items: center;
  gap: 8px;
  height: 32px;
  padding: 0 6px 0 10px;
  margin-right: 4px;
  border-radius: var(--radius-control);
  border: 1px solid var(--border);
  background: var(--surface);
  color: var(--text-3);
  font-size: 13.5px;
  transition:
    border-color 0.2s,
    color 0.2s,
    background-color 0.2s;
}
.search-btn:hover {
  color: var(--text-2);
  border-color: var(--border-strong);
  background: var(--surface-2);
}
.search-label {
  padding-right: 24px;
}
.search-kbd {
  font-family: var(--font-mono);
  font-size: 11.5px;
  padding: 1px 6px;
  border-radius: 5px;
  border: 1px solid var(--border);
  color: var(--text-3);
}
.icon-btn {
  display: grid;
  place-items: center;
  width: 32px;
  height: 32px;
  border-radius: var(--radius-sm);
  color: var(--text-2);
  transition:
    color 0.2s,
    background-color 0.2s;
}
.icon-btn:hover {
  color: var(--text);
  background: var(--surface-2);
}
.menu-btn {
  display: none;
}

@media (max-width: 860px) {
  .links,
  .search-label,
  .search-kbd,
  .gh {
    display: none;
  }
  .search-btn {
    width: 32px;
    padding: 0;
    justify-content: center;
    border: 0;
    background: none;
    margin: 0;
  }
  .menu-btn {
    display: grid;
  }
}

/* Mobile menu */
.mobile-menu {
  position: fixed;
  inset: 0;
  z-index: 45;
  display: flex;
  flex-direction: column;
  justify-content: space-between;
  padding: calc(var(--nav-h) + 32px) var(--gutter) 32px;
  background: var(--bg);
}
.mobile-menu nav {
  display: grid;
  gap: 4px;
}
.m-link {
  display: flex;
  align-items: baseline;
  gap: 14px;
  padding: 10px 0;
  font-size: clamp(28px, 8vw, 40px);
  font-weight: 620;
  letter-spacing: -0.03em;
  line-height: 1.1;
  border-bottom: 1px solid var(--border);
}
.m-index {
  font-size: 12px;
  color: var(--accent);
  letter-spacing: 0.1em;
  font-weight: 500;
}
.m-link,
.m-foot {
  animation: m-in 0.6s var(--ease-out) both;
  animation-delay: calc(var(--i) * 55ms + 80ms);
}
@keyframes m-in {
  from {
    opacity: 0;
    transform: translateY(20px);
  }
}
.menu-enter-active,
.menu-leave-active {
  transition:
    opacity 0.35s var(--ease-out),
    clip-path 0.5s var(--ease-out);
}
.menu-enter-from,
.menu-leave-to {
  opacity: 0;
  clip-path: circle(0% at calc(100% - 40px) 40px);
}
.menu-enter-to,
.menu-leave-from {
  clip-path: circle(150% at calc(100% - 40px) 40px);
}
/* Touch screens: buttons keep a 40px target. */
@media (pointer: coarse) {
  .icon-btn {
    width: 40px;
    height: 40px;
  }
  .search-btn {
    height: 40px;
  }
}
@media (pointer: coarse) and (max-width: 860px) {
  .search-btn {
    width: 40px;
  }
}
</style>
