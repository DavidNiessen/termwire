<!-- SPDX-License-Identifier: GPL-3.0-or-later -->
<script setup lang="ts">
/**
 * A phone drawn in CSS around a phone screenshot. The phone itself lives in `phone/mockup.js`
 * and `phone/mockup.css`, which the script that composes the README's phone picture uses too,
 * so both draw the same phone.
 */
import { withBase } from 'vitepress';
import { computed } from 'vue';

import { phoneMarkup } from './phone/mockup.js';
import './phone/mockup.css';
import { PHONE_SHOTS, type PhoneShot } from './phoneShots';

const props = withDefaults(defineProps<{ shot: PhoneShot; alt?: string; lazy?: boolean }>(), {
  alt: '',
  lazy: true,
});
const meta = computed(() => PHONE_SHOTS[props.shot]);
const markup = computed(() =>
  phoneMarkup({ src: withBase(`/screens/${props.shot}.webp`), alt: props.alt, lazy: props.lazy }),
);
</script>

<template>
  <!-- eslint-disable-next-line vue/no-v-html -- markup of our own, with `src` and `alt` escaped -->
  <div class="tw-phone" :style="{ '--top': meta.top, '--bottom': meta.bottom }" v-html="markup" />
</template>
