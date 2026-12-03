// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * How to install the known language servers (`KNOWN` in `src-tauri/src/lsp/mod.rs`) yourself,
 * for servers Termwire does not install (`installs.ts`) or to use your own installation: the
 * usual command for this platform, when there is one, and the server's install page. Termwire
 * only shows the command (and types it in a terminal for the user to run); it never runs it.
 */
import type { PlatformKind } from '@/lib/ipc';

/** The id of the Language servers card in Settings → Editor. */
export const LSP_SETTINGS_CARD = 'settings-language-servers';

interface InstallInfo {
  /** The command on every platform, or per platform (missing: see the page). */
  command?: string | Partial<Record<PlatformKind, string>>;
  /** Where the server's install instructions are. */
  url: string;
}

const NPM = (pkgs: string) => `npm install -g ${pkgs}`;

const INSTALL: Record<string, InstallInfo> = {
  'rust-analyzer': {
    command: 'rustup component add rust-analyzer',
    url: 'https://rust-analyzer.github.io/book/installation.html',
  },
  typescript: {
    command: NPM('typescript typescript-language-server'),
    url: 'https://github.com/typescript-language-server/typescript-language-server',
  },
  pyright: { command: NPM('pyright'), url: 'https://microsoft.github.io/pyright/#/installation' },
  pylsp: {
    command: 'pip install "python-lsp-server[all]"',
    url: 'https://github.com/python-lsp/python-lsp-server',
  },
  gopls: {
    command: 'go install golang.org/x/tools/gopls@latest',
    url: 'https://go.dev/gopls/',
  },
  clangd: {
    command: {
      macos: 'brew install llvm',
      linux: 'sudo apt install clangd',
      windows: 'winget install LLVM.LLVM',
    },
    url: 'https://clangd.llvm.org/installation',
  },
  bash: {
    command: NPM('bash-language-server'),
    url: 'https://github.com/bash-lsp/bash-language-server',
  },
  yaml: {
    command: NPM('yaml-language-server'),
    url: 'https://github.com/redhat-developer/yaml-language-server',
  },
  lua: {
    command: { macos: 'brew install lua-language-server' },
    url: 'https://luals.github.io/#install',
  },
  marksman: {
    command: { macos: 'brew install marksman' },
    url: 'https://github.com/artempyanykh/marksman',
  },
  taplo: {
    command: 'cargo install taplo-cli --locked --features lsp',
    url: 'https://taplo.tamasfe.dev/cli/installation/binary.html',
  },
  jdtls: {
    command: { macos: 'brew install jdtls' },
    url: 'https://github.com/eclipse-jdtls/eclipse.jdt.ls',
  },
  csharp: {
    command: 'dotnet tool install --global csharp-ls',
    url: 'https://github.com/razzmatazz/csharp-language-server',
  },
  php: { command: NPM('intelephense'), url: 'https://intelephense.com/' },
  ruby: {
    command: 'gem install ruby-lsp',
    url: 'https://shopify.github.io/ruby-lsp/',
  },
  kotlin: {
    command: { macos: 'brew install kotlin-language-server' },
    url: 'https://github.com/fwcd/kotlin-language-server',
  },
  terraform: {
    command: { macos: 'brew install hashicorp/tap/terraform-ls' },
    url: 'https://github.com/hashicorp/terraform-ls/blob/main/docs/installation.md',
  },
  zls: {
    command: { macos: 'brew install zls' },
    url: 'https://zigtools.org/zls/install/',
  },
  dockerfile: {
    command: NPM('dockerfile-language-server-nodejs'),
    url: 'https://github.com/rcjsuen/dockerfile-language-server',
  },
};

/** The command that installs server `id` on `platform`, if Termwire knows one. */
export function installCommand(id: string, platform: PlatformKind): string | null {
  const c = INSTALL[id]?.command;
  if (!c) return null;
  return typeof c === 'string' ? c : (c[platform] ?? null);
}

/** The install page of server `id`, if it is a known one. */
export function installUrl(id: string): string | null {
  return INSTALL[id]?.url ?? null;
}
