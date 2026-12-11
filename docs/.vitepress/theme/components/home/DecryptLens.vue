<!-- SPDX-License-Identifier: GPL-3.0-or-later -->
<script setup lang="ts">
/**
 * "Ciphertext until you unlock it": a vault table drawn twice: sealed records underneath and
 * the plaintext on top, visible only inside a lens that follows the pointer (or drifts on its own
 * when nobody is pointing). Touching or clicking unlocks the whole vault for a moment.
 */
import { KeyRound, Lock, LockOpen } from '@lucide/vue';
import { onBeforeUnmount, ref, watch } from 'vue';

import { prefersReducedMotion, useInView } from '../../composables/motion';

interface Row {
  label: string;
  target: string;
  auth: string;
  secret: string;
}
const ROWS: Row[] = [
  {
    label: 'api-prod-eu-1',
    target: 'deploy@10.20.1.11:22',
    auth: 'ed25519 · SHA256:3kqZ…v9Ue',
    secret: 'jump: bastion',
  },
  {
    label: 'db-prod-eu-1',
    target: 'deploy@10.20.2.21:22',
    auth: 'FIDO2 sk-ed25519',
    secret: 'tunnel: 5432 → 5432',
  },
  {
    label: 'raspberry-pi',
    target: 'pi@192.168.1.42:22',
    auth: 'password ••••••••',
    secret: 'mosh, keep-alive 30s',
  },
  {
    label: 'router',
    target: 'admin@192.168.1.1:23',
    auth: 'telnet · legacy opt-in',
    secret: 'snippet: show ip route',
  },
  {
    label: 'nas',
    target: 'deploy@192.168.1.10:22',
    auth: 'Secure Enclave key',
    secret: 'sftp: /volume1/backups',
  },
];

/** Deterministic pseudo-random base64, so server and client render the same ciphertext. */
function sealed(text: string, salt: number) {
  const A = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  let h = 2166136261 ^ salt;
  return [...text]
    .map((c, i) => {
      if (c === ' ') return ' ';
      h = Math.imul(h ^ (c.charCodeAt(0) + i), 16777619) >>> 0;
      return A[h % 64];
    })
    .join('');
}
const SEALED = ROWS.map((r, i) => ({
  label: sealed(r.label, i * 7 + 1),
  target: sealed(r.target, i * 7 + 2),
  auth: sealed(r.auth, i * 7 + 3),
  secret: sealed(r.secret, i * 7 + 4),
}));

const box = ref<HTMLElement | null>(null);
const inView = useInView(box);
const lens = ref({ x: 50, y: 50 });
const pointing = ref(false);
const unlocked = ref(false);
let raf = 0;
let unlockTimer = 0;

function onMove(e: PointerEvent) {
  if (e.pointerType === 'touch') return;
  const r = box.value!.getBoundingClientRect();
  lens.value = {
    x: ((e.clientX - r.left) / r.width) * 100,
    y: ((e.clientY - r.top) / r.height) * 100,
  };
  pointing.value = true;
}
function onLeave() {
  pointing.value = false;
}
function unlock() {
  unlocked.value = true;
  clearTimeout(unlockTimer);
  unlockTimer = window.setTimeout(() => (unlocked.value = false), 2600);
}

/** The lens drifts on its own while nobody points at it: a frame loop that runs only on screen. */
function drift(now: number) {
  raf = requestAnimationFrame(drift);
  if (pointing.value) return;
  const t = now / 1000;
  lens.value = { x: 50 + Math.sin(t * 0.55) * 34, y: 50 + Math.sin(t * 0.9 + 1) * 28 };
}
watch(inView, (on) => {
  cancelAnimationFrame(raf);
  raf = on && !prefersReducedMotion() ? requestAnimationFrame(drift) : 0;
});
onBeforeUnmount(() => {
  cancelAnimationFrame(raf);
  clearTimeout(unlockTimer);
});
</script>

<template>
  <section class="lens-section">
    <div class="container grid">
      <div v-parallax="0.14" class="copy">
        <p class="eyebrow" v-reveal>vault</p>
        <h2 class="h-section" v-reveal="80">Ciphertext, until you say so.</h2>
        <p class="lede" v-reveal="160">
          Hosts, keys, passwords and snippets are sealed record by record with XChaCha20-Poly1305.
          The vault key is wrapped by Argon2id and your OS key store, and it never reaches the
          interface you are looking at.
        </p>
        <dl class="specs" v-reveal="240">
          <div>
            <dt>Cipher</dt>
            <dd class="mono">XChaCha20-Poly1305</dd>
          </div>
          <div>
            <dt>Key derivation</dt>
            <dd class="mono">Argon2id</dd>
          </div>
          <div>
            <dt>Key storage</dt>
            <dd class="mono">Keychain · TPM · Keystore</dd>
          </div>
          <div>
            <dt>Secrets in the UI</dt>
            <dd class="mono">0 bytes</dd>
          </div>
        </dl>
      </div>

      <!-- The vault below is named by what it shows (its status and file); this says what it is. -->
      <p id="decrypt-lens-about" class="sr-only">
        Demo vault: sealed records turn readable under a moving lens. Press to unlock it for a
        moment.
      </p>
      <div
        v-parallax="-0.08"
        ref="box"
        v-reveal="120"
        class="vault"
        :class="{ unlocked, pointing, live: inView }"
        :style="{ '--lx': `${lens.x}%`, '--ly': `${lens.y}%` }"
        role="button"
        tabindex="0"
        :aria-pressed="unlocked"
        aria-describedby="decrypt-lens-about"
        @pointermove="onMove"
        @pointerleave="onLeave"
        @click="unlock"
        @keydown.enter.prevent="unlock"
        @keydown.space.prevent="unlock"
      >
        <div class="vault-head">
          <span class="status">
            <component :is="unlocked ? LockOpen : Lock" :size="14" />
            {{ unlocked ? 'Unlocked for a moment' : 'Locked · tap to unlock' }}
          </span>
          <span class="mono file">personal.vault</span>
        </div>
        <div class="layers" aria-hidden="true">
          <div class="layer sealed mono">
            <div v-for="(r, i) in SEALED" :key="i" class="row">
              <span>{{ r.label }}</span><span>{{ r.target }}</span
              ><span>{{ r.auth }}</span
              ><span>{{ r.secret }}</span>
            </div>
          </div>
          <div class="layer plain mono">
            <div v-for="r in ROWS" :key="r.label" class="row">
              <span class="host">{{ r.label }}</span><span>{{ r.target }}</span
              ><span class="auth">{{ r.auth }}</span
              ><span class="dim">{{ r.secret }}</span>
            </div>
          </div>
          <div class="lens-ring">
            <span class="lens-tag mono"><KeyRound :size="12" /> master key</span>
          </div>
        </div>
      </div>
    </div>
  </section>
</template>

<style scoped>
.lens-section {
  padding: 140px 0 80px;
}
.grid {
  display: grid;
  grid-template-columns: minmax(0, 0.9fr) minmax(0, 1.3fr);
  gap: clamp(32px, 5vw, 80px);
  align-items: center;
}
.copy {
  display: grid;
  gap: 20px;
  justify-items: start;
}
.specs {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 1px;
  width: 100%;
  margin: 8px 0 0;
  border-radius: var(--radius);
  overflow: hidden;
  border: 1px solid var(--border);
  background: var(--border);
}
.specs div {
  padding: 12px 14px;
  background: var(--bg-elev);
}
.specs dt {
  font-size: 12px;
  color: var(--text-3);
}
.specs dd {
  margin: 2px 0 0;
  font-size: 13.5px;
  color: var(--text);
}

.vault {
  --r: 130px;
  position: relative;
  border-radius: var(--radius-lg);
  border: 1px solid var(--border);
  background: var(--bg-elev);
  box-shadow: var(--shadow-md);
  overflow: hidden;
  cursor: none;
  user-select: none;
}
.vault:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 4px;
}
.vault-head {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 11px 16px;
  border-bottom: 1px solid var(--border);
  font-size: 12.5px;
}
.status {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  color: var(--text-2);
}
.unlocked .status {
  color: var(--ok);
}
.file {
  color: var(--text-3);
}
.layers {
  position: relative;
  padding: 10px 0;
}
.layer {
  display: grid;
  font-size: clamp(12px, 1vw, 13px);
}
.row {
  display: grid;
  grid-template-columns: 1fr 1.3fr 1.3fr 1.2fr;
  gap: 16px;
  padding: 12px 16px;
  border-bottom: 1px dashed var(--border);
  white-space: nowrap;
}
.row:last-child {
  border-bottom: 0;
}
.row span {
  overflow: hidden;
  text-overflow: clip;
}
.sealed {
  color: var(--text-3);
  opacity: 0.55;
  letter-spacing: 0.02em;
}
.plain {
  position: absolute;
  inset: 10px 0;
  color: var(--text);
  background: linear-gradient(var(--accent-soft), var(--accent-soft)), var(--bg-elev);
  -webkit-mask-image: radial-gradient(
    circle var(--r) at var(--lx) var(--ly),
    #000 70%,
    transparent 100%
  );
  mask-image: radial-gradient(circle var(--r) at var(--lx) var(--ly), #000 70%, transparent 100%);
  transition: -webkit-mask-size 0.6s;
}
.unlocked .plain {
  -webkit-mask-image: none;
  mask-image: none;
  animation: flash 0.6s var(--ease-out);
}
@keyframes flash {
  from {
    filter: brightness(1.4);
  }
}
.host {
  color: var(--accent-text);
  font-weight: 500;
}
.auth {
  color: var(--ok);
}
.dim {
  color: var(--text-2);
}
.lens-ring {
  position: absolute;
  left: var(--lx);
  top: var(--ly);
  width: calc(var(--r) * 2);
  height: calc(var(--r) * 2);
  margin: calc(var(--r) * -1) 0 0 calc(var(--r) * -1);
  border-radius: 50%;
  border: 1px solid color-mix(in oklab, var(--accent) 60%, transparent);
  pointer-events: none;
  transition: opacity 0.4s;
}
.lens-ring::before {
  content: '';
  position: absolute;
  inset: -6px;
  border-radius: 50%;
  border: 1px dashed color-mix(in oklab, var(--accent) 35%, transparent);
  animation: spin 18s linear infinite;
  /* Turns only on screen (see `live`). */
  animation-play-state: paused;
}
.live .lens-ring::before {
  animation-play-state: running;
}
@keyframes spin {
  to {
    transform: rotate(360deg);
  }
}
.unlocked .lens-ring {
  opacity: 0;
}
.lens-tag {
  position: absolute;
  left: 50%;
  bottom: -12px;
  transform: translateX(-50%);
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 2px 8px;
  border-radius: 6px;
  background: var(--accent);
  color: var(--on-accent);
  font-size: 12px;
  font-weight: 500;
  white-space: nowrap;
}
@media (max-width: 960px) {
  .grid {
    grid-template-columns: 1fr;
  }
  .vault {
    --r: 90px;
  }
  .row {
    grid-template-columns: 1fr 1.4fr;
  }
  .row span:nth-child(n + 3) {
    display: none;
  }
}
</style>
