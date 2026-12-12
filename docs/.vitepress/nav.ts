// SPDX-License-Identifier: GPL-3.0-or-later
/** Navigation and sidebar. The sidebar order is also the order of llms.txt and llms-full.txt. */

export interface DocSection {
  text: string;
  items: { text: string; link: string }[];
}

export const sections: DocSection[] = [
  {
    text: 'Get started',
    items: [
      { text: 'Introduction', link: '/guide/' },
      { text: 'Installation', link: '/guide/installation' },
      { text: 'Quick start', link: '/guide/quick-start' },
      { text: 'Moving from another app', link: '/guide/importing' },
      { text: 'Phones & tablets', link: '/guide/mobile' },
    ],
  },
  {
    text: 'The basics',
    items: [
      { text: 'Overview', link: '/basics/' },
      { text: 'Your vault', link: '/basics/vault' },
      { text: 'Connecting to a server', link: '/basics/connect' },
      { text: 'Using several devices', link: '/basics/devices' },
      { text: 'Working in the terminal', link: '/basics/terminal' },
      { text: 'Tips & shortcuts', link: '/basics/tips' },
      { text: 'Glossary', link: '/basics/glossary' },
    ],
  },
  {
    text: 'Terminal',
    items: [
      { text: 'The terminal', link: '/guide/terminal' },
      { text: 'Command blocks', link: '/guide/command-blocks' },
      { text: 'Background blocks', link: '/guide/background-jobs' },
      { text: 'Program status', link: '/guide/program-status' },
      { text: 'Background terminals', link: '/guide/background-terminals' },
      { text: 'Resume programs', link: '/guide/resume-programs' },
      { text: 'Quick terminal', link: '/guide/quick-terminal' },
      { text: 'Prompt, history & context', link: '/guide/prompt-and-history' },
      { text: 'Autocomplete & command line', link: '/guide/autocomplete' },
      { text: 'Shell integration', link: '/guide/shell-integration' },
      { text: 'Split panes', link: '/guide/workspaces' },
      { text: 'Snippets', link: '/guide/snippets' },
      { text: 'Runbooks', link: '/guide/runbooks' },
      { text: 'Default terminal', link: '/guide/default-terminal' },
    ],
  },
  {
    text: 'Files & editor',
    items: [
      { text: 'Opening files & tw', link: '/guide/opening-files' },
      { text: 'Scripting terminals with tw', link: '/guide/scripting-terminals' },
      { text: 'The editor', link: '/guide/editor' },
      { text: 'Viewers', link: '/guide/viewers' },
      { text: 'Project explorer', link: '/guide/files' },
      { text: 'File explorer & SFTP', link: '/guide/sftp' },
    ],
  },
  {
    text: 'Connections',
    items: [
      { text: 'Hosts & groups', link: '/guide/hosts-and-groups' },
      { text: 'Groups & inheritance', link: '/concepts/groups-and-inheritance' },
      { text: 'SSH keys & hardware keys', link: '/guide/keys' },
      { text: 'Identities & keychain', link: '/concepts/identities-and-keychain' },
      { text: 'Known hosts', link: '/guide/known-hosts' },
      { text: 'Jump hosts & proxies', link: '/guide/jump-hosts-and-proxies' },
      { text: 'Port forwarding & detected ports', link: '/guide/port-forwarding' },
      { text: 'Mosh', link: '/guide/mosh' },
      { text: 'Telnet', link: '/guide/telnet' },
      { text: 'Serial consoles', link: '/guide/serial' },
      { text: 'Containers', link: '/guide/containers' },
      { text: 'Cloud inventory', link: '/guide/cloud-inventory' },
    ],
  },
  {
    text: 'Your data',
    items: [
      { text: 'The vault', link: '/concepts/vault' },
      { text: 'Sync, backup & pairing', link: '/guide/sync' },
      { text: 'Session logs', link: '/guide/session-logs' },
    ],
  },
  {
    text: 'Customize',
    items: [
      { text: 'Settings', link: '/guide/settings' },
      { text: 'Themes & appearance', link: '/guide/appearance' },
      { text: 'Keyboard shortcuts & key sequences', link: '/guide/keyboard-shortcuts' },
    ],
  },
  {
    text: 'AI (optional)',
    items: [
      { text: 'Local AI', link: '/guide/local-ai' },
      { text: 'AI agents (MCP)', link: '/guide/ai-agents' },
    ],
  },
  {
    text: 'Help',
    items: [
      { text: 'FAQ', link: '/faq' },
      { text: 'Troubleshooting', link: '/guide/troubleshooting' },
    ],
  },
  {
    text: 'Security',
    items: [
      { text: 'Overview & threat model', link: '/security/' },
      { text: 'Vault cryptography', link: '/security/vault-crypto' },
      { text: 'Sync protocol', link: '/security/sync' },
      { text: 'Host-key policy', link: '/security/host-keys' },
      { text: 'App isolation', link: '/security/app-isolation' },
      { text: 'Supply chain', link: '/security/supply-chain' },
      { text: 'Reporting a vulnerability', link: '/security/disclosure' },
    ],
  },
  {
    text: 'Development',
    items: [
      { text: 'Build from source', link: '/development/building' },
      { text: 'Architecture', link: '/architecture' },
      { text: 'Contributing', link: '/development/contributing' },
      { text: 'Release process', link: '/development/releasing' },
    ],
  },
];

export interface NavLink {
  text: string;
  link: string;
  /** Pages under these path prefixes mark the link as active. */
  match: RegExp;
}

export const navLinks: NavLink[] = [
  { text: 'Docs', link: '/guide/', match: /^\/(guide|basics|concepts|faq)/ },
  { text: 'Security', link: '/security/', match: /^\/security\// },
  { text: 'Develop', link: '/development/building', match: /^\/(development|architecture)/ },
  { text: 'Download', link: '/download', match: /^\/download/ },
];
