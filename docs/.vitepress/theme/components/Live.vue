<!-- SPDX-License-Identifier: GPL-3.0-or-later -->
<script setup lang="ts">
/**
 * A render boundary. Its slot runs inside this component's own render, so state the slot reads
 * (a typing animation, a ticking counter) re-renders only the slot, not the component around it.
 * Wrap the live bits of a big component in it: without it, every keystroke of a typing demo
 * re-renders the whole section and re-applies every inline style in it.
 */
</script>

<template><slot /></template>
