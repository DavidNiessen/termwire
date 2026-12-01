<!-- SPDX-License-Identifier: GPL-3.0-or-later -->
<script setup lang="ts">
/**
 * "Take it apart": an exploded view of Termwire, scrubbed by the scroll.
 *
 * The app starts as one slab of glass lying flat. As the section scrolls it tips into an
 * isometric view and comes apart into its four layers: the interface, the IPC boundary, the
 * Rust core and the hardware keystore. Then a connection runs through them: a request drops from
 * the window into the core, the core asks the hardware to sign, the signature comes back up,
 * and only a session handle climbs to the window. The counter on the boundary never moves off
 * zero. Labels beside the stack follow along.
 *
 * Everything is CSS 3D driven by `--p` from the scroll engine; the current step (for the labels)
 * is the only thing set from script. With reduced motion the stack is shown apart, at rest, with
 * every label.
 */
import { Check, Cpu, Fingerprint, MonitorSmartphone, ShieldCheck } from '@lucide/vue';
import { withBase } from 'vitepress';
import { ref } from 'vue';

import { useScene } from '../../composables/scroll';

const LAYERS = [
  {
    key: 'ui',
    icon: MonitorSmartphone,
    title: 'Interface',
    text: 'Shows your hosts, sessions and files. It holds handles to them, never a key or a password.',
  },
  {
    key: 'ipc',
    icon: ShieldCheck,
    title: 'IPC boundary',
    text: 'Typed commands only. Not one byte of key material crosses it, in either direction.',
  },
  {
    key: 'core',
    icon: Cpu,
    title: 'Rust core',
    text: 'Vault, SSH, SFTP, Mosh and sync. Secrets are opened here, used here and zeroised after.',
  },
  {
    key: 'hw',
    icon: Fingerprint,
    title: 'Hardware',
    text: 'Secure Enclave, TPM, Windows Hello, Android Keystore and FIDO2 keys sign without ever leaving the chip.',
  },
] as const;

const MODULES = ['vault', 'ssh', 'sftp', 'mosh', 'sync', 'term-intel', 'mcp', 'crypto'];

/**
 * How far the connection has got: -1 while the stack comes apart, then the layer the request is
 * in on its way down (0 interface … 3 hardware), and 4 once the signature is back and the session
 * is open. The list only ever moves forwards: layers already passed are ticked off, and the trip
 * back up is told by the result line beneath, not by walking the list in reverse.
 */
const step = ref(-1);
const root = ref<HTMLElement | null>(null);
useScene(root, {
  mode: 'pin',
  rest: 0.62,
  onProgress: (p) => {
    const s = p < 0.2 ? -1 : p < 0.36 ? 0 : p < 0.44 ? 1 : p < 0.52 ? 2 : p < 0.74 ? 3 : 4;
    if (s !== step.value) step.value = s;
  },
});
</script>

<template>
  <section ref="root" class="anatomy" aria-labelledby="anatomy-title">
    <div class="pin">
      <div class="layout container">
        <header class="copy">
          <p class="eyebrow">Take it apart</p>
          <h2 id="anatomy-title" class="h-section">
            Four layers. <span class="serif grad-text">Nothing leaks.</span>
          </h2>
          <p class="lede">
            Pull Termwire apart and follow one connection through it. Your keys do their work deep
            in the stack, and the window you look at never holds one.
          </p>
          <div class="captions">
            <ol class="labels">
              <li
                v-for="(l, i) in LAYERS"
                :key="l.key"
                class="label"
                :class="{ on: step === i, done: step > i }"
              >
                <span class="label-icon">
                  <component :is="l.icon" :size="18" class="icon-main" />
                  <Check :size="16" class="icon-done" />
                </span>
                <span>
                  <strong>{{ l.title }}</strong>
                  <span class="label-text">{{ l.text }}</span>
                </span>
              </li>
            </ol>
            <p class="result mono" :class="{ on: step === 4 }" aria-live="polite">
              <span class="result-dot" aria-hidden="true" />
              {{ step === 4 ? 'Signed in the chip, session #42 open. No key left it.' : ' ' }}
            </p>
          </div>
        </header>

        <div class="stage" aria-hidden="true">
          <div class="stack">
            <!-- Hardware: a chip die with its pins. -->
            <div class="slab l-hw" :class="{ hot: step === 3 }">
              <div class="die">
                <span
                  v-for="n in 12"
                  :key="`t${n}`"
                  class="die-pin die-pin-t"
                  :style="{ '--n': n }"
                />
                <span
                  v-for="n in 12"
                  :key="`b${n}`"
                  class="die-pin die-pin-b"
                  :style="{ '--n': n }"
                />
                <div class="die-core">
                  <Fingerprint :size="26" />
                  <span class="mono">secure element</span>
                </div>
              </div>
              <span class="tag mono">hardware</span>
            </div>
            <!-- Core: the engines. -->
            <div class="slab l-core" :class="{ hot: step === 2 }">
              <div class="modules">
                <span v-for="m in MODULES" :key="m" class="module mono">{{ m }}</span>
              </div>
              <span class="tag mono">rust core</span>
            </div>
            <!-- IPC: a field of lines and the zero counter. -->
            <div class="slab l-ipc" :class="{ hot: step === 1 }">
              <div class="field" />
              <div class="ipc-call mono">invoke('connect', { host: 'db-prod' })</div>
              <div class="zero mono"><b>0</b> bytes of key material</div>
              <span class="tag mono">ipc boundary</span>
            </div>
            <!-- Interface: the real app. -->
            <div class="slab l-ui" :class="{ hot: step === 0 }">
              <img
                :src="withBase('/screens/terminal-pro.webp')"
                alt=""
                width="2000"
                height="1250"
                loading="lazy"
              />
              <span class="tag mono">interface</span>
            </div>

            <!-- The connection, travelling between layers. -->
            <div class="token t-req"><span class="mono">connect</span></div>
            <div class="token t-sign"><span class="mono">sign</span></div>
            <div class="token t-sig"><span class="mono">signature</span></div>
            <div class="token t-handle"><span class="mono">session #42 ✓</span></div>
            <div class="beam" />
          </div>
        </div>
      </div>
    </div>
  </section>
</template>

<style scoped>
/*
 * Timeline (p = pin progress):
 *   --tip   0 → 1 over 0.02 … 0.2   the slab tips into the isometric view
 *   --sep   0 → 1 over 0.12 … 0.32  the layers come apart
 *   --t1    request, UI → core          0.34 … 0.5   (crosses IPC at 0.42)
 *   --t2    sign, core → hardware       0.52 … 0.59
 *   --t3    signature, hardware → core  0.59 … 0.66
 *   --t4    handle, core → UI           0.66 … 0.84  (crosses IPC at 0.75)
 *   --close the layers settle a little closer at the end
 */
.anatomy {
  --p: 0;
  --tip0: clamp(0, (var(--p) - 0.02) / 0.18, 1);
  --tip: calc(var(--tip0) * (2 - var(--tip0)));
  --sep0: clamp(0, (var(--p) - 0.12) / 0.2, 1);
  --sep: calc(var(--sep0) * var(--sep0) * (3 - 2 * var(--sep0)));
  --close: clamp(0, (var(--p) - 0.86) / 0.14, 1);
  --t1: clamp(0, (var(--p) - 0.34) / 0.16, 1);
  --t2: clamp(0, (var(--p) - 0.52) / 0.07, 1);
  --t3: clamp(0, (var(--p) - 0.59) / 0.07, 1);
  --t4: clamp(0, (var(--p) - 0.66) / 0.18, 1);
  --gap: calc(var(--sep) * (1 - var(--close) * 0.25) * var(--gap-max));
  --gap-max: clamp(70px, 9vw, 120px);
  position: relative;
  height: 420vh;
}
.pin {
  position: sticky;
  top: 0;
  height: 100vh;
  height: 100svh;
  display: grid;
  align-items: center;
  overflow: hidden;
}
.layout {
  display: grid;
  grid-template-columns: minmax(0, 0.9fr) minmax(0, 1.3fr);
  align-items: center;
  gap: clamp(24px, 4vw, 64px);
}
.copy .lede {
  margin-top: 18px;
  max-width: 460px;
}
.serif {
  font-size: 1.06em;
  padding-right: 0.06em;
}

/* --------------------------------------------------------------- labels */
.labels {
  list-style: none;
  margin: 32px 0 0;
  padding: 0;
  display: grid;
  gap: 8px;
}
.label {
  display: flex;
  gap: 14px;
  padding: 12px 14px;
  border-radius: var(--radius);
  border: 1px solid transparent;
  color: var(--text-3);
  transition:
    background-color 0.4s,
    border-color 0.4s,
    color 0.4s,
    transform 0.5s var(--ease-out);
}
.label strong {
  display: block;
  font-size: 15px;
  font-weight: 600;
  color: var(--text-2);
  transition: color 0.4s;
}
.label-text {
  display: block;
  margin-top: 2px;
  font-size: 13.5px;
  line-height: 1.5;
}
.label-icon {
  display: grid;
  place-items: center;
  flex: none;
  width: 36px;
  height: 36px;
  border-radius: 11px;
  border: 1px solid var(--border);
  color: var(--text-3);
  transition:
    color 0.4s,
    background-color 0.4s,
    border-color 0.4s;
}
.label.on {
  color: var(--text-2);
  border-color: color-mix(in oklab, var(--accent) 35%, var(--border));
  background: linear-gradient(90deg, var(--accent-soft), transparent);
  transform: translateX(6px);
}
.label.on strong {
  color: var(--text);
}
.label.on .label-icon {
  color: var(--on-accent);
  border-color: transparent;
  background: var(--accent);
}
/* Passed layers are ticked off: their icon turns into a check. */
.label-icon {
  position: relative;
}
.label-icon :is(.icon-main, .icon-done) {
  transition:
    opacity 0.35s,
    transform 0.5s var(--ease-spring);
}
.icon-done {
  position: absolute;
  opacity: 0;
  transform: scale(0.4) rotate(-30deg);
}
.label.done .label-icon {
  color: var(--ok);
  border-color: color-mix(in oklab, var(--ok) 40%, var(--border));
  background: color-mix(in oklab, var(--ok) 12%, transparent);
}
.label.done .icon-main {
  opacity: 0;
  transform: scale(0.4);
}
.label.done .icon-done {
  opacity: 1;
  transform: none;
}
.label.done strong {
  color: var(--text);
}
/* The trip back up, told in one line once the session is open. */
.result {
  display: flex;
  align-items: center;
  gap: 10px;
  min-height: 40px;
  margin-top: 10px;
  padding: 0 14px;
  border-radius: var(--radius);
  font-size: 12.5px;
  color: var(--ok);
  opacity: 0;
  transform: translateY(8px);
  transition:
    opacity 0.4s,
    transform 0.6s var(--ease-out),
    background-color 0.4s;
}
.result.on {
  opacity: 1;
  transform: none;
  background: color-mix(in oklab, var(--ok) 9%, transparent);
}
.result-dot {
  flex: none;
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: var(--ok);
  box-shadow: 0 0 10px var(--ok);
}

/* ---------------------------------------------------------------- stage */
.stage {
  position: relative;
  height: min(76svh, 680px);
  perspective: 2400px;
  perspective-origin: 50% 30%;
  display: grid;
  place-items: center;
}
.stack {
  --w: min(600px, 46vw);
  position: relative;
  width: var(--w);
  aspect-ratio: 16 / 10;
  transform-style: preserve-3d;
  transform: translateY(calc(var(--sep) * 7%)) rotateX(calc(var(--tip) * 58deg))
    rotateZ(calc(var(--tip) * -36deg + var(--p) * 6deg)) scale(calc(1 - var(--tip) * 0.12));
}
.slab {
  position: absolute;
  inset: 0;
  border-radius: 18px;
  border: 1px solid rgb(255 255 255 / 0.14);
  background: linear-gradient(160deg, rgb(255 255 255 / 0.1), rgb(255 255 255 / 0.02) 60%);
  box-shadow:
    inset 0 1px 0 rgb(255 255 255 / 0.12),
    0 30px 60px -20px rgb(0 0 0 / 0.6);
  overflow: hidden;
  transition:
    box-shadow 0.5s,
    border-color 0.5s;
}
.slab.hot {
  border-color: color-mix(in oklab, var(--accent) 80%, transparent);
  box-shadow:
    inset 0 1px 0 rgb(255 255 255 / 0.16),
    0 0 0 1px var(--accent),
    0 0 60px rgb(var(--glow-1) / 0.55);
}
/* Each layer floats at its own height once the stack comes apart. */
.l-hw {
  transform: translateZ(calc(var(--gap) * -1.5));
  background: linear-gradient(160deg, rgb(40 36 60 / 0.92), rgb(16 14 24 / 0.92));
}
.l-core {
  transform: translateZ(calc(var(--gap) * -0.5));
  background: linear-gradient(160deg, rgb(60 46 130 / 0.75), rgb(22 18 40 / 0.85));
}
.l-ipc {
  transform: translateZ(calc(var(--gap) * 0.5));
  background: linear-gradient(160deg, rgb(40 120 160 / 0.28), rgb(10 20 30 / 0.55));
}
.l-ui {
  transform: translateZ(calc(var(--gap) * 1.5));
  background: #0d0c12;
}
.l-ui img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  object-position: top left;
  opacity: calc(1 - var(--sep) * 0.15);
}
.tag {
  position: absolute;
  right: 12px;
  bottom: 10px;
  padding: 3px 9px;
  border-radius: 999px;
  background: rgb(0 0 0 / 0.55);
  color: rgb(255 255 255 / 0.85);
  font-size: 11px;
  letter-spacing: 0.04em;
  opacity: var(--sep);
}

/* Hardware: a die with pins. */
.die {
  position: absolute;
  inset: 22% 26%;
  border-radius: 12px;
  background:
    repeating-linear-gradient(90deg, rgb(255 255 255 / 0.04) 0 2px, transparent 2px 10px),
    linear-gradient(145deg, #2c2840, #141220);
  border: 1px solid rgb(255 255 255 / 0.16);
}
.die-pin {
  position: absolute;
  width: 4%;
  height: 14%;
  left: calc(var(--n) * 7.6% - 3%);
  border-radius: 2px;
  background: linear-gradient(180deg, #c9c2e6, #7c74a3);
}
.die-pin-t {
  top: -16%;
}
.die-pin-b {
  bottom: -16%;
}
.die-core {
  position: absolute;
  inset: 0;
  display: grid;
  place-content: center;
  justify-items: center;
  gap: 6px;
  color: var(--iris-300);
  font-size: 11px;
}
.die-core .mono {
  color: rgb(255 255 255 / 0.6);
}

/* Core: the engines as tiles. */
.modules {
  position: absolute;
  inset: 14% 10%;
  display: grid;
  grid-template-columns: repeat(4, 1fr);
  gap: 10px;
}
.module {
  display: grid;
  place-items: center;
  border-radius: 10px;
  border: 1px solid rgb(255 255 255 / 0.16);
  background: rgb(255 255 255 / 0.06);
  color: rgb(255 255 255 / 0.85);
  font-size: clamp(10px, 0.9vw, 13px);
}
.module:first-child,
.module:nth-child(2) {
  border-color: rgb(var(--glow-1) / 0.8);
  background: rgb(var(--glow-1) / 0.25);
  box-shadow: 0 0 18px rgb(var(--glow-1) / 0.5);
}

/* IPC: a field of lines, the call and the zero counter. */
.field {
  position: absolute;
  inset: 0;
  background:
    repeating-linear-gradient(0deg, rgb(90 215 240 / 0.14) 0 1px, transparent 1px 14px),
    radial-gradient(60% 80% at 50% 50%, rgb(90 215 240 / 0.18), transparent 70%);
}
.ipc-call {
  position: absolute;
  left: 8%;
  top: 22%;
  padding: 6px 10px;
  border-radius: 8px;
  background: rgb(0 0 0 / 0.45);
  color: var(--cyan-300);
  font-size: clamp(10px, 0.95vw, 13px);
  opacity: var(--t1);
}
.zero {
  position: absolute;
  left: 8%;
  bottom: 14%;
  color: rgb(255 255 255 / 0.85);
  font-size: clamp(11px, 1vw, 14px);
}
.zero b {
  color: var(--mint-400);
  font-size: 1.6em;
  margin-right: 4px;
}

/*
 * Tokens: little glowing capsules that ride between the layers in a lift shaft just beside the
 * stack (so they never cut through a slab). Each has a start and an end height (in gaps), faces
 * the viewer, and is visible only while its phase runs.
 */
.token {
  --from: 0;
  --to: 0;
  --t: 0;
  position: absolute;
  left: 114%;
  top: 30%;
  padding: 6px 12px;
  border-radius: 999px;
  background: #fff;
  color: #0a0912;
  font-size: 12px;
  font-weight: 600;
  white-space: nowrap;
  box-shadow:
    0 0 0 4px rgb(var(--glow-1) / 0.35),
    0 0 30px 6px rgb(var(--glow-1) / 0.8);
  transform: translate(-50%, -50%)
    translateZ(calc((var(--from) + (var(--to) - var(--from)) * var(--t)) * var(--gap) + 2px))
    rotateZ(calc(var(--tip) * 36deg - var(--p) * 6deg)) rotateX(calc(var(--tip) * -58deg));
  opacity: calc(clamp(0, var(--t) * 12, 1) * clamp(0, (1 - var(--t)) * 12, 1));
}
.t-req {
  --from: 1.5;
  --to: -0.5;
  --t: var(--t1);
}
.t-sign {
  --from: -0.5;
  --to: -1.5;
  --t: var(--t2);
  background: var(--amber-400);
  box-shadow:
    0 0 0 4px rgb(244 193 92 / 0.3),
    0 0 30px 6px rgb(244 193 92 / 0.7);
}
.t-sig {
  --from: -1.5;
  --to: -0.5;
  --t: var(--t3);
  background: var(--mint-400);
  box-shadow:
    0 0 0 4px rgb(95 214 155 / 0.3),
    0 0 30px 6px rgb(95 214 155 / 0.7);
}
.t-handle {
  --from: -0.5;
  --to: 1.5;
  --t: var(--t4);
}
/* The lift shaft: a vertical line of light beside the stack while the connection runs. */
.beam {
  position: absolute;
  left: 114%;
  top: 30%;
  width: 3px;
  height: calc(var(--gap) * 3);
  background: linear-gradient(
    180deg,
    rgb(var(--glow-1) / 0),
    rgb(var(--glow-1) / 0.9),
    rgb(var(--glow-2) / 0.9),
    rgb(var(--glow-1) / 0)
  );
  transform-origin: 50% 0;
  transform: translate(-50%, 0) translateZ(calc(var(--gap) * 1.5)) rotateX(-90deg);
  opacity: calc(clamp(0, (var(--p) - 0.32) * 20, 1) * clamp(0, (0.86 - var(--p)) * 20, 1));
  filter: blur(0.5px);
}

/* ---------------------------------------------------------------- light */
:global(html:not(.dark)) .label.on .label-icon {
  color: #fff;
}

/* ---------------------------------------------------------------- narrow */
@media (max-width: 900px) {
  .anatomy {
    height: 380vh;
  }
  .layout {
    grid-template-columns: minmax(0, 1fr);
    gap: 0;
    align-content: center;
  }
  .copy {
    position: relative;
    z-index: 1;
  }
  .copy .lede {
    display: none;
  }
  /* One caption at a time, in the same place; the closing line takes that place at the end. */
  .captions {
    position: relative;
    margin-top: 12px;
    min-height: 96px;
  }
  .labels {
    margin: 0;
  }
  .result {
    position: absolute;
    inset: 0 0 auto;
    margin: 0;
    min-height: 56px;
    font-size: 12px;
  }
  .label {
    position: absolute;
    inset: 0 0 auto;
    opacity: 0;
    transform: translateY(8px);
    pointer-events: none;
  }
  .label.on {
    opacity: 1;
    transform: none;
  }
  .stage {
    height: 52svh;
    order: 2;
  }
  .stack {
    --w: min(330px, 64vw);
  }
  .module {
    font-size: 9px;
  }
}

/* -------------------------------------------------------- reduced motion */
@media (prefers-reduced-motion: reduce) {
  .anatomy {
    height: auto;
  }
  .pin {
    position: relative;
    height: auto;
    padding: 120px 0;
  }
  .label {
    position: static !important;
    opacity: 1 !important;
    transform: none !important;
    color: var(--text-2);
  }
  .copy .lede {
    display: block !important;
  }
  .captions {
    min-height: 0 !important;
  }
  .result {
    position: static !important;
  }
  .token,
  .beam {
    display: none;
  }
}
</style>
