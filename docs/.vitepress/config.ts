// SPDX-License-Identifier: GPL-3.0-or-later
import { defineConfig, type HeadConfig } from 'vitepress';

import { BOOT_CSS, BOOT_HTML, BOOT_SCRIPT } from './boot';
import { generateAiFiles } from './llms';
import { DESCRIPTION, NAME, REPO_URL, TAGLINE } from './site';

/** Served at the root of the custom domain; override with DOCS_BASE (e.g. `/termwire/` without one). */
function normalizeBase(value: string): string {
  const trimmed = value.trim().replace(/^\/+|\/+$/g, '');
  return trimmed ? `/${trimmed}/` : '/';
}

const base = normalizeBase(process.env.DOCS_BASE ?? '/');
const origin = (process.env.DOCS_ORIGIN ?? 'https://termwire.niessen.dev').replace(/\/+$/, '');
const siteUrl = `${origin}${base}`;
const ogImage = `${siteUrl}og.png`;

const jsonLd = {
  '@context': 'https://schema.org',
  '@type': 'SoftwareApplication',
  name: NAME,
  description: DESCRIPTION,
  url: siteUrl,
  downloadUrl: `${siteUrl}download`,
  image: ogImage,
  applicationCategory: 'DeveloperApplication',
  applicationSubCategory: 'SSH client',
  operatingSystem: 'Windows, macOS, Linux, iOS, iPadOS, Android',
  license: 'https://spdx.org/licenses/GPL-3.0-or-later.html',
  isAccessibleForFree: true,
  offers: { '@type': 'Offer', price: '0', priceCurrency: 'USD' },
  codeRepository: REPO_URL,
  featureList: [
    'SSH, SFTP, Mosh, Telnet and serial sessions',
    'Terminal with command blocks and offline autocomplete',
    'Code editor beside the terminal for local and remote files, with git and language servers',
    'Jump hosts, HTTP CONNECT and SOCKS5 proxies',
    'Local, remote and dynamic port forwarding',
    'End-to-end encrypted vault (XChaCha20-Poly1305, Argon2id)',
    'Serverless sync through a folder, WebDAV or S3 storage you own',
    'FIDO2 security keys, Secure Enclave and Windows Hello keys',
    'Post-quantum key exchange (mlkem768x25519-sha256)',
    'Optional on-device AI command generation, off by default',
    'Local MCP server for AI agents with per-action approval, off by default',
  ],
};

/**
 * Stores section text in the search index so the search palette can show excerpts. VitePress
 * types list only a few MiniSearch options but passes all of them on.
 */
const miniSearchOptions: Record<string, unknown> = { storeFields: ['title', 'titles', 'text'] };

export default defineConfig({
  lang: 'en-US',
  title: NAME,
  titleTemplate: `:title · ${NAME}`,
  description: DESCRIPTION,
  base,
  cleanUrls: true,
  lastUpdated: true,
  appearance: 'dark',
  metaChunk: true,
  sitemap: { hostname: siteUrl },

  head: [
    ['link', { rel: 'icon', type: 'image/svg+xml', href: `${base}logo.svg` }],
    ['link', { rel: 'icon', type: 'image/png', sizes: '32x32', href: `${base}favicon-32.png` }],
    ['link', { rel: 'apple-touch-icon', sizes: '180x180', href: `${base}apple-touch-icon.png` }],
    ['meta', { name: 'theme-color', content: '#0c0e12' }],
    // Lets CSS hide scroll-revealed content only when scripts run, so nothing stays invisible without them.
    ['script', {}, "document.documentElement.classList.add('js')"],
    ['meta', { name: 'color-scheme', content: 'dark light' }],
    ['meta', { property: 'og:type', content: 'website' }],
    ['meta', { property: 'og:site_name', content: NAME }],
    ['meta', { property: 'og:image', content: ogImage }],
    ['meta', { property: 'og:image:width', content: '1200' }],
    ['meta', { property: 'og:image:height', content: '630' }],
    ['meta', { property: 'og:image:alt', content: `${NAME}: ${TAGLINE}` }],
    ['meta', { name: 'twitter:card', content: 'summary_large_image' }],
    ['meta', { name: 'twitter:image', content: ogImage }],
    ['link', { rel: 'alternate', type: 'text/plain', title: 'llms.txt', href: `${base}llms.txt` }],
  ],

  transformHead({ pageData, title, description }) {
    if (pageData.isNotFound || pageData.relativePath === '404.md') return [];
    const route = pageData.relativePath.replace(/(^|\/)index\.md$/, '$1').replace(/\.md$/, '');
    const url = `${siteUrl}${route}`;
    const head: HeadConfig[] = [
      ['link', { rel: 'canonical', href: url }],
      [
        'link',
        { rel: 'alternate', type: 'text/markdown', href: `${base}${pageData.relativePath}` },
      ],
      ['meta', { property: 'og:title', content: title }],
      ['meta', { property: 'og:description', content: description }],
      ['meta', { property: 'og:url', content: url }],
      ['meta', { name: 'twitter:title', content: title }],
      ['meta', { name: 'twitter:description', content: description }],
    ];
    if (pageData.relativePath === 'index.md') {
      head.push(['script', { type: 'application/ld+json' }, JSON.stringify(jsonLd)]);
      // The boot screen (see boot.ts): inline, so it is up with the first paint.
      head.push(['style', {}, BOOT_CSS], ['script', {}, BOOT_SCRIPT]);
    }
    return head;
  },

  transformHtml(code, _id, { pageData }) {
    if (pageData.relativePath !== 'index.md') return;
    return code.replace(/<body([^>]*)>/, (body) => `${body}${BOOT_HTML}`);
  },

  async buildEnd(config) {
    await generateAiFiles(config, siteUrl);
  },

  markdown: {
    // Both themes keep every token (comments too) at 4.5:1 or better on the code background.
    theme: { light: 'github-light-default', dark: 'github-dark-default' },
    config(md) {
      // Snippet placeholders such as `{{name:default}}` must not be read as Vue interpolation.
      const renderInlineCode = md.renderer.rules.code_inline;
      md.renderer.rules.code_inline = (tokens, idx, options, env, self) => {
        tokens[idx]?.attrSet('v-pre', '');
        return renderInlineCode
          ? renderInlineCode(tokens, idx, options, env, self)
          : self.renderToken(tokens, idx, options);
      };
    },
  },

  // The theme is custom (theme/); only the local search index is configured here.
  themeConfig: {
    search: {
      provider: 'local',
      options: { miniSearch: { options: miniSearchOptions } },
    },
  },
});
