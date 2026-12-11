<!-- SPDX-License-Identifier: GPL-3.0-or-later -->
<script setup lang="ts">
/**
 * One vault, every screen: the desktop app with two phones in front of it, each layer moving at
 * its own speed as the section scrolls through (the phones rise faster and swing upright).
 * Platform tags float at their own depths.
 */
import { ArrowRight } from '@lucide/vue';
import { withBase } from 'vitepress';
import { ref } from 'vue';

import { useScene } from '../../composables/scroll';
import PhoneMockup from '../PhoneMockup.vue';

const root = ref<HTMLElement | null>(null);
useScene(root, { mode: 'through', rest: 0.5 });

/*
 * Each tag sits on the screens it names: the desktop systems on the empty lower half of the
 * desktop window (clear of the phones), the phone systems on the phones.
 */
const tags = [
  { name: 'Windows', x: 36, y: 76, depth: 1.4 },
  { name: 'macOS', x: 50, y: 66, depth: 0.9 },
  { name: 'Linux', x: 64, y: 76, depth: 1.8 },
  { name: 'iOS & iPadOS', x: 2, y: 74, depth: 1.1 },
  { name: 'Android', x: 98, y: 74, depth: 1.6 },
];
</script>

<template>
  <section ref="root" class="devices" aria-labelledby="devices-title">
    <header class="head container">
      <p class="eyebrow" v-reveal>devices</p>
      <h2 id="devices-title" class="h-section" v-reveal="80">
        One vault. <span class="accent-words">Every screen.</span>
      </h2>
      <p class="lede" v-reveal="160">
        A touch-first layout with a terminal key bar on iOS, iPadOS and Android. Pair a phone with a
        QR code and it syncs through storage you own: the same hosts, keys and snippets, sealed the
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
        :class="{ 'edge-l': t.x < 15, 'edge-r': t.x > 85 }"
        :style="{ left: `${t.x}%`, top: `${t.y}%`, '--depth': t.depth }"
        aria-hidden="true"
        >{{ t.name }}</span
      >
    </div>
    <!-- On a phone the stage is too small to float the tags over: they line up under it. -->
    <ul class="platforms container" aria-hidden="true">
      <li v-for="t in tags" :key="t.name">{{ t.name }}</li>
    </ul>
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
  font-weight: 500;
  color: var(--accent-text);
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
  border-radius: var(--radius-lg);
  overflow: hidden;
  border: 1px solid rgb(255 255 255 / 0.12);
  box-shadow: var(--shadow-lg);
  /*
   * It swells to full size as it passes the middle: 96% … 100%, as a move towards the viewer
   * under a perspective of its own rather than a scale(). The two look the same, but Safari
   * repaints a layer whose scale changes, on every frame of the scroll (see depthZoom.ts).
   */
  --zoom: calc(0.96 + (1 - var(--c) * var(--c)) * 0.04);
  transform: translate3d(0, calc(var(--c) * -40px), 0) perspective(1000px)
    translateZ(calc(1000px - 1000px / var(--zoom)));
}
.desk img {
  width: 100%;
  height: auto;
  background: #0c0e12;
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
.tag,
.platforms li {
  padding: 6px 12px;
  border-radius: var(--radius-control);
  border: 1px solid var(--border-strong);
  /* Solid, so the name reads over the screenshots it floats above. */
  background: var(--bg-elev);
  font-size: 13.5px;
  font-weight: 500;
  color: var(--text-2);
  white-space: nowrap;
  box-shadow: var(--shadow-md);
}
.tag {
  position: absolute;
  /* Centred on its spot, except the tags at the sides, which grow inwards from it. */
  --ax: -50%;
  transform: translate(var(--ax), -50%) translate3d(0, calc(var(--c) * var(--depth) * -120px), 0);
}
.tag.edge-l {
  --ax: 0%;
}
.platforms {
  display: none;
}
.tag.edge-r {
  --ax: -100%;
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
    padding: 5px 10px;
  }
}
@media (max-width: 560px) {
  .tag {
    display: none;
  }
  .platforms {
    display: flex;
    flex-wrap: wrap;
    justify-content: center;
    gap: 8px;
    /* Clear of the phones, which hang below the stage. */
    margin-top: 96px;
    padding: 0;
    list-style: none;
  }
  .platforms li {
    margin: 0;
    font-size: 12.5px;
    padding: 5px 10px;
    box-shadow: none;
  }
}
@media (prefers-reduced-motion: reduce) {
  .desk,
  .phone-l,
  .phone-r {
    transform: none;
  }
  /* Still centred on their spot, only without the parallax. */
  .tag {
    transform: translate(var(--ax), -50%);
  }
}
</style>
