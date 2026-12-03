// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * The boot screen of the landing page: the site connects to you like a session would. The
 * mark draws itself, a short handshake types in, a wire fills while the page loads, and the
 * screen wipes up to the hero.
 *
 * It is inlined into the landing page's HTML (markup, style and a small script), so it is on
 * screen with the first paint, before any bundle has loaded. It shows once per browser session,
 * never with reduced motion or without scripts, and never for longer than BOOT_MAX_MS: the
 * inline script lifts it on its own if the app never says it is ready. The app lifts it through
 * `window.__twBootDone` (see theme/composables/boot.ts) once it has hydrated, the fonts are in
 * and the hero's first picture is decoded. While it is up, the page's CSS animations hold still,
 * so the hero's intro plays as the screen lifts instead of behind it.
 */

/** The longest the boot screen stays, whatever happens. */
export const BOOT_MAX_MS = 6000;

const MONO = "ui-monospace, 'SFMono-Regular', Menlo, Consolas, 'Liberation Mono', monospace";

export const BOOT_CSS = `
#boot{display:none}
html.booting #boot,html.boot-out #boot{display:grid}
html.booting{overflow:hidden;scrollbar-gutter:stable}
html.booting #app *,html.booting #app *::before,html.booting #app *::after{animation-play-state:paused!important}
#boot{position:fixed;inset:0;z-index:1000;place-items:center;background:#07060b;color:#f3f2f8;font:500 13px/1.7 ${MONO};-webkit-font-smoothing:antialiased;touch-action:none}
html:not(.dark) #boot{background:#fbfaff;color:#0e0c1a}
#boot .b-in{display:grid;justify-items:center;gap:28px;width:min(320px,84vw)}
#boot .b-mark{width:64px;height:64px;filter:drop-shadow(0 12px 32px rgb(123 102 245/.45))}
#boot .b-chev{stroke-dasharray:420;stroke-dashoffset:420;opacity:0;animation:b-draw .7s cubic-bezier(.65,0,.35,1) .1s forwards}
#boot .b-cur{transform-box:fill-box;transform-origin:left center;transform:scaleX(0);animation:b-grow .35s cubic-bezier(.16,1,.3,1) .7s forwards,b-blink 1s steps(1) 1.2s infinite}
#boot .b-log{display:grid;gap:2px;width:100%;margin:0;padding:0;list-style:none}
#boot .b-log li{display:grid;grid-template-columns:5ch 1fr auto;gap:12px;white-space:nowrap;clip-path:inset(0 100% 0 0);animation:b-type .32s steps(14,end) calc(.55s + var(--i)*.2s) forwards}
#boot .b-log .b-k{color:#86839b}
#boot .b-log .b-ok{color:#5fd69b;opacity:0;animation:b-show .01s linear calc(.8s + var(--i)*.2s) forwards}
html:not(.dark) #boot .b-log .b-k{color:#69667e}
html:not(.dark) #boot .b-log .b-ok{color:#0f7a4a}
#boot .b-wire{position:relative;width:100%;height:2px;border-radius:2px;background:rgb(127 120 160/.18);overflow:hidden}
#boot .b-wire::after{content:'';position:absolute;inset:0;border-radius:inherit;background:linear-gradient(90deg,#9d8bff,#5ad7f0);transform-origin:left;transform:scaleX(0);animation:b-fill 1.6s cubic-bezier(.16,1,.3,1) .4s forwards}
html.boot-out #boot{pointer-events:none;animation:b-wipe .8s cubic-bezier(.7,0,.2,1) .18s forwards}
html.boot-out #boot .b-in{animation:b-leave .45s cubic-bezier(.7,0,.84,0) .12s forwards}
html.boot-out #boot .b-wire::after{animation:b-done .22s ease-out forwards}
@keyframes b-draw{from{opacity:0}12%{opacity:1}to{stroke-dashoffset:0;opacity:1}}
@keyframes b-grow{to{transform:scaleX(1)}}
@keyframes b-blink{50%{opacity:.15}}
@keyframes b-type{to{clip-path:inset(0 0 0 0)}}
@keyframes b-show{to{opacity:1}}
@keyframes b-fill{to{transform:scaleX(.82)}}
@keyframes b-done{from{transform:scaleX(.82)}to{transform:scaleX(1)}}
@keyframes b-leave{to{opacity:0;transform:translateY(-28px) scale(.97)}}
@keyframes b-wipe{from{clip-path:inset(0 0 0 0)}to{clip-path:inset(0 0 100% 0)}}
`.trim();

/** Decides whether to boot, and lifts the screen (on the app's word, or after BOOT_MAX_MS). */
export const BOOT_SCRIPT = `
(function(){var d=document.documentElement;try{if(sessionStorage.getItem('tw-boot')||matchMedia('(prefers-reduced-motion: reduce)').matches)return}catch(e){return}
d.classList.add('booting');var done=false,t=0;
window.__twBootDone=function(){if(done)return;done=true;clearTimeout(t);try{sessionStorage.setItem('tw-boot','1')}catch(e){}
d.classList.add('boot-out');d.classList.remove('booting');document.dispatchEvent(new Event('tw-booted'));
setTimeout(function(){var b=document.getElementById('boot');if(b)b.remove();d.classList.remove('boot-out')},1100)};
t=setTimeout(window.__twBootDone,${BOOT_MAX_MS})})();
`.trim();

const LINES = [
  ['kex', 'mlkem768x25519'],
  ['auth', 'ed25519'],
  ['vault', 'xchacha20-poly1305'],
];

export const BOOT_HTML = `<div id="boot" aria-hidden="true"><div class="b-in">
<svg class="b-mark" viewBox="64 64 896 896"><defs><linearGradient id="b-tile" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#1C1930"/><stop offset="1" stop-color="#0D0C12"/></linearGradient><radialGradient id="b-glow" cx=".3" cy=".26" r=".7"><stop offset="0" stop-color="#8C78FF" stop-opacity=".9"/><stop offset=".6" stop-color="#6E5AF0" stop-opacity=".2"/><stop offset="1" stop-color="#6E5AF0" stop-opacity="0"/></radialGradient><linearGradient id="b-pill" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#C6BCFF"/><stop offset="1" stop-color="#9D8BFF"/></linearGradient></defs><rect x="64" y="64" width="896" height="896" rx="232" fill="url(#b-tile)"/><rect x="64" y="64" width="896" height="896" rx="232" fill="url(#b-glow)"/><path class="b-chev" d="M286 352 L462 512 L286 672" fill="none" stroke="#fff" stroke-width="112" stroke-linecap="round" stroke-linejoin="round"/><rect class="b-cur" x="530" y="606" width="236" height="112" rx="56" fill="url(#b-pill)"/></svg>
<ol class="b-log">${LINES.map(
  ([k, v], i) =>
    `<li style="--i:${i}"><span class="b-k">${k}</span><span>${v}</span><span class="b-ok">ok</span></li>`,
).join('')}</ol>
<div class="b-wire"></div>
</div></div>`;
