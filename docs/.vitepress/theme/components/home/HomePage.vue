<!-- SPDX-License-Identifier: GPL-3.0-or-later -->
<script setup lang="ts">
/**
 * The landing page, told as one story: the promise in the hero, the app taken apart layer by
 * layer, the app itself, its inline AI, what we promise, how the vault seals things, everything it does, every
 * device, how sync works, a cipher to break, why to trust it, and the way in.
 */
import AppTour from './AppTour.vue';
import AskInline from './AskInline.vue';
import CipherPlayground from './CipherPlayground.vue';
import DecryptLens from './DecryptLens.vue';
import DeviceParallax from './DeviceParallax.vue';
import ExplodedView from './ExplodedView.vue';
import FeatureGrid from './FeatureGrid.vue';
import FeatureMarquee from './FeatureMarquee.vue';
import FinalCta from './FinalCta.vue';
import HeroSection from './HeroSection.vue';
import Manifesto from './Manifesto.vue';
import SyncFlow from './SyncFlow.vue';
import TrustList from './TrustList.vue';
</script>

<template>
  <div class="home">
    <HeroSection />
    <FeatureMarquee />
    <ExplodedView />
    <AppTour />
    <AskInline />
    <Manifesto />
    <DecryptLens />
    <FeatureGrid />
    <DeviceParallax />
    <SyncFlow />
    <CipherPlayground />
    <TrustList />
    <FinalCta />
  </div>
</template>

<style scoped>
.home {
  overflow-x: clip;
}
</style>
