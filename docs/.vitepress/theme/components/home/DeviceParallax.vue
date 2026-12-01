<!-- SPDX-License-Identifier: GPL-3.0-or-later -->
<script setup lang="ts">
/**
 * One vault, every screen: the desktop app with two phones in front of it, each layer moving at
 * its own speed as the section scrolls through (the phones rise faster and swing upright), over
 * a giant hollow word that slides the other way. Platform tags float at their own depths.
 */
import { ArrowRight } from '@lucide/vue';
import { withBase } from 'vitepress';
import { ref } from 'vue';

import { useScene } from '../../composables/scroll';
import PhoneMockup from '../PhoneMockup.vue';

const root = ref<HTMLElement | null>(null);
useScene(root, { mode: 'through', rest: 0.5 });

const tags = [
  { name: 'Windows', x: 4, y: 18, depth: 1.4 },
  { name: 'macOS', x: 88, y: 10, depth: 0.9 },
  { name: 'Linux', x: 94, y: 62, depth: 1.8 },
  { name: 'iOS & iPadOS', x: 2, y: 74, depth: 1.1 },
  { name: 'Android', x: 50, y: 98, depth: 1.6 },
];
</script>

<template>
  <section ref="root" class="devices" data-rail="Every device" aria-labelledby="devices-title">
    <div class="word" aria-hidden="true">everywhere</div>
    <header class="head container">
      <p class="eyebrow" v-reveal>Phones, tablets, desktops</p>
      <h2 id="devices-title" class="h-section" v-reveal="80">
        One vault. <span class="serif grad-text">Every screen.</span>
      </h2>
      <p class="lede" v-reveal="160">
        A touch-first layout with a terminal key bar on iOS, iPadOS and Android. Pair a phone with a
        QR code and it syncs through storage you own — the same hosts, keys and snippets, sealed the
        whole way.
      </p>
      <a :href="withBase('/guide/mobile')" class="more" v-reveal="220">
        Phones & tablets <ArrowRight :size="16" aria-hidden="true" />
      </a>
    </header>

    <div class="stage container">
      <div class="desk">
        <img
          :src="withBase('/screens/hosts.webp')"
          alt="The hosts view of Termwire on a desktop"
          width="2000"
          height="1250"
          loading="lazy"
        />
      </div>
      <PhoneMockup class="phone phone-l" shot="phone-hosts" alt="The hosts list on a phone" />
      <PhoneMockup
        class="phone phone-r"
        shot="phone-terminal"
        alt="A terminal session with the key bar on a phone"
      />
      <span
        v-for="t in tags"
        :key="t.name"
        class="tag"
        :style="{ left: `${t.x}%`, top: `${t.y}%`, '--depth': t.depth }"
        aria-hidden="true"
        >{{ t.name }}</span
      >
    </div>
  </section>
</template>

<style scoped>
.devices {
  --p: 0.5;
  /* -1 … 1 around the moment the section is centred. */
  --c: calc((var(--p) - 0.5) * 2);
  position: relative;
  padding: 140px 0 160px;
  overflow: clip;
}
.word {
  position: absolute;
  top: 44%;
  left: 50%;
  font-size: clamp(120px, 22vw, 360px);
  font-weight: 700;
  letter-spacing: -0.06em;
  line-height: 1;
  white-space: nowrap;
  color: transparent;
  -webkit-text-stroke: 1px var(--border-strong);
  transform: translate(calc(-50% + var(--c) * -18vw), -50%);
  pointer-events: none;
  user-select: none;
}
.head {
  position: relative;
  text-align: center;
  display: grid;
  justify-items: center;
}
.head .lede {
  max-width: 620px;
  margin-top: 18px;
}
.more {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  margin-top: 18px;
  font-weight: 560;
  color: var(--accent);
}
.more svg {
  transition: transform 0.3s var(--ease-out);
}
.more:hover svg {
  transform: translateX(3px);
}

.stage {
  position: relative;
  max-width: 1080px;
  margin-top: 80px;
}
.desk {
  position: relative;
  border-radius: 16px;
  overflow: hidden;
  border: 1px solid rgb(255 255 255 / 0.12);
  box-shadow:
    inset 0 1px 0 rgb(255 255 255 / 0.1),
    var(--shadow-lg),
    0 0 120px -20px rgb(var(--glow-1) / 0.4);
  transform: translate3d(0, calc(var(--c) * -40px), 0)
    scale(calc(0.96 + (1 - var(--c) * var(--c)) * 0.04));
}
.desk img {
  width: 100%;
  height: auto;
  background: #0d0c12;
}
.phone {
  position: absolute;
  bottom: -14%;
  width: clamp(120px, 21%, 230px);
  filter: drop-shadow(0 40px 60px rgb(0 0 0 / 0.6));
}
.phone-l {
  left: -3%;
  transform: translate3d(0, calc(var(--c) * -220px), 0) rotate(calc(-9deg + var(--c) * -6deg));
}
.phone-r {
  right: -3%;
  bottom: -20%;
  transform: translate3d(0, calc(var(--c) * -300px), 0) rotate(calc(8deg + var(--c) * 7deg));
}
.tag {
  position: absolute;
  padding: 8px 16px;
  border-radius: 999px;
  border: 1px solid var(--border);
  background: color-mix(in oklab, var(--bg) 55%, transparent);
  backdrop-filter: blur(14px);
  -webkit-backdrop-filter: blur(14px);
  font-size: 14px;
  font-weight: 560;
  color: var(--text-2);
  white-space: nowrap;
  box-shadow: var(--shadow-md);
  transform: translate(-50%, -50%) translate3d(0, calc(var(--c) * var(--depth) * -120px), 0);
}
@media (max-width: 760px) {
  .stage {
    margin-top: 56px;
  }
  .phone {
    width: 30%;
  }
  .phone-l {
    left: -2%;
  }
  .phone-r {
    right: -2%;
  }
  .tag {
    font-size: 12px;
    padding: 6px 12px;
  }
}
@media (prefers-reduced-motion: reduce) {
  .word,
  .desk,
  .phone-l,
  .phone-r,
  .tag {
    transform: none;
  }
  .word {
    transform: translate(-50%, -50%);
  }
}
</style>
